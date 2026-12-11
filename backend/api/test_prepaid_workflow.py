from django.utils import timezone as gps_test_timezone
from datetime import timedelta
import hashlib
import hmac
from unittest.mock import Mock, patch
from django.db import IntegrityError, transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, Notification, OperatorJobAssignment, OperatorProfile, User
from api.operator_retry import process_operator_dispatch
from api.operator_views import OP_ACTIVE_ASSIGNMENT_STATES
from api.prepaid_expiry import expire_prepaid_bookings


@override_settings(RAZORPAY_KEY_ID='rzp_test_unit_key', RAZORPAY_KEY_SECRET='unit_secret',
                   BOOKING_PAYMENT_HOLD_MINUTES=15, BOOKING_APPROVAL_TIMEOUT_HOURS=24)
class PrepaidWorkflowTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.create_user(username='pre_f', email='pre_f@example.test', role='Farmer')
        self.owner = User.objects.create_user(username='pre_o', email='pre_o@example.test', role='Owner')
        self.operator = User.objects.create_user(username='pre_op', email='pre_op@example.test', role='Operator')
        self.profile = OperatorProfile.objects.create(user=self.operator, verification_status='Verified', is_available=True,
            is_online=True, location_updated_at=gps_test_timezone.now(), current_latitude=18.52, current_longitude=73.85, supported_machinery=['Tractor'], service_radius_km=50)
        self.equipment = Equipment.objects.create(owner=self.owner, title='Prepaid tractor', category='Tractor',
            rental_price_per_hour=500, approval_status='Approved', is_available=True,
            location_latitude=18.52, location_longitude=73.85)
        self.start = timezone.now() + timedelta(days=2)
        self.client.force_authenticate(self.farmer)

    def reserve(self, operator=True):
        quote = self.client.post('/api/pricing/quote/', {'equipment_id': self.equipment.id,
            'start_date': self.start.isoformat(), 'end_date': (self.start+timedelta(hours=4)).isoformat(),
            'rental_type': 'hourly', 'duration': 4, 'farmer_lat': 18.52, 'farmer_lng': 73.85,
            'farm_address': 'Test field', 'requires_operator': operator, 'delivery_option': 'Pickup'}, format='json')
        self.assertEqual(quote.status_code, 200, quote.data)
        res = self.client.post('/api/bookings/', {'equipment': self.equipment.id, 'quote_id': quote.data['quote_id']}, format='json')
        self.assertEqual(res.status_code, 201, res.data)
        return Booking.objects.get(pk=res.data['id'])

    def pay(self, booking):
        gateway = Mock()
        gateway.order.create.side_effect = lambda data: {'id': 'order_prepaid_unit', 'amount': data['amount'], 'currency': 'INR'}
        gateway.payment.fetch.return_value = {'id': 'pay_prepaid_unit', 'order_id': 'order_prepaid_unit',
            'amount': int(booking.total_cost * 100), 'currency': 'INR', 'status': 'captured'}
        signature = hmac.new(b'unit_secret', b'order_prepaid_unit|pay_prepaid_unit', hashlib.sha256).hexdigest()
        self.client.force_authenticate(self.farmer)
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            order = self.client.post('/api/payments/razorpay/order/', {'booking_id': booking.id}, format='json')
            self.assertEqual(order.status_code, 200, order.data)
            self.assertEqual(order.data['amount'], int(booking.total_cost * 100))
            bad = self.client.post('/api/payments/razorpay/verify/', {'booking_id': booking.id,
                'razorpay_order_id': order.data['order_id'], 'razorpay_payment_id': 'pay_prepaid_unit',
                'razorpay_signature': '0'*64}, format='json')
            self.assertEqual(bad.status_code, 400)
            paid = self.client.post('/api/payments/razorpay/verify/', {'booking_id': booking.id,
                'razorpay_order_id': order.data['order_id'], 'razorpay_payment_id': 'pay_prepaid_unit',
                'razorpay_signature': signature}, format='json')
            self.assertEqual(paid.status_code, 200, paid.data)
        booking.refresh_from_db()
        return gateway

    def add_operator(self, number, latitude):
        user = User.objects.create_user(
            username=f'pre_op_{number:02d}', email=f'pre_op_{number:02d}@example.test',
            role='Operator', phone_number=f'90000000{number:02d}',
        )
        return OperatorProfile.objects.create(
            user=user, full_name=f'Prepaid Operator {number:02d}', verification_status='Verified',
            is_available=True, is_online=True, location_updated_at=timezone.now(),
            current_latitude=latitude, current_longitude=73.85,
            supported_machinery=['Tractor'], service_radius_km=50,
        )

    def assert_single_active_assignment(self, booking, expected):
        active = booking.operator_assignments.filter(status__in=OP_ACTIVE_ASSIGNMENT_STATES)
        self.assertEqual(list(active.values_list('pk', flat=True)), [expected.pk])
        self.assertEqual(
            booking.operator_assignments.filter(status='REQUESTED').count(),
            int(expected.status == 'REQUESTED'),
        )

    def booking_dashboard_row(self, user, booking_id):
        self.client.force_authenticate(user)
        response = self.client.get('/api/bookings/')
        self.assertEqual(response.status_code, 200, response.data)
        return next(row for row in response.data if row['id'] == booking_id)

    def assert_participant_dispatch_state(self, booking, assignment, *, display_status, matching_status):
        for participant in (self.farmer, self.owner):
            with self.subTest(participant=participant.username, state=display_status):
                row = self.booking_dashboard_row(participant, booking.pk)
                details = row['operator_assignment_details']
                self.assertEqual(row['operator_matching_status'], matching_status)
                self.assertEqual(details['id'], assignment.pk)
                self.assertEqual(details['status'], display_status)
                expected_name = (
                    assignment.operator.full_name
                    or assignment.operator.user.get_full_name()
                    or assignment.operator.user.username
                )
                self.assertEqual(details['operator_name'], expected_name)
                self.assertTrue(row['actions']['payment_verified'])
                if display_status != 'Accepted':
                    self.assertEqual(details['phone'], '')
                    self.assertEqual(details['email'], '')

    def test_prepaid_rejection_timeout_reassignment_and_dashboard_sync(self):
        booking = self.reserve()
        gateway = self.pay(booking)
        self.assertEqual(booking.payment_status, 'Captured')
        capture = booking.payment_transactions.get(status='Captured', purpose='FULL')
        self.assertEqual(capture.amount, booking.total_cost)
        self.assertTrue(capture.razorpay_payment_id)
        gateway.order.create.assert_called_once()
        gateway.payment.fetch.assert_called_once()

        second_profile = self.add_operator(2, 18.521)
        third_profile = self.add_operator(3, 18.522)
        self.client.force_authenticate(self.owner)
        approved = self.client.patch(
            f'/api/bookings/{booking.id}/status/', {'status': 'Approved'}, format='json',
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        first_offer = booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(first_offer.operator_id, self.profile.id)
        self.assert_single_active_assignment(booking, first_offer)
        self.assert_participant_dispatch_state(
            booking, first_offer, display_status='Request Sent', matching_status='Offer Pending',
        )

        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                OperatorJobAssignment.objects.create(
                    booking=booking, operator=second_profile, status='REQUESTED',
                    expires_at=timezone.now() + timedelta(minutes=4),
                )

        self.client.force_authenticate(self.operator)
        first_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(first_dashboard.status_code, 200, first_dashboard.data)
        self.assertEqual([item['id'] for item in first_dashboard.data['new_requests']], [first_offer.id])

        rejected = self.client.post(
            f'/api/operator/jobs/{first_offer.id}/reject/', {'reason': 'Unavailable'}, format='json',
        )
        self.assertEqual(rejected.status_code, 200, rejected.data)
        self.assertTrue(rejected.data['reassignment_created'])
        second_offer = booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(second_offer.operator_id, second_profile.id)
        self.assert_single_active_assignment(booking, second_offer)
        self.assert_participant_dispatch_state(
            booking, second_offer, display_status='Request Sent', matching_status='Offer Pending',
        )

        self.client.force_authenticate(self.operator)
        rejected_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(rejected_dashboard.status_code, 200, rejected_dashboard.data)
        self.assertFalse(rejected_dashboard.data['new_requests'])
        self.assertIn(first_offer.id, [item['id'] for item in rejected_dashboard.data['history_jobs']])
        self.client.force_authenticate(second_profile.user)
        second_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(second_dashboard.status_code, 200, second_dashboard.data)
        self.assertEqual([item['id'] for item in second_dashboard.data['new_requests']], [second_offer.id])

        second_offer.expires_at = timezone.now() - timedelta(seconds=1)
        second_offer.save(update_fields=['expires_at'])
        expired, _, _ = process_operator_dispatch()
        self.assertEqual(expired, 1)
        second_offer.refresh_from_db()
        self.assertEqual(second_offer.status, 'CANCELLED')
        self.assertTrue(second_offer.status_history.filter(to_status='CANCELLED', actor_role='System').exists())
        third_offer = booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(third_offer.operator_id, third_profile.id)
        self.assert_single_active_assignment(booking, third_offer)
        self.assert_participant_dispatch_state(
            booking, third_offer, display_status='Request Sent', matching_status='Offer Pending',
        )

        self.client.force_authenticate(second_profile.user)
        expired_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(expired_dashboard.status_code, 200, expired_dashboard.data)
        self.assertFalse(expired_dashboard.data['new_requests'])
        self.assertIn(second_offer.id, [item['id'] for item in expired_dashboard.data['cancelled_jobs']])
        self.client.force_authenticate(third_profile.user)
        third_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(third_dashboard.status_code, 200, third_dashboard.data)
        self.assertEqual([item['id'] for item in third_dashboard.data['new_requests']], [third_offer.id])

        accepted = self.client.post(f'/api/operator/jobs/{third_offer.id}/accept/')
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(accepted.data['status'], 'ACCEPTED')
        booking.refresh_from_db()
        third_offer.refresh_from_db()
        self.assertEqual(booking.operator_assigned_id, third_profile.user_id)
        self.assert_single_active_assignment(booking, third_offer)
        self.assert_participant_dispatch_state(
            booking, third_offer, display_status='Accepted', matching_status='Assigned',
        )
        self.assertEqual(
            self.booking_dashboard_row(self.farmer, booking.pk)['operator_assignment_details']['email'],
            third_profile.user.email,
        )
        self.client.force_authenticate(third_profile.user)
        accepted_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(accepted_dashboard.status_code, 200, accepted_dashboard.data)
        self.assertFalse(accepted_dashboard.data['new_requests'])
        self.assertIn(third_offer.id, [item['id'] for item in accepted_dashboard.data['upcoming_jobs']])

    def test_operator_workflow_with_verified_full_payment(self):
        booking = self.reserve()
        self.assertFalse(Notification.objects.filter(user=self.owner).exists())
        self.client.force_authenticate(self.owner)
        self.assertNotIn(booking.id, [item['id'] for item in self.client.get('/api/bookings/').data])
        self.assertEqual(self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Approved'}, format='json').status_code, 400)
        self.pay(booking)
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertTrue(booking.owner_approval_deadline)
        self.client.force_authenticate(self.owner)
        self.assertIn(booking.id, [item['id'] for item in self.client.get('/api/bookings/').data])
        approved = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(approved.status_code, 200, approved.data)
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.client.force_authenticate(self.operator)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/accept/').status_code, 200)
        for state in ['TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP']:
            res = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':state}, format='json')
            self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':'MACHINE_COLLECTED'}, format='json').status_code, 409)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/confirm-handover/').status_code, 200)
        self.client.force_authenticate(self.operator)
        for state in ['MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM']:
            res = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':state}, format='json')
            self.assertEqual(res.status_code, 200, res.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(minutes=1)):
            started = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':'IN_PROGRESS'}, format='json')
            self.assertEqual(started.status_code, 200, started.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(hours=1)):
            done = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':'WORK_COMPLETED'}, format='json')
            self.assertEqual(done.status_code, 200, done.data)
        self.client.force_authenticate(self.owner)
        premature = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Closed'}, format='json')
        self.assertEqual(premature.status_code, 400)
        self.client.force_authenticate(self.farmer)
        verified = self.client.post(f'/api/bookings/{booking.id}/verify-service/')
        self.assertEqual(verified.status_code, 200, verified.data)
        self.assertEqual(verified.data['status'], 'Completed')
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/confirm-return/').status_code, 409)
        self.client.force_authenticate(self.operator)
        for state in ('RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        self.client.force_authenticate(self.owner)
        returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        self.assertEqual(returned.data['status'], 'Closed')
        self.assertEqual(returned.data['work_duration_seconds'], 3540)

    def _exercise_flexible_work_window(self, *, late):
        booking = self.reserve()
        self.pay(booking)
        self.client.force_authenticate(self.owner)
        approved = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(approved.status_code, 200, approved.data)
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.client.force_authenticate(self.operator)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/accept/').status_code, 200)
        for target in ('TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP'):
            response = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': target}, format='json')
            self.assertEqual(response.status_code, 200, response.data)
        denied = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'MACHINE_COLLECTED'}, format='json')
        self.assertEqual(denied.status_code, 409)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/confirm-handover/').status_code, 200)
        self.client.force_authenticate(self.operator)
        for target in ('MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM'):
            response = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': target}, format='json')
            self.assertEqual(response.status_code, 200, response.data)
        actual_start = timezone.now()
        if late:
            booking.start_date = actual_start - timedelta(hours=5)
            booking.end_date = actual_start - timedelta(hours=3)
            booking.save(update_fields=['start_date', 'end_date'])
        else:
            self.assertGreater(booking.start_date, actual_start)
        # Advisory UI permission and enforced endpoint must agree outside the window.
        data = self.client.get('/api/operator/dashboard/').data
        item = next(job for job in data['active_jobs'] if job['id'] == assignment.id)
        self.assertEqual(item['actions']['operator_next']['status'], 'IN_PROGRESS')
        self.assertTrue(item['actions']['operator_next']['allowed'], item['actions']['operator_next'])
        self.client.force_authenticate(self.farmer)
        denied = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'IN_PROGRESS'}, format='json')
        self.assertEqual(denied.status_code, 403)
        self.client.force_authenticate(self.operator)
        with patch('django.utils.timezone.now', return_value=actual_start):
            response = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'IN_PROGRESS'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        booking.refresh_from_db(); assignment.refresh_from_db()
        self.assertEqual(booking.work_started_at, actual_start)
        self.assertEqual(assignment.work_started_at, actual_start)
        from api.reservation_rules import conflicting_reservations
        self.assertTrue(conflicting_reservations(self.equipment, actual_start+timedelta(hours=1), actual_start+timedelta(hours=2)).filter(pk=booking.pk).exists())
        actual_finish = actual_start + timedelta(minutes=37)
        with patch('django.utils.timezone.now', return_value=actual_finish):
            response = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'WORK_COMPLETED'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        booking.refresh_from_db(); assignment.refresh_from_db()
        self.assertEqual(booking.work_completed_at, actual_finish)
        self.assertEqual(assignment.completed_at, actual_finish)
        self.assertEqual(response.data['work_duration_seconds'], 2220)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/confirm-return/').status_code, 409)
        self.client.force_authenticate(self.operator)
        for target in ('RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'):
            response = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': target}, format='json')
            self.assertEqual(response.status_code, 200, response.data)
        self.client.force_authenticate(self.owner)
        returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        self.assertEqual(returned.data['work_duration_seconds'], 2220)
        self.assertEqual(returned.data['status'], 'Completed')  # Farmer verification is independent of return.
        assignment.refresh_from_db()
        self.assertEqual(assignment.status, 'COMPLETED')
        self.client.force_authenticate(self.farmer)
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/verify-service/').data['status'], 'Closed')

    def test_operator_start_still_requires_capture_and_arrival(self):
        booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment,
            start_date=self.start, end_date=self.start+timedelta(hours=2), total_cost=500,
            status='Arrived', requires_operator=True, operator_assigned=self.operator)
        assignment = OperatorJobAssignment.objects.create(booking=booking, operator=self.profile,
            status='ARRIVED_AT_FARM', owner_handover_confirmed_at=timezone.now())
        self.client.force_authenticate(self.operator)
        dashboard = self.client.get('/api/operator/dashboard/').data
        job = next(item for item in dashboard['active_jobs'] if item['id'] == assignment.id)
        self.assertFalse(job['actions']['operator_next']['allowed'])
        self.assertIn('verified captured payment', job['actions']['operator_next']['reason'])
        denied = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'IN_PROGRESS'}, format='json')
        self.assertEqual(denied.status_code, 409, denied.data)
        assignment.status = 'TRAVELLING_TO_FARM'
        assignment.save(update_fields=['status'])
        denied = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'IN_PROGRESS'}, format='json')
        self.assertEqual(denied.status_code, 400, denied.data)

    def test_operator_can_start_before_scheduled_window_and_return(self):
        self._exercise_flexible_work_window(late=False)

    def test_operator_can_start_after_scheduled_window_and_return(self):
        self._exercise_flexible_work_window(late=True)

    def test_return_before_farmer_verification_and_duplicate_requests(self):
        booking = self.reserve()
        self.pay(booking)
        booking.status = 'Completed'
        booking.operator_assigned = self.operator
        booking.work_started_at = timezone.now() - timedelta(hours=1)
        booking.work_completed_at = timezone.now()
        booking.save(update_fields=['status', 'operator_assigned', 'work_started_at', 'work_completed_at'])
        job = OperatorJobAssignment.objects.create(booking=booking, operator=self.profile,
            status='WORK_COMPLETED', work_started_at=booking.work_started_at, completed_at=booking.work_completed_at,
            pickup_latitude=18.52, pickup_longitude=73.85, destination_latitude=18.6, destination_longitude=73.9)
        from io import StringIO
        from django.core.management import call_command
        from django.core.management.base import CommandError
        output = StringIO()
        call_command('audit_operator_assignments', stdout=output)
        self.assertNotIn(f'assignment={job.id} ', output.getvalue())
        with self.assertRaises(CommandError):
            call_command('audit_operator_assignments', resolve_completed_as_cancelled=job.id, reason='must not cancel ongoing return', stdout=StringIO())
        from ai.job_matcher import schedule_conflicts
        other = Booking(equipment=self.equipment, start_date=booking.start_date, end_date=booking.end_date)
        self.assertTrue(schedule_conflicts(self.profile, other))
        self.client.force_authenticate(self.farmer)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/status/', {'status':'RETURNING_TO_PICKUP'}, format='json').status_code, 403)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/confirm-return/').status_code, 409)
        self.client.force_authenticate(self.operator)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/status/', {'status':'ARRIVED_AT_RETURN'}, format='json').status_code, 400)
        for state in ('RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'):
            response = self.client.post(f'/api/operator/jobs/{job.id}/status/', {'status':state}, format='json')
            self.assertEqual(response.status_code, 200, response.data)
            if state == 'RETURNING_TO_PICKUP':
                location = self.client.post(f'/api/operator/jobs/{job.id}/location/', {'latitude':18.52, 'longitude':73.85}, format='json')
                self.assertEqual(location.status_code, 200, location.data)
                self.assertEqual(location.data['estimated_travel_distance_km'], 0.0)
        self.client.force_authenticate(self.owner)
        returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        self.assertEqual(returned.data['status'], 'Completed')
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/confirm-return/').status_code, 200)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.total_jobs_completed, 1)
        self.assertFalse(schedule_conflicts(self.profile, other))
        self.client.force_authenticate(self.farmer)
        closed = self.client.post(f'/api/bookings/{booking.id}/verify-service/')
        self.assertEqual(closed.status_code, 200, closed.data)
        self.assertEqual(closed.data['status'], 'Closed')

    def test_expired_unpaid_hold_is_cancelled_without_refund(self):
        booking = self.reserve(operator=False)
        booking.payment_hold_expires_at = timezone.now() - timedelta(seconds=1)
        booking.save(update_fields=['payment_hold_expires_at'])
        with patch('api.payment_views.refund_cancelled_booking') as refund:
            expired, attempts = expire_prepaid_bookings()
        booking.refresh_from_db()
        self.assertEqual((expired, attempts, booking.status), (1, 0, 'Cancelled'))
        refund.assert_not_called()

    def test_expired_owner_review_initiates_refund(self):
        booking = self.reserve(operator=False)
        self.pay(booking)
        booking.owner_approval_deadline = timezone.now() - timedelta(seconds=1)
        booking.save(update_fields=['owner_approval_deadline'])
        with patch('api.payment_views.refund_cancelled_booking') as refund:
            expired, attempts = expire_prepaid_bookings()
        booking.refresh_from_db()
        self.assertEqual((expired, attempts, booking.status), (1, 1, 'Cancelled'))
        refund.assert_called_once()

    def test_equipment_only_rejection_requests_provider_refund(self):
        booking = self.reserve(operator=False)
        gateway = self.pay(booking)
        gateway.payment.refund.return_value = {'id': 'rfnd_prepaid_unit', 'amount': int(booking.total_cost*100), 'status': 'processed'}
        self.client.force_authenticate(self.owner)
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            rejected = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Rejected'}, format='json')
        self.assertEqual(rejected.status_code, 200, rejected.data)
        self.assertEqual(rejected.data['payment_status'], 'Refunded')
        gateway.payment.refund.assert_called_once()
        self.assertEqual(Booking.objects.get(pk=booking.id).status, 'Rejected')

    def test_offline_operator_is_dispatched_then_cancel_refunds(self):
        self.profile.is_online = False
        self.profile.save(update_fields=['is_online'])
        booking = self.reserve()
        gateway = self.pay(booking)
        gateway.payment.refund.return_value = {'id': 'rfnd_unavailable', 'amount': int(booking.total_cost*100), 'status': 'processed'}
        self.client.force_authenticate(self.owner)
        approved = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(approved.data['operator_dispatch_status'], 'REQUESTED')
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.assertEqual(assignment.operator_id, self.profile.id)
        self.client.force_authenticate(self.farmer)
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            cancelled = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Cancelled'}, format='json')
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        self.assertEqual(cancelled.data['payment_status'], 'Refunded')
        assignment.refresh_from_db()
        self.assertEqual(assignment.status, 'CANCELLED')
        gateway.payment.refund.assert_called_once()

    def test_paid_after_expiry_is_not_submitted_and_refund_is_scheduled(self):
        booking = self.reserve(operator=False)
        gateway = Mock()
        gateway.order.create.side_effect = lambda data: {'id':'order_late_unit', 'amount':data['amount'], 'currency':'INR'}
        gateway.payment.fetch.return_value = {'id':'pay_late_unit', 'order_id':'order_late_unit',
            'amount':int(booking.total_cost*100), 'currency':'INR', 'status':'captured'}
        signature = hmac.new(b'unit_secret', b'order_late_unit|pay_late_unit', hashlib.sha256).hexdigest()
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            order = self.client.post('/api/payments/razorpay/order/', {'booking_id':booking.id}, format='json')
            self.assertEqual(order.status_code, 200, order.data)
            Booking.objects.filter(pk=booking.id).update(payment_hold_expires_at=timezone.now()-timedelta(seconds=1))
            with patch('api.payment_views._auto_refund_closed_booking') as refund, self.captureOnCommitCallbacks(execute=True):
                paid = self.client.post('/api/payments/razorpay/verify/', {'booking_id':booking.id,
                    'razorpay_order_id':'order_late_unit', 'razorpay_payment_id':'pay_late_unit',
                    'razorpay_signature':signature}, format='json')
            self.assertEqual(paid.status_code, 200, paid.data)
            refund.assert_called_once_with(booking.id)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Cancelled')
        self.assertIsNone(booking.booking_submitted_at)
        self.client.force_authenticate(self.owner)
        self.assertNotIn(booking.id, [item['id'] for item in self.client.get('/api/bookings/').data])

    def test_slot_reserved_while_payment_pending(self):
        booking = self.reserve(operator=False)
        response = self.client.post('/api/equipment/availability/', {'equipment_id':self.equipment.id,
            'start_date':self.start.isoformat(), 'end_date':(self.start+timedelta(hours=4)).isoformat()}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data['available'])
        self.assertEqual(booking.status, 'Pending')

    def test_equipment_only_full_journey_and_return_before_verification(self):
        booking = self.reserve(operator=False)
        self.pay(booking)
        self.client.force_authenticate(self.owner)
        for state in ('Approved', 'In Transit', 'Arrived'):
            result = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(minutes=2)):
            started = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'In Progress'}, format='json')
            self.assertEqual(started.status_code, 200, started.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(minutes=22)):
            done = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Completed'}, format='json')
            self.assertEqual(done.status_code, 200, done.data)
        self.assertFalse(OperatorJobAssignment.objects.filter(booking=booking).exists())
        returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        self.assertEqual(returned.data['status'], 'Completed')
        self.client.force_authenticate(self.farmer)
        verified = self.client.post(f'/api/bookings/{booking.id}/verify-service/')
        self.assertEqual(verified.status_code, 200, verified.data)
        self.assertEqual(verified.data['status'], 'Closed')
        replay = self.client.post(f'/api/bookings/{booking.id}/verify-service/')
        self.assertEqual(replay.status_code, 200, replay.data)

    def test_every_operator_milestone_updates_dashboard_notifications_and_return(self):
        booking = self.reserve()
        self.pay(booking)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Approved'}, format='json').status_code, 200)
        job = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.client.force_authenticate(self.operator)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/accept/').status_code, 200)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual([item['id'] for item in data['upcoming_jobs']], [job.id])
        self.assertEqual(data['active_jobs'], [])
        self.assertEqual(data['profile']['current_work_status'], 'Available')

        expected = [
            ('TRAVELLING_TO_PICKUP', 'Awaiting Dispatch'), ('ARRIVED_AT_PICKUP', 'Awaiting Dispatch'),
            ('MACHINE_COLLECTED', 'In Transit'), ('TRAVELLING_TO_FARM', 'In Transit'),
            ('ARRIVED_AT_FARM', 'Arrived'), ('IN_PROGRESS', 'In Progress'),
            ('WORK_COMPLETED', 'Completed'), ('RETURNING_TO_PICKUP', 'Completed'),
            ('ARRIVED_AT_RETURN', 'Completed'),
        ]
        with patch('django.utils.timezone.now', return_value=self.start + timedelta(minutes=1)):
            for milestone, booking_status in expected:
                with self.subTest(milestone=milestone):
                    if milestone == 'MACHINE_COLLECTED':
                        self.client.force_authenticate(self.owner)
                        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/confirm-handover/').status_code, 200)
                        self.client.force_authenticate(self.operator)
                    before_data = self.client.get('/api/operator/dashboard/').data
                    current = next(item for item in before_data['active_jobs'] + before_data['upcoming_jobs'] if item['id'] == job.id)
                    self.assertEqual(current['actions']['operator_next']['status'], milestone)
                    self.assertTrue(current['actions']['operator_next']['allowed'], current['actions']['operator_next'])
                    before = {user.id: Notification.objects.filter(user=user).count() for user in (self.farmer, self.owner)}
                    response = self.client.patch(f'/api/operator/jobs/{job.id}/status/', {'status': milestone}, format='json')
                    self.assertEqual(response.status_code, 200, response.data)
                    self.assertEqual(response.data['status'], milestone)
                    next_action = response.data['actions']['operator_next']
                    self.assertIsInstance(next_action['allowed'], bool)
                    self.assertIsInstance(next_action['reason'], str)
                    next_index = [state for state, _ in expected].index(milestone) + 1
                    self.assertEqual(next_action['status'], expected[next_index][0] if next_index < len(expected) else None)
                    if milestone == 'ARRIVED_AT_PICKUP':
                        self.assertFalse(next_action['allowed'])
                        self.assertIn('handover', next_action['reason'])
                    elif milestone == 'ARRIVED_AT_RETURN':
                        self.assertFalse(next_action['allowed'])
                        self.assertIn('Owner', next_action['reason'])
                    booking.refresh_from_db()
                    self.assertEqual(booking.status, booking_status)
                    for user in (self.farmer, self.owner):
                        self.assertGreater(Notification.objects.filter(user=user).count(), before[user.id])
                    data = self.client.get('/api/operator/dashboard/').data
                    self.assertEqual([item['id'] for item in data['active_jobs']], [job.id])
                    self.assertEqual(data['profile']['current_work_status'], 'On Job')
                    self.assertEqual(data['summary']['active_jobs_count'], 1)
                    repeat = self.client.patch(f'/api/operator/jobs/{job.id}/status/', {'status': milestone}, format='json')
                    self.assertEqual(repeat.status_code, 400)
            self.client.force_authenticate(self.owner)
            returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
            self.assertEqual(returned.status_code, 200, returned.data)
            self.client.force_authenticate(self.operator)
            data = self.client.get('/api/operator/dashboard/').data
            self.assertEqual(data['active_jobs'], [])
            self.assertEqual(data['upcoming_jobs'], [])
            self.assertEqual([item['id'] for item in data['completed_jobs']], [job.id])
            self.assertEqual(data['summary']['total_jobs_completed'], 1)
            self.assertEqual(data['profile']['current_work_status'], 'Available')
            self.assertIn(job.id, [item['id'] for item in data['history_jobs']])
            booking.refresh_from_db()
            self.assertEqual(booking.status, 'Completed')  # farmer verification is independent of return
            self.assertIsNotNone(booking.equipment_returned_at)
