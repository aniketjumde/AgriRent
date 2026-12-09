from decimal import Decimal
from types import SimpleNamespace

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from api.models import (
    Booking,
    Equipment,
    JobStatusHistory,
    OperatorJobAssignment,
    OperatorProfile,
    PaymentTransaction,
    User,
)
from api.serializers import (
    BookingSerializer,
    JobStatusHistorySerializer,
    OperatorJobAssignmentSerializer,
    PaymentTransactionSerializer,
)


class SensitiveBookingSerializerTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(
            username='privacy_farmer', email='privacy-farmer@example.test', password='test-pass', role='Farmer'
        )
        self.other_farmer = User.objects.create_user(
            username='other_privacy_farmer', email='other-farmer@example.test', password='test-pass', role='Farmer'
        )
        self.owner = User.objects.create_user(
            username='privacy_owner', email='privacy-owner@example.test', password='test-pass', role='Owner'
        )
        self.other_owner = User.objects.create_user(
            username='other_privacy_owner', email='other-owner@example.test', password='test-pass', role='Owner'
        )
        self.operator_user = User.objects.create_user(
            username='privacy_operator', email='privacy-operator@example.test', password='test-pass', role='Operator'
        )
        self.other_operator = User.objects.create_user(
            username='other_privacy_operator', email='other-operator@example.test', password='test-pass', role='Operator'
        )
        self.admin = User.objects.create_user(
            username='privacy_admin', email='privacy-admin@example.test', password='test-pass', role='Admin'
        )
        self.equipment = Equipment.objects.create(
            title='Privacy Test Tractor',
            category='Tractor',
            description='Test-only equipment',
            rental_price_per_hour=Decimal('500.00'),
            owner=self.owner,
            approval_status='Approved',
            is_verified=True,
            location_latitude=Decimal('18.520400'),
            location_longitude=Decimal('73.856700'),
            address='Pune',
        )
        self.operator = OperatorProfile.objects.create(
            user=self.operator_user,
            full_name='Test Operator',
            phone='+919876543210',
            verification_status='Verified',
            supported_machinery=['Tractor'],
        )
        start = timezone.now() + timezone.timedelta(days=2)
        self.booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=start,
            end_date=start + timezone.timedelta(hours=4),
            farm_latitude=Decimal('18.530000'),
            farm_longitude=Decimal('73.860000'),
            farm_address='Private Test Farm, Pune',
            total_cost=Decimal('2500.00'),
            status='Approved',
            requires_operator=True,
            razorpay_order_id='order_privacy_123',
            razorpay_payment_id='pay_privacy_123',
        )
        self.assignment = OperatorJobAssignment.objects.create(
            booking=self.booking,
            operator=self.operator,
            status='REQUESTED',
            current_operator_lat=Decimal('18.521000'),
            current_operator_lng=Decimal('73.857000'),
            destination_latitude=Decimal('18.530000'),
            destination_longitude=Decimal('73.860000'),
            destination_address='Private Test Farm, Pune',
        )
        self.history = JobStatusHistory.objects.create(
            assignment=self.assignment,
            from_status='REQUESTED',
            to_status='ACCEPTED',
            operator_lat=Decimal('18.521000'),
            operator_lng=Decimal('73.857000'),
        )
        self.payment = PaymentTransaction.objects.create(
            booking=self.booking,
            farmer=self.farmer,
            razorpay_order_id='order_privacy_123',
            razorpay_payment_id='pay_privacy_123',
            amount=Decimal('2500.00'),
            status='Captured',
            refund_id='rfnd_privacy_123',
            refund_reason='Private refund audit reason',
            error_code='PRIVATE_PROVIDER_ERROR',
            error_description='Provider detail that should not be public',
        )
        self.client = APIClient()

    @staticmethod
    def context(user=None):
        return {'request': SimpleNamespace(user=user)} if user else {}

    def test_missing_or_unrelated_request_context_fails_closed(self):
        booking_data = BookingSerializer(self.booking).data
        self.assertIsNone(booking_data['farm_latitude'])
        self.assertIsNone(booking_data['farm_longitude'])
        self.assertEqual(booking_data['farm_address'], '')
        self.assertIsNone(booking_data['razorpay_order_id'])
        self.assertIsNone(booking_data['razorpay_payment_id'])
        self.assertIsNone(booking_data['latest_assignment'])

        transaction_data = PaymentTransactionSerializer(self.payment).data
        for field in ('razorpay_order_id', 'razorpay_payment_id', 'refund_id', 'refund_reason', 'error_code', 'error_description'):
            self.assertIsNone(transaction_data[field], field)

        unrelated_booking = BookingSerializer(self.booking, context=self.context(self.other_farmer)).data
        self.assertIsNone(unrelated_booking['farm_latitude'])
        self.assertEqual(unrelated_booking['farm_address'], '')
        self.assertIsNone(unrelated_booking['razorpay_payment_id'])
        unrelated_transaction = PaymentTransactionSerializer(
            self.payment, context=self.context(self.other_farmer)
        ).data
        self.assertIsNone(unrelated_transaction['razorpay_payment_id'])
        self.assertIsNone(unrelated_transaction['refund_id'])

    def test_booking_location_and_provider_ids_are_role_and_owner_scoped(self):
        farmer_booking = BookingSerializer(self.booking, context=self.context(self.farmer)).data
        self.assertEqual(float(farmer_booking['farm_latitude']), 18.53)
        self.assertEqual(farmer_booking['farm_address'], 'Private Test Farm, Pune')
        self.assertEqual(farmer_booking['razorpay_order_id'], 'order_privacy_123')
        self.assertEqual(farmer_booking['razorpay_payment_id'], 'pay_privacy_123')

        farmer_transaction = PaymentTransactionSerializer(
            self.payment, context=self.context(self.farmer)
        ).data
        self.assertEqual(farmer_transaction['razorpay_payment_id'], 'pay_privacy_123')
        self.assertEqual(farmer_transaction['refund_id'], 'rfnd_privacy_123')

        owner_booking = BookingSerializer(self.booking, context=self.context(self.owner)).data
        self.assertEqual(float(owner_booking['farm_longitude']), 73.86)
        self.assertIsNone(owner_booking['razorpay_order_id'])
        owner_transaction = PaymentTransactionSerializer(
            self.payment, context=self.context(self.owner)
        ).data
        self.assertIsNone(owner_transaction['razorpay_payment_id'])

        admin_booking = BookingSerializer(self.booking, context=self.context(self.admin)).data
        self.assertEqual(admin_booking['razorpay_payment_id'], 'pay_privacy_123')
        admin_transaction = PaymentTransactionSerializer(
            self.payment, context=self.context(self.admin)
        ).data
        self.assertEqual(admin_transaction['error_code'], 'PRIVATE_PROVIDER_ERROR')

    def test_operator_tracking_is_hidden_until_the_assigned_operator_accepts(self):
        operator_pending = BookingSerializer(
            self.booking, context=self.context(self.operator_user)
        ).data
        self.assertIsNone(operator_pending['farm_latitude'])
        self.assertEqual(operator_pending['latest_assignment']['operator_phone'], '')
        self.assertIsNone(operator_pending['latest_assignment']['current_operator_lat'])

        pending_assignment = OperatorJobAssignmentSerializer(
            self.assignment, context=self.context(self.operator_user)
        ).data
        self.assertEqual(pending_assignment['operator_phone'], '')
        self.assertIsNone(pending_assignment['destination_latitude'])
        self.assertIsNone(pending_assignment['current_operator_lat'])

        self.assignment.status = 'ACCEPTED'
        self.assignment.save(update_fields=['status'])
        self.booking.operator_assigned = self.operator_user
        self.booking.save(update_fields=['operator_assigned'])

        accepted_booking = BookingSerializer(
            self.booking, context=self.context(self.operator_user)
        ).data
        self.assertEqual(float(accepted_booking['farm_latitude']), 18.53)
        self.assertEqual(accepted_booking['latest_assignment']['operator_phone'], '+919876543210')
        accepted_assignment = OperatorJobAssignmentSerializer(
            self.assignment, context=self.context(self.operator_user)
        ).data
        self.assertEqual(float(accepted_assignment['destination_latitude']), 18.53)
        self.assertEqual(float(accepted_assignment['current_operator_lng']), 73.857)

        unrelated_assignment = OperatorJobAssignmentSerializer(
            self.assignment, context=self.context(self.other_operator)
        ).data
        self.assertEqual(unrelated_assignment['operator_phone'], '')
        self.assertIsNone(unrelated_assignment['destination_latitude'])

        # A history row cannot leak live GPS without an authenticated participant context.
        self.assertIsNone(JobStatusHistorySerializer(self.history).data['operator_lat'])
        history_data = JobStatusHistorySerializer(
            self.history, context=self.context(self.operator_user)
        ).data
        self.assertEqual(float(history_data['operator_lat']), 18.521)

    def test_damage_endpoint_is_participant_scoped_and_does_not_fabricate_analysis(self):
        self.client.force_authenticate(user=self.other_farmer)
        denied = self.client.post(
            f'/api/bookings/{self.booking.id}/damage/',
            {'before_rental_image': 'before.jpg', 'after_rental_image': 'after-damage.jpg'},
            format='json',
        )
        self.assertEqual(denied.status_code, 403)

        self.client.force_authenticate(user=self.farmer)
        response = self.client.post(
            f'/api/bookings/{self.booking.id}/damage/',
            {'before_rental_image': 'before.jpg', 'after_rental_image': 'after-damage.jpg'},
            format='json',
        )
        self.assertEqual(response.status_code, 501)
        self.booking.refresh_from_db()
        self.assertIsNone(self.booking.before_rental_image)
        self.assertIsNone(self.booking.after_rental_image)
        self.assertEqual(self.booking.damage_severity, 'N/A')
        self.assertIsNone(self.booking.damage_dispute_report)

    def test_operator_must_report_real_coordinates_and_nearby_search_has_no_default(self):
        self.client.force_authenticate(user=self.operator_user)
        denied_online = self.client.patch(
            '/api/operator/availability/', {'is_online': True, 'is_available': True}, format='json'
        )
        self.assertEqual(denied_online.status_code, 400)
        self.operator.refresh_from_db()
        self.assertFalse(self.operator.is_online)

        online = self.client.patch(
            '/api/operator/availability/',
            {
                'is_online': True,
                'is_available': True,
                'current_latitude': 18.521,
                'current_longitude': 73.857,
            },
            format='json',
        )
        self.assertEqual(online.status_code, 200, online.data)
        self.operator.refresh_from_db()
        self.assertTrue(self.operator.is_online)
        self.assertEqual(float(self.operator.current_latitude), 18.521)

        self.client.force_authenticate(user=self.farmer)
        missing_location = self.client.get('/api/operator/nearby/')
        self.assertEqual(missing_location.status_code, 400)

    def test_tracking_handles_unreported_location_and_missing_waypoints(self):
        self.assignment.status = 'ACCEPTED'
        self.assignment.current_operator_lat = None
        self.assignment.current_operator_lng = None
        self.assignment.pickup_latitude = None
        self.assignment.pickup_longitude = None
        self.assignment.save()
        self.client.force_authenticate(user=self.farmer)
        response = self.client.get(f'/api/operator/jobs/{self.assignment.id}/tracking/')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data['operator']['current_latitude'])
        self.assertIsNone(response.data['pickup']['latitude'])
        self.client.force_authenticate(user=self.operator_user)
        response = self.client.post(f'/api/operator/jobs/{self.assignment.id}/location/',
                                    {'latitude': 18.52, 'longitude': 73.85}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data['estimated_arrival_minutes'])
