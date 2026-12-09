from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, User
from api.reservation_rules import conflicting_reservations
from ai.equipment_matcher import check_equipment_schedule_availability


class ReturnReservationTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='res_farmer', email='resf@example.test', role='Farmer')
        self.owner = User.objects.create_user(username='res_owner', email='reso@example.test', role='Owner')
        self.equipment = Equipment.objects.create(owner=self.owner, title='Machine', category='Tractor',
            rental_price_per_hour=100, approval_status='Approved', is_available=True,
            location_latitude=18.5, location_longitude=73.8)
        now = timezone.now()
        self.booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment,
            start_date=now - timedelta(hours=4), end_date=now - timedelta(hours=1), status='Completed',
            total_cost=400, requires_return_confirmation=True)
        self.start = now + timedelta(days=2)
        self.end = self.start + timedelta(hours=2)
        self.client = APIClient()
        self.client.force_authenticate(self.farmer)

    def test_unreturned_equipment_blocks_future_quotes_and_ai_matching(self):
        self.assertTrue(conflicting_reservations(self.equipment, self.start, self.end).exists())
        self.assertFalse(check_equipment_schedule_availability(self.equipment, self.start, self.end)[0])
        response = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id, 'start_date': self.start.isoformat(), 'end_date': self.end.isoformat()
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data['available'])
        self.client.force_authenticate(self.owner)
        response = self.client.post(f'/api/bookings/{self.booking.id}/confirm-return/')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(conflicting_reservations(self.equipment, self.start, self.end).exists())
        self.assertTrue(check_equipment_schedule_availability(self.equipment, self.start, self.end)[0])

    def test_legacy_completed_record_is_not_assumed_unreturned(self):
        self.booking.requires_return_confirmation = False
        self.booking.save(update_fields=['requires_return_confirmation'])
        self.assertFalse(conflicting_reservations(self.equipment, self.start, self.end).exists())

    def test_machine_in_transit_blocks_other_slots_and_cancellation(self):
        self.booking.status = 'In Transit'
        self.booking.save(update_fields=['status'])
        self.assertTrue(conflicting_reservations(self.equipment, self.start, self.end).exists())
        response = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'Cancelled'}, format='json')
        self.assertEqual(response.status_code, 400)
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.status, 'In Transit')

    def test_existing_future_booking_cannot_dispatch_until_prior_return(self):
        future = Booking.objects.create(farmer=self.farmer, equipment=self.equipment,
            start_date=self.start, end_date=self.end, status='Approved', total_cost=200)
        self.client.force_authenticate(self.owner)
        response = self.client.patch(f'/api/bookings/{future.id}/status/', {'status': 'In Transit'}, format='json')
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(self.client.post(f'/api/bookings/{self.booking.id}/confirm-return/').status_code, 200)
        response = self.client.patch(f'/api/bookings/{future.id}/status/', {'status': 'In Transit'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)

    def test_equipment_only_work_duration_uses_server_milestones(self):
        from unittest.mock import patch
        from api.models import PaymentTransaction
        now = timezone.now()
        self.booking.status = 'Arrived'
        self.booking.start_date = now - timedelta(hours=1)
        self.booking.end_date = now + timedelta(hours=2)
        self.booking.save(update_fields=['status', 'start_date', 'end_date'])
        PaymentTransaction.objects.create(booking=self.booking, farmer=self.farmer,
            amount=400, razorpay_order_id='order_duration_fixture',
            razorpay_payment_id='pay_duration_fixture', status='Captured')
        self.client.force_authenticate(self.owner)
        with patch('api.workflow_service.timezone.now', return_value=now):
            started = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'In Progress'}, format='json')
        self.assertEqual(started.status_code, 200, started.data)
        self.assertIsNone(started.data['work_duration_seconds'])
        with patch('api.workflow_service.timezone.now', return_value=now + timedelta(minutes=47, seconds=11)):
            completed = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'Completed'}, format='json')
        self.assertEqual(completed.status_code, 200, completed.data)
        self.assertEqual(completed.data['work_duration_seconds'], 2831)
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.work_started_at, now)
        self.assertEqual(self.booking.work_completed_at, now + timedelta(minutes=47, seconds=11))

    def test_owner_can_confirm_early_return_then_farmer_can_cancel(self):
        self.booking.status = 'In Transit'
        self.booking.save(update_fields=['status'])
        url = f'/api/bookings/{self.booking.id}/status/'
        self.assertEqual(self.client.patch(url, {'status': 'Cancelled'}, format='json').status_code, 400)
        self.client.force_authenticate(self.owner)
        returned = self.client.post(f'/api/bookings/{self.booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        onward = self.client.patch(url, {'status': 'Arrived'}, format='json')
        self.assertEqual(onward.status_code, 400)
        self.client.force_authenticate(self.farmer)
        cancelled = self.client.patch(url, {'status': 'Cancelled'}, format='json')
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        self.assertFalse(conflicting_reservations(self.equipment, self.start, self.end).exists())
