from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, Notification, PaymentTransaction, User


class ReturnAndLegacyPaymentsTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='return_farmer', email='return_f@example.test', role='Farmer')
        self.owner = User.objects.create_user(username='return_owner', email='return_o@example.test', role='Owner')
        self.other = User.objects.create_user(username='return_other', email='return_other@example.test', role='Owner')
        self.equipment = Equipment.objects.create(owner=self.owner, title='Tractor', category='Tractor',
            rental_price_per_hour=500, approval_status='Approved', is_available=True, location_latitude=18.52, location_longitude=73.85, address='Pune')
        now = timezone.now()
        self.booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment, start_date=now,
            end_date=now + timedelta(hours=2), total_cost=1000, status='Completed', payment_status='Pending')
        self.client = APIClient()

    def test_return_does_not_require_payment_and_is_idempotent(self):
        url = f'/api/bookings/{self.booking.id}/confirm-return/'
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.post(url).status_code, 403)
        self.client.force_authenticate(self.farmer)
        self.assertEqual(self.client.post(url).status_code, 403)
        self.client.force_authenticate(self.owner)
        first = self.client.post(url)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data['payment_status'], 'Pending')
        self.assertIsNotNone(first.data['equipment_returned_at'])
        count = Notification.objects.count()
        second = self.client.post(url)
        self.assertEqual(second.data['equipment_returned_at'], first.data['equipment_returned_at'])
        self.assertEqual(Notification.objects.count(), count)
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.status, 'Completed')

    def test_cannot_confirm_return_before_work_completed(self):
        self.booking.status = 'In Progress'
        self.booking.save(update_fields=['status'])
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/bookings/{self.booking.id}/confirm-return/').status_code, 409)
        self.booking.refresh_from_db()
        self.assertIsNone(self.booking.equipment_returned_at)

    def test_legacy_transaction_defaults_to_full_and_serializes_purpose(self):
        payment = PaymentTransaction.objects.create(booking=self.booking, farmer=self.farmer,
            amount=1000, razorpay_order_id='order_legacy', status='Captured')
        self.assertEqual(payment.purpose, 'FULL')
        self.client.force_authenticate(self.farmer)
        response = self.client.get('/api/payments/history/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data[0]['purpose'], 'FULL')

    def test_installment_cannot_satisfy_legacy_full_payment_guard(self):
        from api.booking_eligibility import verified_capture
        from api.payment_views import _record_capture
        payment = PaymentTransaction.objects.create(booking=self.booking, farmer=self.farmer,
            amount=200, razorpay_order_id='order_not_enabled', status='Captured', purpose='ADVANCE')
        self.assertFalse(verified_capture(self.booking))
        with self.assertRaises(ValueError):
            _record_capture(payment, self.booking, 'pay_not_enabled')
        self.booking.requires_return_confirmation = True
        self.booking.save(update_fields=['requires_return_confirmation'])
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f'/api/bookings/{self.booking.id}/confirm-return/').status_code, 200)
        response = self.client.patch(f'/api/bookings/{self.booking.id}/status/', {'status': 'Closed'}, format='json')
        self.assertEqual(response.status_code, 400)
        self.booking.refresh_from_db()
        self.assertEqual(self.booking.status, 'Completed')
