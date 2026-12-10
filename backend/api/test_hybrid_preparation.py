from django.utils import timezone as gps_test_timezone
from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, OperatorJobAssignment, OperatorProfile, User
from api.operator_views import dispatch_booking_to_matching_operators
from ai.job_matcher import rank_matching_operators_for_booking


class MatchingPreparationTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='hybrid_farmer', email='f@example.test', role='Farmer')
        self.owner = User.objects.create_user(username='hybrid_owner', email='o@example.test', role='Owner')
        self.equipment = Equipment.objects.create(owner=self.owner, title='tractor', category='Tractor',
            rental_price_per_hour=100, location_latitude=18.5, location_longitude=73.8,
            approval_status='Approved', is_available=True)
        self.near = self.profile('near', 18.501)
        self.far = self.profile('far', 18.55)
        now = timezone.now()
        self.booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment,
            start_date=now+timedelta(days=2), end_date=now+timedelta(days=2, hours=4),
            total_cost=400, status='Approved', requires_operator=True, farm_latitude=18.51,
            farm_longitude=73.8, selected_operator_profile=self.far)

    def profile(self, name, latitude):
        user = User.objects.create_user(username='hybrid_'+name, email=name+'@example.test', role='Operator')
        return OperatorProfile.objects.create(user=user, verification_status='Verified', is_online=True, location_updated_at=gps_test_timezone.now(),
            is_available=True, current_latitude=latitude, current_longitude=73.8,
            supported_machinery=['Tractor'], service_radius_km=50)

    def test_auto_dispatch_uses_nearest_even_with_farmer_preference(self):
        offer = dispatch_booking_to_matching_operators(self.booking)
        self.assertEqual(offer.operator_id, self.near.id)
        self.assertEqual(offer.status, 'REQUESTED')
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.status, 'Awaiting Dispatch')
        self.assertIsNone(self.booking.operator_assigned_id)

    def test_overlapping_operator_is_ineligible(self):
        other = Booking.objects.create(farmer=self.farmer, equipment=self.equipment,
            start_date=self.booking.start_date, end_date=self.booking.end_date,
            total_cost=400, status='Approved', requires_operator=True)
        OperatorJobAssignment.objects.create(booking=other, operator=self.near, status='ACCEPTED')
        self.assertEqual(dispatch_booking_to_matching_operators(self.booking).operator_id, self.far.id)

    def test_missing_pickup_coordinates_produces_no_candidates(self):
        self.equipment.location_latitude = None
        self.booking.equipment = self.equipment
        self.assertEqual(rank_matching_operators_for_booking(self.booking), [])

    def test_duration_is_derived_only_from_recorded_times(self):
        start = timezone.now() - timedelta(minutes=31, seconds=7)
        end = start + timedelta(minutes=30, seconds=15)
        assignment = OperatorJobAssignment.objects.create(booking=self.booking, operator=self.near,
            status='COMPLETED', work_started_at=start, completed_at=end)
        client = APIClient()
        client.force_authenticate(self.near.user)
        result = client.get('/api/operator/dashboard/')
        self.assertEqual(result.status_code, 200)
        job = next(job for job in result.data['completed_jobs'] if job['id'] == assignment.id)
        self.assertEqual(job['work_duration_seconds'], 1815)

    def test_rejection_redispatches_despite_legacy_preference(self):
        offer = dispatch_booking_to_matching_operators(self.booking)
        client = APIClient()
        client.force_authenticate(self.near.user)
        response = client.post(f'/api/operator/jobs/{offer.id}/reject/', {'reason': 'unavailable'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        replacement = self.booking.operator_assignments.get(status='REQUESTED')
        self.assertEqual(replacement.operator_id, self.far.id)

    def test_status_history_records_owner_and_system_and_denies_other_farmer(self):
        self.booking.status = 'Pending'
        self.booking.save(update_fields=['status'])
        client = APIClient()
        client.force_authenticate(self.farmer)
        denied = client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(denied.status_code, 403)
        self.assertFalse(self.booking.status_events.exists())
        client.force_authenticate(self.owner)
        approved = client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(approved.status_code, 200, approved.data)
        events = list(self.booking.status_events.all())
        self.assertEqual([(e.previous_status, e.new_status, e.actor_role) for e in events], [
            ('Pending', 'Approved', 'Owner'), ('Approved', 'Awaiting Dispatch', 'System')])
        self.assertEqual(events[0].actor_id, self.owner.id)
        self.assertIsNone(events[1].actor_id)
        self.assertEqual(approved.data['status_events'][0]['actor_name'], self.owner.username)
