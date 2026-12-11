from django.utils import timezone as gps_test_timezone
from datetime import timedelta
from unittest.mock import patch
from django.conf import settings
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, Notification, OperatorJobAssignment, OperatorProfile, User
from api.operator_retry import process_operator_dispatch, retry_waiting_operator_bookings
from api.operator_views import dispatch_booking_to_matching_operators
from ai.job_matcher import rank_matching_operators_for_booking


@override_settings(OPERATOR_SEARCH_RADII_KM=(5, 10, 20, 35), OPERATOR_REOFFER_COOLDOWN_MINUTES=60)
class OperatorDispatchRetryTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='dispatch_f', email='dispatch_f@test.invalid', role='Farmer')
        self.owner = User.objects.create_user(username='dispatch_o', email='dispatch_o@test.invalid', role='Owner')
        self.eq = Equipment.objects.create(owner=self.owner, title='Pickup tractor', category='Tractor', rental_price_per_hour=100,
            approval_status='Approved', is_available=True, location_latitude=18.5, location_longitude=73.8)
        self.start = timezone.now() + timedelta(days=2)
        self.booking = Booking.objects.create(farmer=self.farmer, equipment=self.eq, start_date=self.start,
            end_date=self.start+timedelta(hours=3), total_cost=300, status='Approved', requires_operator=True,
            farm_latitude=18.51, farm_longitude=73.8)
        self.client = APIClient()

    def profile(self, name, latitude, **kwargs):
        user = User.objects.create_user(username=name, email=name+'@test.invalid', role='Operator')
        defaults = dict(verification_status='Verified', is_online=True, location_updated_at=gps_test_timezone.now(), is_available=True,
            current_latitude=latitude, current_longitude=73.8, supported_machinery=['Tractor'], service_radius_km=35)
        defaults.update(kwargs)
        return OperatorProfile.objects.create(user=user, **defaults)

    def test_expanding_radius_nearest_category_and_service_constraints(self):
        nearest = self.profile('near_radius', 18.52, supported_machinery=[' tractor '])
        middle = self.profile('middle_radius', 18.57)
        outer = self.profile('outer_radius', 18.67)
        self.profile('too_far', 18.83, service_radius_km=100)
        self.profile('small_area', 18.54, service_radius_km=2)
        self.profile('wrong_category', 18.501, supported_machinery=['Harvester'])
        self.profile('not_verified', 18.501, verification_status='Pending')
        self.profile('not_online', 18.501, is_online=False)
        self.profile('no_coordinates', None)
        matches = rank_matching_operators_for_booking(self.booking, max_results=None)
        self.assertEqual([r['operator'].id for r in matches], [nearest.id, middle.id, outer.id])
        self.assertEqual([r['search_radius_km'] for r in matches], [5, 10, 20])
        self.assertEqual(dispatch_booking_to_matching_operators(self.booking).operator_id, nearest.id)

    def test_ai_api_uses_same_nearest_pickup_match(self):
        near = self.profile('ai_nearest', 18.51, supported_machinery=[' tractor '])
        self.profile('ai_farther', 18.6)
        self.booking.status = 'Cancelled'
        self.booking.save(update_fields=['status'])
        self.client.force_authenticate(self.farmer)
        response = self.client.post('/api/ai/match/', {'farming_operation':'Land Preparation',
            'farmer_lat':18.51, 'farmer_lng':73.8, 'land_size':2, 'requires_operator':True,
            'start_date':self.start.isoformat(), 'end_date':(self.start+timedelta(hours=3)).isoformat()}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['recommendations'][0]['operator']['operator_id'], near.id)

    def test_rejection_and_expiry_redispatch_until_acceptance(self):
        near = self.profile('reject_near', 18.501)
        mid = self.profile('reject_mid', 18.52)
        far = self.profile('reject_far', 18.55)
        offer = dispatch_booking_to_matching_operators(self.booking)
        self.assertEqual(offer.operator_id, near.id)
        self.client.force_authenticate(near.user)
        rejected = self.client.post(f'/api/operator/jobs/{offer.id}/reject/', {'reason':'busy'}, format='json')
        self.assertEqual(rejected.status_code, 200, rejected.data)
        next_offer = self.booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(next_offer.operator_id, mid.id)
        next_offer.expires_at = timezone.now()-timedelta(seconds=1)
        next_offer.save(update_fields=['expires_at'])
        expired, _, _ = process_operator_dispatch()
        self.assertEqual(expired, 1)
        replacement = self.booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(replacement.operator_id, far.id)
        next_offer.refresh_from_db()
        self.assertEqual(next_offer.status, 'CANCELLED')
        self.assertTrue(next_offer.status_history.filter(to_status='CANCELLED', actor_role='System').exists())

        self.client.force_authenticate(far.user)
        accepted = self.client.post(f'/api/operator/jobs/{replacement.id}/accept/')
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(accepted.data['status'], 'ACCEPTED')
        self.booking.refresh_from_db()
        replacement.refresh_from_db()
        self.assertEqual(self.booking.operator_assigned_id, far.user_id)
        self.assertEqual(replacement.status, 'ACCEPTED')
        process_operator_dispatch()
        self.assertFalse(self.booking.operator_assignments.filter(status='REQUESTED').exists())
        self.assertEqual(self.booking.operator_assignments.filter(status='ACCEPTED').count(), 1)

    def test_default_offer_timeout_is_four_minutes(self):
        self.assertEqual(settings.OPERATOR_OFFER_MINUTES, 4)

    @override_settings(OPERATOR_OFFER_MINUTES=7)
    def test_offer_acceptance_window_is_configurable(self):
        self.profile('configured_timeout', 18.501)
        offer = dispatch_booking_to_matching_operators(self.booking)
        acceptance_window = offer.expires_at - offer.requested_at
        self.assertLess(acceptance_window, timedelta(minutes=7))
        self.assertGreater(acceptance_window, timedelta(minutes=6, seconds=59))

    def test_approval_waiting_notifies_and_online_update_retries(self):
        self.booking.status = 'Pending'
        self.booking.save(update_fields=['status'])
        operator = self.profile('offline_until_retry', 18.501, is_online=False, is_available=False)
        self.client.force_authenticate(self.owner)
        response = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['operator_matching_status'], 'Awaiting Operator')
        self.assertEqual(response.data['operator_dispatch_status'], 'NO_ELIGIBLE_OPERATOR')
        self.assertEqual(Notification.objects.filter(content__contains='awaiting an eligible operator').count(), 2)
        retry_waiting_operator_bookings()
        self.assertEqual(Notification.objects.filter(content__contains='awaiting an eligible operator').count(), 2)
        self.client.force_authenticate(operator.user)
        with self.captureOnCommitCallbacks(execute=True):
            online = self.client.post('/api/operator/availability/', {'is_online':True, 'is_available':True,
                'current_latitude':18.501, 'current_longitude':73.8}, format='json')
        self.assertEqual(online.status_code, 200, online.data)
        offer = self.booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(offer.operator_id, operator.id)
        self.client.force_authenticate(self.farmer)
        farmer_booking = next(b for b in self.client.get('/api/bookings/').data if b['id'] == self.booking.id)
        self.assertEqual(farmer_booking['operator_matching_status'], 'Offer Pending')
        self.assertEqual(farmer_booking['latest_assignment']['id'], offer.id)
        self.assertEqual(farmer_booking['operator_assignment_details']['status'], 'Request Sent')
        self.assertEqual(farmer_booking['operator_assignment_details']['operator_name'], operator.user.username)
        self.client.force_authenticate(self.owner)
        owner_booking = next(b for b in self.client.get('/api/bookings/').data if b['id'] == self.booking.id)
        self.assertEqual(owner_booking['operator_assignment_details']['status'], 'Request Sent')
        self.assertEqual(owner_booking['operator_assignment_details']['operator_name'], operator.user.username)

    def test_future_non_overlapping_and_stale_offer(self):
        op = self.profile('busy_future', 18.501, current_work_status='On Job')
        other = Booking.objects.create(farmer=self.farmer, equipment=self.eq, status='In Progress',
            start_date=timezone.now()-timedelta(hours=1), end_date=timezone.now()+timedelta(hours=1),
            total_cost=100, requires_operator=True)
        assignment = OperatorJobAssignment.objects.create(booking=other, operator=op, status='IN_PROGRESS')
        self.assertEqual(dispatch_booking_to_matching_operators(self.booking).operator_id, op.id)
        self.booking.operator_assignments.update(status='CANCELLED')
        assignment.booking.end_date = self.start+timedelta(hours=1)
        assignment.booking.save(update_fields=['end_date'])
        self.assertEqual(rank_matching_operators_for_booking(self.booking), [])
        assignment.status = 'REQUESTED'
        assignment.expires_at = timezone.now()-timedelta(seconds=1)
        assignment.save(update_fields=['status', 'expires_at'])
        self.assertEqual(rank_matching_operators_for_booking(self.booking)[0]['operator'].id, op.id)

    def test_retry_cooldown_and_manual_offline_preference(self):
        op = self.profile('retry_after_cooldown', 18.501)
        offer = dispatch_booking_to_matching_operators(self.booking)
        self.client.force_authenticate(op.user)
        self.client.post(f'/api/operator/jobs/{offer.id}/reject/', {'reason':'not now'}, format='json')
        self.assertFalse(self.booking.operator_assignments.filter(status='REQUESTED').exists())
        offer.requested_at = timezone.now()-timedelta(minutes=61)
        offer.save(update_fields=['requested_at'])
        op.is_available = False
        op.save(update_fields=['is_available'])
        retry_waiting_operator_bookings()
        self.assertFalse(self.booking.operator_assignments.filter(status='REQUESTED').exists())
        op.is_available = True
        op.save(update_fields=['is_available'])
        retry_waiting_operator_bookings()
        self.assertEqual(self.booking.operator_assignments.filter(status='REQUESTED').count(), 1)

    def test_expired_cancelled_booking_offer_is_closed_with_audit(self):
        op = self.profile('stale_cancel', 18.501)
        offer = OperatorJobAssignment.objects.create(booking=self.booking, operator=op, status='REQUESTED',
            expires_at=timezone.now()-timedelta(minutes=1))
        self.booking.status = 'Cancelled'
        self.booking.save(update_fields=['status'])
        expired, _, _ = process_operator_dispatch()
        self.assertEqual(expired, 1)
        offer.refresh_from_db()
        self.assertEqual(offer.status, 'CANCELLED')
        self.assertTrue(offer.status_history.filter(to_status='CANCELLED').exists())
        self.assertEqual(self.booking.operator_assignments.count(), 1)

    def test_stale_assigned_pointer_requires_reconciliation(self):
        op = self.profile('stale_pointer', 18.501)
        self.booking.operator_assigned = op.user
        self.booking.save(update_fields=['operator_assigned'])
        self.client.force_authenticate(self.farmer)
        result = self.client.get('/api/bookings/')
        booking = next(b for b in result.data if b['id'] == self.booking.id)
        self.assertEqual(booking['operator_matching_status'], 'Needs Reconciliation')
        self.assertIsNone(dispatch_booking_to_matching_operators(self.booking))
        self.assertFalse(self.booking.operator_assignments.exists())

    def test_prepaid_unverified_never_dispatched(self):
        self.profile('payment_guard', 18.501)
        self.booking.payment_before_approval = True
        self.booking.save(update_fields=['payment_before_approval'])
        self.assertIsNone(dispatch_booking_to_matching_operators(self.booking))
        self.assertFalse(self.booking.operator_assignments.exists())

    def test_waiting_can_cancel_and_initiate_refund(self):
        self.booking.payment_status = 'Captured'
        self.booking.status = 'Awaiting Dispatch'
        self.booking.save(update_fields=['payment_status', 'status'])
        self.client.force_authenticate(self.farmer)
        with patch('api.payment_views.refund_cancelled_booking') as refund:
            from rest_framework.response import Response
            refund.return_value = Response({'message':'Refund requested'}, status=200)
            result = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status':'Cancelled'}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data['status'], 'Cancelled')
        refund.assert_called_once()
