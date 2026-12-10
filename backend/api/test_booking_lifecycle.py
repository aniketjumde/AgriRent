from datetime import datetime, timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from django.contrib.auth import get_user_model
from api.models import Equipment, Booking, Notification

User = get_user_model()

class BookingLifecycleTestCase(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.create_user(
            username='pune_farmer',
            email='farmer@example.com',
            password='Password123!',
            role='Farmer'
        )
        self.owner = User.objects.create_user(
            username='pune_owner',
            email='owner@example.com',
            password='Password123!',
            role='Owner'
        )
        self.other_farmer = User.objects.create_user(
            username='other_farmer',
            email='other@example.com',
            password='Password123!',
            role='Farmer'
        )
        self.equipment = Equipment.objects.create(
            title='Mahindra 575 DI Tractor',
            category='Tractor',
            description='Standard farm tractor',
            owner=self.owner,
            address='Pune, Maharashtra', location_latitude=18.5204, location_longitude=73.8567,
            rental_price_per_hour=450.0,
            is_available=True,
            is_verified=True,
            approval_status='Approved'
        )

    def test_booking_cancellation_by_farmer(self):
        start = datetime.now() + timedelta(days=2)
        end = start + timedelta(hours=8)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=end,
            total_cost=3600.0,
            status='Pending',
            escrow_status='Held'
        )

        # Authenticate as farmer
        self.client.force_authenticate(user=self.farmer)
        response = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Cancelled'}, format='json')
        self.assertEqual(response.status_code, 200)
        
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Cancelled')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertTrue(booking.equipment.is_available)

    def test_booking_cancellation_unauthorized_user(self):
        start = datetime.now() + timedelta(days=2)
        end = start + timedelta(hours=8)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=end,
            total_cost=3600.0,
            status='Pending',
            escrow_status='Held'
        )

        # Authenticate as another farmer
        self.client.force_authenticate(user=self.other_farmer)
        response = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Cancelled'}, format='json')
        self.assertEqual(response.status_code, 403)

    def test_owner_approval_and_rejection(self):
        start = timezone.now() + timedelta(days=3)
        end = start + timedelta(hours=8)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=end,
            total_cost=3600.0,
            status='Pending',
            escrow_status='Held'
        )

        # Owner approves
        self.client.force_authenticate(user=self.owner)
        res = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(res.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        # A reservation is date-scoped; the listing remains generally available.
        self.assertTrue(booking.equipment.is_available)
        overlapping = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        }, format='json')
        self.assertEqual(overlapping.status_code, 200, overlapping.data)
        self.assertFalse(overlapping.data['available'])
        self.assertEqual(overlapping.data['conflict_count'], 1)
        non_overlapping = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id,
            'start_date': (end + timedelta(hours=1)).isoformat(),
            'end_date': (end + timedelta(hours=5)).isoformat(),
        }, format='json')
        self.assertTrue(non_overlapping.data['available'])

        # Farmer cannot reject, only owner/admin
        self.client.force_authenticate(user=self.farmer)
        res_fail = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Rejected'}, format='json')
        self.assertEqual(res_fail.status_code, 403)

        # Farmer can cancel an approved booking before it starts
        res_cancel = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Cancelled'}, format='json')
        self.assertEqual(res_cancel.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Cancelled')
        self.assertTrue(booking.equipment.is_available)
        self.assertEqual(booking.escrow_status, 'N/A')
        released_slot = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
        }, format='json')
        self.assertTrue(released_slot.data['available'])

    def test_step5_equipment_availability_endpoint(self):
        start = datetime.now() + timedelta(days=5)
        end = start + timedelta(hours=8)
        self.client.force_authenticate(user=self.farmer)

        # Check availability before any booking
        res = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat()
        }, format='json')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data['available'])
        self.assertFalse(res.data['has_conflict'])

        # Create conflicting booking
        Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=end,
            total_cost=3600.0,
            status='Approved',
            escrow_status='Held'
        )

        # Check availability during conflict
        res_conflict = self.client.post('/api/equipment/availability/', {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat()
        }, format='json')
        self.assertEqual(res_conflict.status_code, 200)
        self.assertFalse(res_conflict.data['available'])
        self.assertTrue(res_conflict.data['has_conflict'])

    def test_booking_approval_rejection_audit_trail(self):
        start = datetime.now() + timedelta(days=6)
        end = start + timedelta(hours=8)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=end,
            total_cost=3600.0,
            status='Pending',
            escrow_status='Held'
        )

        self.client.force_authenticate(user=self.owner)
        res = self.client.patch(f'/api/bookings/{booking.id}/status/', {
            'status': 'Approved',
            'reason': 'Owner verified machinery inspection passed.'
        }, format='json')
        self.assertEqual(res.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        self.assertIn('Owner verified machinery inspection passed.', booking.notes)
        self.assertIn('[Status Transition] Pending -> Approved', booking.notes)

    def test_equipment_only_booking_completion_requires_capture(self):
        from api.models import PaymentTransaction
        start = timezone.now() + timedelta(days=10)
        end = start + timedelta(hours=4)
        self.client.force_authenticate(user=self.farmer)
        quote = self.client.post('/api/pricing/quote/', {
            'equipment_id': self.equipment.id, 'start_date': start.isoformat(),
            'end_date': end.isoformat(), 'rental_type': 'hourly', 'duration': 4,
            'farmer_lat': 18.52, 'farmer_lng': 73.85, 'requires_operator': False,
            'delivery_option': 'Pickup', 'insurance_opt_in': False,
        }, format='json')
        self.assertEqual(quote.status_code, 200, quote.data)
        created = self.client.post('/api/bookings/', {
            'equipment': self.equipment.id, 'quote_id': quote.data['quote_id'],
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        booking = Booking.objects.get(pk=created.data['id'])
        self.assertFalse(booking.requires_operator)
        self.client.force_authenticate(user=self.owner)
        url = f'/api/bookings/{booking.id}/status/'
        denied = self.client.patch(url, {'status': 'Approved'}, format='json')
        self.assertEqual(denied.status_code, 400, denied.data)
        # This fixture models a verified capture; no external payment occurs.
        from api.payment_views import _record_capture
        payment = PaymentTransaction.objects.create(booking=booking, farmer=self.farmer,
            razorpay_order_id='order_no_operator_fixture', amount=booking.total_cost, status='Pending')
        _record_capture(payment, booking, 'pay_no_operator_fixture')
        result = self.client.patch(url, {'status': 'Approved'}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        for state in ('In Transit', 'Arrived'):
            result = self.client.patch(url, {'status': state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        too_early = self.client.patch(url, {'status': 'In Progress'}, format='json')
        self.assertEqual(too_early.status_code, 400, too_early.data)
        booking.start_date = timezone.now() - timezone.timedelta(minutes=1)
        booking.end_date = timezone.now() + timezone.timedelta(hours=1)
        booking.save(update_fields=['start_date', 'end_date'])
        for state in ('In Progress', 'Completed'):
            result = self.client.patch(url, {'status': state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        premature = self.client.patch(url, {'status': 'Closed'}, format='json')
        self.assertEqual(premature.status_code, 400)
        returned = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(returned.status_code, 200, returned.data)
        self.client.force_authenticate(user=self.farmer)
        verified = self.client.post(f'/api/bookings/{booking.id}/verify-service/')
        self.assertEqual(verified.status_code, 200, verified.data)
        self.assertEqual(verified.data['status'], 'Closed')
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Closed')
        self.assertFalse(booking.operator_assignments.exists())
