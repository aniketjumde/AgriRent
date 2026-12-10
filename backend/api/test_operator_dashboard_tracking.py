from django.utils import timezone as gps_test_timezone
from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import User, Equipment, Booking, OperatorProfile, OperatorJobAssignment, PaymentTransaction


class OperatorDashboardTrackingTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.create_user(username='track_farmer', email='track-f@example.test', password='test', role='Farmer')
        self.owner = User.objects.create_user(username='track_owner', email='track-own@example.test', password='test', role='Owner')
        self.operator = User.objects.create_user(username='track_op', email='track-op@example.test', password='test', role='Operator')
        self.other = User.objects.create_user(username='track_other', email='track-other@example.test', password='test', role='Farmer')
        self.profile = OperatorProfile.objects.create(user=self.operator, verification_status='Verified', is_available=True,
            is_online=True, location_updated_at=gps_test_timezone.now(), current_latitude=18.52, current_longitude=73.85, supported_machinery=['Tractor'], service_radius_km=50)
        self.equipment = Equipment.objects.create(owner=self.owner, title='Tracking tractor', category='Tractor', description='Test',
            rental_price_per_hour=500, approval_status='Approved', is_available=True, location_latitude=18.52, location_longitude=73.85)

    def job(self, status, start, **kwargs):
        booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment, start_date=start,
            end_date=start + timedelta(hours=2), total_cost=1000, status='Awaiting Dispatch', requires_operator=True,
            farm_latitude=18.6, farm_longitude=73.9, operator_assigned=self.operator if status != 'REQUESTED' else None)
        return OperatorJobAssignment.objects.create(booking=booking, operator=self.profile, status=status,
            pickup_latitude=18.52, pickup_longitude=73.85, destination_latitude=18.6, destination_longitude=73.9, **kwargs)

    def test_schedule_buckets_counts_and_untruncated_history(self):
        now = timezone.now()
        scheduled = self.job('ACCEPTED', now + timedelta(days=3))
        due = self.job('ACCEPTED', now - timedelta(hours=1))
        ongoing = self.job('TRAVELLING_TO_FARM', now + timedelta(days=1))
        completed = [self.job('COMPLETED', now - timedelta(days=i+2)) for i in range(17)]
        cancelled = self.job('CANCELLED', now + timedelta(days=5))
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual([j['id'] for j in data['upcoming_jobs']], [due.id, scheduled.id])
        self.assertEqual({j['id'] for j in data['ongoing_jobs']}, {ongoing.id})
        self.assertEqual(len(data['completed_jobs']), len(completed))
        self.assertEqual([j['id'] for j in data['cancelled_jobs']], [cancelled.id])
        self.assertEqual(data['summary']['active_jobs_count'], len(data['active_jobs']))
        self.assertEqual(data['summary']['upcoming_jobs_count'], 2)
        self.assertEqual(data['summary']['total_jobs_completed'], 17)
        self.assertEqual(data['upcoming_jobs'][1]['booking_id'], scheduled.booking_id)

    def test_due_unstarted_job_is_scheduled_and_available_until_travel(self):
        job = self.job('ACCEPTED', timezone.now() - timedelta(minutes=10))
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual([j['id'] for j in data['upcoming_jobs']], [job.id])
        self.assertEqual(data['active_jobs'], [])
        self.assertEqual(data['profile']['current_work_status'], 'Available')
        self.assertEqual(data['summary']['active_jobs_count'], 0)

    def test_dispatch_requires_verified_full_capture_for_legacy_booking_too(self):
        job = self.job('ACCEPTED', timezone.now() + timedelta(hours=1))
        self.assertFalse(job.booking.requires_return_confirmation)
        self.client.force_authenticate(self.operator)
        for amount, payment_id, error in [(None, None, None), (500, 'test_partial', None),
                                           (1000, None, None), (1000, 'test_duplicate', 'DUPLICATE_CAPTURE')]:
            if amount is not None:
                PaymentTransaction.objects.create(booking=job.booking, farmer=self.farmer, amount=amount,
                    razorpay_order_id='test_order', razorpay_payment_id=payment_id, status='Captured', error_code=error)
            data = self.client.get('/api/operator/dashboard/').data
            action = data['upcoming_jobs'][0]['actions']['operator_next']
            self.assertEqual(action['status'], 'TRAVELLING_TO_PICKUP')
            self.assertFalse(action['allowed'])
            self.assertIn('verified full payment', action['reason'])
            result = self.client.patch(f'/api/operator/jobs/{job.id}/status/', {'status': 'TRAVELLING_TO_PICKUP'}, format='json')
            self.assertEqual(result.status_code, 409)
        PaymentTransaction.objects.create(booking=job.booking, farmer=self.farmer, amount=job.booking.total_cost,
            razorpay_order_id='test_full_order', razorpay_payment_id='test_full_payment', status='Captured')
        action = self.client.get('/api/operator/dashboard/').data['upcoming_jobs'][0]['actions']['operator_next']
        self.assertTrue(action['allowed'], action)
        response = self.client.patch(f'/api/operator/jobs/{job.id}/status/', {'status': 'TRAVELLING_TO_PICKUP'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual(data['upcoming_jobs'], [])
        self.assertEqual([j['id'] for j in data['active_jobs']], [job.id])
        self.assertEqual(data['profile']['current_work_status'], 'On Job')

    def test_tracking_permissions_location_and_missing_destination(self):
        job = self.job('ACCEPTED', timezone.now() + timedelta(days=2), current_operator_lat=None, current_operator_lng=None)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f'/api/operator/jobs/{job.id}/tracking/').status_code, 403)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/location/', {'latitude': 18.5, 'longitude': 73.8}, format='json').status_code, 403)
        self.client.force_authenticate(self.operator)
        response = self.client.post(f'/api/operator/jobs/{job.id}/location/', {'latitude': 18.5, 'longitude': 73.8}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertIsNotNone(response.data['estimated_arrival_minutes'])
        job.refresh_from_db()
        self.assertEqual(float(job.current_operator_lat), 18.5)
        self.client.force_authenticate(self.farmer)
        tracking = self.client.get(f'/api/operator/jobs/{job.id}/tracking/')
        self.assertEqual(tracking.status_code, 200)
        self.assertEqual(tracking.data['operator']['current_latitude'], 18.5)
        job.status = 'MACHINE_COLLECTED'
        job.destination_latitude = None
        job.destination_longitude = None
        job.save()
        self.client.force_authenticate(self.operator)
        response = self.client.post(f'/api/operator/jobs/{job.id}/location/', {'latitude': 18.51, 'longitude': 73.81}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data['estimated_arrival_minutes'])
        job.refresh_from_db()
        self.assertIsNone(job.eta_timestamp)

    def test_accept_without_eta_and_reject_overlapping_offer(self):
        now = timezone.now()
        first = self.job('REQUESTED', now + timedelta(days=2), estimated_arrival_minutes=None, expires_at=now+timedelta(minutes=10))
        self.client.force_authenticate(self.operator)
        result = self.client.post(f'/api/operator/jobs/{first.id}/accept/')
        self.assertEqual(result.status_code, 200, result.data)
        first.refresh_from_db()
        self.assertIsNone(first.eta_timestamp)
        second = self.job('REQUESTED', now + timedelta(days=2, hours=1), expires_at=now+timedelta(minutes=10))
        result = self.client.post(f'/api/operator/jobs/{second.id}/accept/')
        self.assertEqual(result.status_code, 409)
        second.refresh_from_db()
        self.assertEqual(second.status, 'REQUESTED')

    def test_expired_offer_is_not_presented(self):
        job = self.job('REQUESTED', timezone.now() + timedelta(days=2), expires_at=timezone.now()-timedelta(seconds=1))
        self.client.force_authenticate(self.operator)
        response = self.client.get('/api/operator/dashboard/')
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(job.id, [item['id'] for item in response.data['new_requests']])
        job.refresh_from_db()
        self.assertEqual(job.status, 'CANCELLED')

    def test_transition_retargets_eta_and_synchronizes_booking(self):
        job = self.job('ARRIVED_AT_PICKUP', timezone.now() + timedelta(days=2),
            current_operator_lat=18.52, current_operator_lng=73.85, estimated_arrival_minutes=2)
        self.client.force_authenticate(self.farmer)
        denied = self.client.post(f'/api/operator/jobs/{job.id}/confirm-handover/')
        self.assertEqual(denied.status_code, 403)
        self.client.force_authenticate(self.owner)
        handover = self.client.post(f'/api/operator/jobs/{job.id}/confirm-handover/')
        self.assertEqual(handover.status_code, 200, handover.data)
        timestamp = handover.data['owner_handover_confirmed_at']
        audit = job.status_history.get(note='Owner confirmed machinery handover.')
        self.assertEqual((audit.actor_id, audit.actor_role), (self.owner.id, 'Owner'))
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/confirm-handover/').data['owner_handover_confirmed_at'], timestamp)
        self.client.force_authenticate(self.operator)
        response = self.client.patch(f'/api/operator/jobs/{job.id}/status/', {'status': 'MACHINE_COLLECTED'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        job.refresh_from_db()
        job.booking.refresh_from_db()
        self.assertEqual(job.booking.status, 'In Transit')
        self.assertGreater(job.estimated_travel_distance_km, 0)
        self.assertGreater(job.estimated_arrival_minutes, 2)
        self.client.force_authenticate(self.farmer)
        tracking = self.client.get(f'/api/operator/jobs/{job.id}/tracking/')
        self.assertEqual(tracking.data['status'], 'MACHINE_COLLECTED')
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.get(f'/api/operator/jobs/{job.id}/tracking/').status_code, 200)

    def test_legacy_booking_without_farm_coordinates_is_not_dispatched(self):
        from ai.job_matcher import rank_matching_operators_for_booking
        from api.operator_views import _operator_is_eligible
        start = timezone.now() + timedelta(days=10)
        booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment, start_date=start,
            end_date=start + timedelta(hours=2), total_cost=1000, status='Approved', requires_operator=True,
            farm_latitude=None, farm_longitude=None)
        self.assertFalse(_operator_is_eligible(self.profile, booking))
        self.assertEqual(rank_matching_operators_for_booking(booking), [])

    def test_eta_clears_after_arrival_even_if_further_location_is_reported(self):
        job = self.job('ARRIVED_AT_FARM', timezone.now() + timedelta(days=2), estimated_arrival_minutes=20)
        self.client.force_authenticate(self.operator)
        result = self.client.post(f'/api/operator/jobs/{job.id}/location/', {'latitude': 18.6, 'longitude': 73.9}, format='json')
        self.assertEqual(result.status_code, 200)
        self.assertIsNone(result.data['estimated_arrival_minutes'])
        job.refresh_from_db()
        self.assertIsNone(job.eta_timestamp)

    def test_stale_or_returned_assignments_are_reviewed_not_active_and_availability_is_derived(self):
        now = timezone.now()
        future = self.job('ACCEPTED', now + timedelta(days=3))
        stale = self.job('ACCEPTED', now - timedelta(hours=4))
        returned = self.job('TRAVELLING_TO_FARM', now, )
        returned.booking.equipment_returned_at = now
        returned.booking.save(update_fields=['equipment_returned_at'])
        cancelled = self.job('TRAVELLING_TO_PICKUP', now)
        cancelled.booking.status = 'Cancelled'
        cancelled.booking.save(update_fields=['status'])
        self.profile.current_work_status = 'On Job'
        self.profile.save(update_fields=['current_work_status'])
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual(data['active_jobs'], [])
        self.assertEqual([j['id'] for j in data['upcoming_jobs']], [future.id])
        self.assertEqual({j['id'] for j in data['review_jobs']}, {stale.id, returned.id, cancelled.id})
        self.assertTrue(all(j['needs_reconciliation'] for j in data['review_jobs']))
        self.assertEqual(data['summary']['active_jobs_count'], 0)
        self.assertEqual(data['profile']['current_work_status'], 'Available')
        self.assertEqual(self.client.patch(f'/api/operator/jobs/{stale.id}/status/', {'status': 'TRAVELLING_TO_PICKUP'}, format='json').status_code, 409)
        # Reading the dashboard does not silently rewrite historical records.
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.current_work_status, 'On Job')

    def test_incompatible_unstarted_assignment_does_not_make_operator_busy(self):
        job = self.job('ACCEPTED', timezone.now() - timedelta(minutes=10))
        self.client.force_authenticate(self.operator)
        for booking_status in ('Pending', 'In Transit', 'Arrived', 'In Progress'):
            with self.subTest(booking_status=booking_status):
                job.booking.status = booking_status
                job.booking.save(update_fields=['status'])
                data = self.client.get('/api/operator/dashboard/').data
                self.assertEqual(data['active_jobs'], [])
                self.assertEqual(data['upcoming_jobs'], [])
                self.assertEqual([item['id'] for item in data['review_jobs']], [job.id])
                self.assertEqual(data['profile']['current_work_status'], 'Available')
                self.assertEqual(data['summary']['active_jobs_count'], 0)
                job.refresh_from_db()
                self.assertEqual(job.status, 'ACCEPTED')

    def test_reviewed_unstarted_job_does_not_hide_other_physical_work(self):
        now = timezone.now()
        reviewed = self.job('ACCEPTED', now - timedelta(minutes=10))
        reviewed.booking.status = 'In Progress'
        reviewed.booking.save(update_fields=['status'])
        physical = self.job('TRAVELLING_TO_FARM', now - timedelta(minutes=10))
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual([item['id'] for item in data['review_jobs']], [reviewed.id])
        self.assertEqual([item['id'] for item in data['active_jobs']], [physical.id])
        self.assertEqual(data['profile']['current_work_status'], 'On Job')
        self.assertEqual(data['summary']['active_jobs_count'], 1)

    def test_cannot_start_another_job_until_physical_return(self):
        now = timezone.now()
        current = self.job('RETURNING_TO_PICKUP', now - timedelta(hours=3))
        current.booking.status = 'Completed'
        current.booking.save(update_fields=['status'])
        future = self.job('ACCEPTED', now + timedelta(days=3))
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual(data['profile']['current_work_status'], 'On Job')
        self.assertEqual([j['id'] for j in data['active_jobs']], [current.id])
        action = data['upcoming_jobs'][0]['actions']['operator_next']
        self.assertEqual(action['status'], 'TRAVELLING_TO_PICKUP')
        self.assertFalse(action['allowed'])
        self.assertIn('return the machinery', action['reason'])
        blocked = self.client.patch(f'/api/operator/jobs/{future.id}/status/', {'status': 'TRAVELLING_TO_PICKUP'}, format='json')
        self.assertEqual(blocked.status_code, 409, blocked.data)
        future.refresh_from_db()
        self.assertEqual(future.status, 'ACCEPTED')

    def test_return_does_not_make_operator_available_if_other_work_remains(self):
        now = timezone.now()
        returning = self.job('ARRIVED_AT_RETURN', now - timedelta(hours=1))
        returning.booking.status = 'Completed'
        returning.booking.save(update_fields=['status'])
        other = self.job('TRAVELLING_TO_PICKUP', now + timedelta(days=2))
        self.client.force_authenticate(self.owner)
        response = self.client.post(f'/api/bookings/{returning.booking_id}/confirm-return/')
        self.assertEqual(response.status_code, 200, response.data)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.current_work_status, 'On Job')
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertEqual([job['id'] for job in data['active_jobs']], [other.id])
        self.assertEqual(data['summary']['total_jobs_completed'], 1)
        self.assertEqual(data['profile']['total_jobs_completed'], 1)
        self.assertEqual(data['profile']['current_work_status'], 'On Job')

    def test_offer_for_booking_already_in_progress_requires_review(self):
        job = self.job('REQUESTED', timezone.now() + timedelta(days=1))
        job.booking.status = 'In Progress'
        job.booking.save(update_fields=['status'])
        self.client.force_authenticate(self.operator)
        data = self.client.get('/api/operator/dashboard/').data
        self.assertNotIn(job.id, [item['id'] for item in data['new_requests']])
        review = next(item for item in data['review_jobs'] if item['id'] == job.id)
        self.assertTrue(review['needs_reconciliation'])
        self.assertEqual(self.client.post(f'/api/operator/jobs/{job.id}/accept/').status_code, 409)
        job.refresh_from_db()
        self.assertEqual(job.status, 'REQUESTED')
