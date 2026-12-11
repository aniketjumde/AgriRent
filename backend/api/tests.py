from django.utils import timezone as gps_test_timezone
import hashlib
import hmac
import json
from unittest.mock import Mock, patch
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework import status
from api.models import User, Equipment, Booking, PaymentTransaction, OperatorProfile, OperatorJobAssignment, JobStatusHistory

class OperatorModuleTests(TestCase):
    def setUp(self):
        self.client = APIClient()

        # Create Farmer
        self.farmer = User.objects.create_user(
            username='test_farmer', email='farmer@test.com', password='password123',
            role='Farmer', phone_number='+919876543211', is_verified=True
        )

        # Create Owner
        self.owner = User.objects.create_user(
            username='test_owner', email='owner@test.com', password='password123',
            role='Owner', phone_number='+919876543212', is_verified=True
        )

        # Create Operator
        self.operator_user = User.objects.create_user(
            username='test_operator', email='operator@test.com', password='password123',
            role='Operator', phone_number='+919876543213', is_verified=True, reliability_score=4.9
        )
        self.operator_profile = OperatorProfile.objects.create(
            user=self.operator_user,
            full_name='Ramesh Kumar',
            phone='+919876543213',
            experience_years=5,
            skills=['Tractor Operation', 'Harvester Operation'],
            supported_machinery=['Tractor', 'Harvester'],
            service_area='Coimbatore',
            service_radius_km=30.0,
            current_latitude=11.0168,
            current_longitude=76.9558,
            is_available=True,
            is_online=True, location_updated_at=gps_test_timezone.now(),
            current_work_status='Available',
            verification_status='Verified',
            hourly_compensation_rate=250.00
        )

        # Create Equipment
        self.equipment = Equipment.objects.create(
            title='Mahindra 575 DI Tractor',
            category='Tractor',
            description='Reliable 45 HP farm tractor',
            rental_price_per_hour=600.00,
            location_latitude=11.0180,
            location_longitude=76.9560,
            address='Coimbatore Central',
            owner=self.owner,
            is_available=True,
            is_verified=True,
            approval_status='Approved'
        )

    def _create_test_booking(self, *, start=None, end=None, requires_operator=False, delivery_option='Pickup', notes=''):
        """Create bookings through the production quote flow using test-only data."""
        self.client.force_authenticate(user=self.farmer)
        start = start or (timezone.now() + timezone.timedelta(days=1))
        end = end or (start + timezone.timedelta(hours=4))
        duration = round((end - start).total_seconds() / 3600, 2)
        quote_payload = {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'rental_type': 'hourly',
            'duration': duration,
            'acreage': 2.0,
            'farming_operation': 'Land Preparation',
            'requires_operator': requires_operator,
            'delivery_option': delivery_option,
            'insurance_opt_in': False,
            'micro_rental_shared': False,
            'farmer_lat': float(self.equipment.location_latitude),
            'farmer_lng': float(self.equipment.location_longitude),
            'farm_address': 'Test Farm, Coimbatore',
        }
        quote_response = self.client.post('/api/pricing/quote/', quote_payload, format='json')
        self.assertEqual(quote_response.status_code, status.HTTP_200_OK, quote_response.data)
        booking_payload = {
            **quote_payload,
            'equipment': self.equipment.id,
            'quote_id': quote_response.data['quote_id'],
            'notes': notes,
        }
        response = self.client.post('/api/bookings/', booking_payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return response

    def _create_payment_test_booking(self):
        response = self._create_test_booking(
            start=timezone.now() + timezone.timedelta(days=1),
            end=timezone.now() + timezone.timedelta(days=2),
        )
        booking_id = response.data['id']
        # Historical FULL-payment test fixture: preserve legacy pre-approval flow.
        Booking.objects.filter(pk=booking_id).update(payment_before_approval=False)
        self.client.force_authenticate(user=self.owner)
        approved = self.client.patch(
            f'/api/bookings/{booking_id}/status/', {'status': 'Approved'}, format='json'
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        self.client.force_authenticate(user=self.farmer)
        return Booking.objects.get(pk=booking_id)

    def _create_payment_order(self, booking, order_id=None):
        amount = int(booking.total_cost * 100)
        gateway = Mock()
        gateway.order.create.return_value = {
            'id': order_id or f'order_unit_{booking.id}',
            'amount': amount,
            'currency': 'INR',
        }
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            response = self.client.post('/api/payments/razorpay/order/', {
                'booking_id': booking.id,
            }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data, gateway

    @staticmethod
    def _checkout_signature(order_id, payment_id, secret='unit_test_secret'):
        return hmac.new(
            secret.encode(),
            f'{order_id}|{payment_id}'.encode(),
            hashlib.sha256,
        ).hexdigest()

    @staticmethod
    def _provider_payment(order_id, payment_id, amount, state, **extra):
        return {
            'id': payment_id,
            'order_id': order_id,
            'amount': amount,
            'currency': 'INR',
            'status': state,
            **extra,
        }

    def test_operator_registration_creates_profile(self):
        reg_response = self.client.post('/api/auth/register/', {
            'username': 'new_operator',
            'email': 'new_op@agrirent.com',
            'password': 'SecurePassword@2026',
            'role': 'Operator',
            'phone_number': '+919876540000'
        }, format='json')
        self.assertEqual(reg_response.status_code, status.HTTP_201_CREATED)
        new_user = User.objects.get(username='new_operator')
        self.assertEqual(new_user.role, 'Operator')
        self.assertTrue(OperatorProfile.objects.filter(user=new_user).exists())
        profile = new_user.operator_profile
        self.assertEqual(profile.verification_status, 'Pending')

    def test_operator_profile_update(self):
        self.client.force_authenticate(user=self.operator_user)
        response = self.client.put('/api/operator/profile/', {
            'full_name': 'Ramesh K. Master Operator',
            'experience_years': 7,
            'service_radius_km': 40.0
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.operator_profile.refresh_from_db()
        self.assertEqual(self.operator_profile.full_name, 'Ramesh K. Master Operator')
        self.assertEqual(self.operator_profile.experience_years, 7)

    def test_job_dispatch_matching_and_acceptance(self):
        # 1. Farmer creates booking with requires_operator=True
        self.client.force_authenticate(user=self.farmer)
        now = timezone.now()
        start = now + timezone.timedelta(days=1)
        end = now + timezone.timedelta(days=2)

        booking_res = self._create_test_booking(
            start=start,
            end=end,
            delivery_option='Pickup',
            requires_operator=True,
            notes='Need skilled operator for 2 acres plowing',
        )
        booking_id = booking_res.data['id']
        booking = Booking.objects.get(id=booking_id)
        self.assertTrue(booking.requires_operator)

        # Isolated test fixture for an already verified FULL provider capture.
        from api.payment_views import _record_capture
        fixture_payment = PaymentTransaction.objects.create(booking=booking, farmer=self.farmer,
            razorpay_order_id='order_operator_fixture', amount=booking.total_cost, status='Pending')
        _record_capture(fixture_payment, booking, 'pay_operator_fixture')
        booking.refresh_from_db()

        # 2. Owner approves booking -> triggers automatic operator dispatch
        self.client.force_authenticate(user=self.owner)
        approve_res = self.client.patch(f'/api/bookings/{booking_id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(approve_res.status_code, status.HTTP_200_OK)

        # Verify job assignment created for our matching verified operator
        assignment = OperatorJobAssignment.objects.filter(booking_id=booking_id).first()
        self.assertIsNotNone(assignment)
        self.assertEqual(assignment.status, 'REQUESTED')
        self.assertEqual(assignment.operator, self.operator_profile)

        # 3. Operator views dashboard
        self.client.force_authenticate(user=self.operator_user)
        dash_res = self.client.get('/api/operator/dashboard/')
        self.assertEqual(dash_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(dash_res.data['new_requests']), 1)

        # 4. Operator accepts job
        accept_res = self.client.post(f'/api/operator/jobs/{assignment.id}/accept/')
        self.assertEqual(accept_res.status_code, status.HTTP_200_OK)
        assignment.refresh_from_db()
        booking.refresh_from_db()
        self.assertEqual(assignment.status, 'ACCEPTED')
        self.assertEqual(booking.operator_assigned, self.operator_user)
        # A future accepted reservation is not a current physical job.
        self.assertEqual(assignment.operator.current_work_status, 'Available')

        # 5. Live GPS updates
        loc_res = self.client.post(f'/api/operator/jobs/{assignment.id}/location/', {
            'latitude': 11.0175,
            'longitude': 76.9559
        }, format='json')
        self.assertEqual(loc_res.status_code, status.HTTP_200_OK)

        # 6. Step 1 -> TRAVELLING_TO_PICKUP
        step1 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'TRAVELLING_TO_PICKUP'})
        self.assertEqual(step1.status_code, status.HTTP_200_OK)

        # Step 2 -> ARRIVED_AT_PICKUP & MACHINE_COLLECTED
        step2 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'ARRIVED_AT_PICKUP'})
        self.assertEqual(step2.status_code, status.HTTP_200_OK)
        blocked = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'MACHINE_COLLECTED'})
        self.assertEqual(blocked.status_code, status.HTTP_409_CONFLICT)
        self.client.force_authenticate(user=self.owner)
        handover = self.client.post(f'/api/operator/jobs/{assignment.id}/confirm-handover/')
        self.assertEqual(handover.status_code, status.HTTP_200_OK, handover.data)
        self.client.force_authenticate(user=self.operator_user)
        step3 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'MACHINE_COLLECTED'})
        self.assertEqual(step3.status_code, status.HTTP_200_OK)

        # Step 3 -> TRAVELLING_TO_FARM & ARRIVED_AT_FARM
        step4 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'TRAVELLING_TO_FARM'})
        self.assertEqual(step4.status_code, status.HTTP_200_OK)
        step5 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'ARRIVED_AT_FARM'})
        self.assertEqual(step5.status_code, status.HTTP_200_OK)

        # Fixture capture above represents prior provider verification.
        booking.payment_status = 'Captured'
        booking.razorpay_order_id = f'order_test_workflow_{booking.id}'
        booking.razorpay_payment_id = f'pay_test_workflow_{booking.id}'
        booking.paid_at = timezone.now()
        booking.save(update_fields=['payment_status', 'razorpay_order_id', 'razorpay_payment_id', 'paid_at'])

        booking.start_date = timezone.now() - timezone.timedelta(minutes=1)
        booking.end_date = timezone.now() + timezone.timedelta(hours=1)
        booking.save(update_fields=['start_date', 'end_date'])

        # Step 4 -> IN_PROGRESS & COMPLETED
        step6 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'IN_PROGRESS'})
        self.assertEqual(step6.status_code, status.HTTP_200_OK)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'In Progress')

        step7 = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'WORK_COMPLETED'})
        self.assertEqual(step7.status_code, status.HTTP_200_OK)
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Completed')
        assignment.refresh_from_db()
        self.assertEqual(booking.work_started_at, assignment.work_started_at)
        self.assertEqual(booking.work_completed_at, assignment.completed_at)
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertTrue(booking.equipment.is_available)

    def test_prevent_duplicate_acceptance_and_invalid_transition(self):
        # Create an assignment already in COMPLETED status
        assignment = OperatorJobAssignment.objects.create(
            booking=Booking.objects.create(
                equipment=self.equipment, farmer=self.farmer,
                start_date=timezone.now(), end_date=timezone.now() + timezone.timedelta(days=1),
                total_cost=600.0, status='Completed'
            ),
            operator=self.operator_profile,
            status='COMPLETED'
        )
        self.client.force_authenticate(user=self.operator_user)
        # Attempt illegal transition backwards to REQUESTED
        res = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': 'REQUESTED'})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_operator_online_toggle_and_nearby_discovery(self):
        self.client.force_authenticate(user=self.operator_user)
        # 1. Toggle Online with GPS Coordinates
        res = self.client.post('/api/operator/availability/', {
            'is_online': True,
            'current_latitude': 11.0200,
            'current_longitude': 76.9600
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['is_online'])

        # 2. Farmer / Owner queries nearby online operators
        self.client.force_authenticate(user=self.farmer)
        nearby_res = self.client.get('/api/operator/nearby/?latitude=11.0180&longitude=76.9560')
        self.assertEqual(nearby_res.status_code, status.HTTP_200_OK)
        self.assertTrue(len(nearby_res.data) >= 1)
        self.assertEqual(nearby_res.data[0]['name'], 'Ramesh Kumar')

    def test_owner_request_operator_workflow(self):
        # Farmer opts into operator assistance; approval automatically dispatches.
        start = timezone.now() + timezone.timedelta(days=1)
        b_res = self._create_test_booking(
            start=start,
            end=start + timezone.timedelta(hours=8),
            requires_operator=True,
        )
        b_id = b_res.data['id']

        self.client.force_authenticate(user=self.owner)
        from api.payment_views import _record_capture
        booking = Booking.objects.get(pk=b_id)
        fixture_payment = PaymentTransaction.objects.create(booking=booking, farmer=self.farmer,
            razorpay_order_id='order_request_fixture', amount=booking.total_cost, status='Pending')
        _record_capture(fixture_payment, booking, 'pay_request_fixture')
        approved = self.client.patch(f'/api/bookings/{b_id}/status/', {'status': 'Approved'}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        assignment = OperatorJobAssignment.objects.get(booking_id=b_id, status='REQUESTED')
        req_res = self.client.post(f'/api/operator/request/{b_id}/')
        self.assertEqual(req_res.status_code, status.HTTP_200_OK)
        self.assertEqual(req_res.data['assignment']['status'], 'REQUESTED')
        self.assertEqual(req_res.data['assignment']['id'], assignment.id)

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_order_request_reuses_existing_pending_order(self):
        booking = self._create_payment_test_booking()
        self.client.force_authenticate(user=self.farmer)
        gateway = Mock()
        gateway.order.create.return_value = {
            'id': 'order_pending_reuse_123',
            'amount': int(booking.total_cost * 100),
            'currency': 'INR',
        }

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            first = self.client.post('/api/payments/razorpay/order/', {'booking_id': booking.id}, format='json')
            second = self.client.post('/api/payments/razorpay/order/', {'booking_id': booking.id}, format='json')

        self.assertEqual(first.status_code, status.HTTP_200_OK, first.data)
        self.assertEqual(second.status_code, status.HTTP_200_OK, second.data)
        self.assertEqual(first.data['order_id'], second.data['order_id'])
        self.assertEqual(first.data['key_id'], 'rzp_test_unit_key')
        self.assertNotIn('unit_test_secret', str(second.data))
        gateway.order.create.assert_called_once()
        self.assertEqual(PaymentTransaction.objects.filter(booking=booking, status='Pending').count(), 1)

    @override_settings(
        RAZORPAY_KEY_ID="rzp_test_unit_key",
        RAZORPAY_KEY_SECRET="unit_test_secret",
    )
    def test_razorpay_order_creation_and_verification(self):
        # Create a booking and exercise the provider boundary with a Test-Mode-shaped
        # Razorpay response. No network request or real charge is made in this test.
        self.client.force_authenticate(user=self.farmer)
        booking = self._create_payment_test_booking()
        booking_id = booking.id
        expected_amount = int(float(booking.total_cost) * 100)

        gateway = type('FakeRazorpayClient', (), {})()
        gateway.order = type('FakeOrderResource', (), {
            'create': lambda _self, data: {
                'id': 'order_provider_unit_123',
                'amount': data['amount'],
                'currency': data['currency'],
            }
        })()
        gateway.payment = type('FakePaymentResource', (), {
            'fetch': lambda _self, payment_id: {
                'id': payment_id,
                'order_id': 'order_provider_unit_123',
                'amount': expected_amount,
                'currency': 'INR',
                'status': 'captured',
            }
        })()

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            order_res = self.client.post('/api/payments/razorpay/order/', {
                'booking_id': booking_id
            }, format='json')
            self.assertEqual(order_res.status_code, status.HTTP_200_OK)
            self.assertEqual(order_res.data['order_id'], 'order_provider_unit_123')
            self.assertEqual(order_res.data['amount'], expected_amount)
            self.assertEqual(order_res.data['currency'], 'INR')

            test_payment_id = 'pay_provider_unit_123'
            signature = hmac.new(
                b'unit_test_secret',
                f"{order_res.data['order_id']}|{test_payment_id}".encode(),
                hashlib.sha256,
            ).hexdigest()
            verify_res = self.client.post('/api/payments/razorpay/verify/', {
                'booking_id': booking_id,
                'razorpay_order_id': order_res.data['order_id'],
                'razorpay_payment_id': test_payment_id,
                'razorpay_signature': signature,
            }, format='json')

        self.assertEqual(verify_res.status_code, status.HTTP_200_OK)
        self.assertEqual(verify_res.data['status'], 'success')
        self.assertEqual(verify_res.data['booking']['payment_status'], 'Captured')
        self.assertEqual(verify_res.data['booking']['status'], 'Approved')
        booking = Booking.objects.get(id=booking_id)
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.escrow_status, 'N/A')

        history_res = self.client.get('/api/payments/history/')
        self.assertEqual(history_res.status_code, status.HTTP_200_OK)
        self.assertEqual(history_res.data[0]['razorpay_payment_id'], test_payment_id)
        self.assertEqual(history_res.data[0]['status'], 'Captured')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_rejects_missing_and_invalid_checkout_signatures(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        verify_url = '/api/payments/razorpay/verify/'
        payload = {
            'booking_id': booking.id,
            'razorpay_order_id': order['order_id'],
            'razorpay_payment_id': 'pay_sigcheck_123',
        }

        missing = self.client.post(verify_url, payload, format='json')
        invalid = self.client.post(verify_url, {**payload, 'razorpay_signature': '0' * 64}, format='json')

        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(invalid.status_code, status.HTTP_400_BAD_REQUEST)
        gateway.payment.fetch.assert_not_called()
        booking.refresh_from_db()
        self.assertEqual(booking.payment_status, 'Pending')
        self.assertEqual(booking.payment_transactions.get().status, 'Pending')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_failed_payment_is_not_recorded_as_paid(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        payment_id = 'pay_failed_123'
        gateway.payment.fetch.return_value = self._provider_payment(
            order['order_id'], payment_id, order['amount'], 'failed',
            error_code='BAD_REQUEST_ERROR', error_description='Test Mode failure',
        )
        payload = {
            'booking_id': booking.id,
            'razorpay_order_id': order['order_id'],
            'razorpay_payment_id': payment_id,
            'razorpay_signature': self._checkout_signature(order['order_id'], payment_id),
        }

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            response = self.client.post('/api/payments/razorpay/verify/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['status'], 'failed')
        booking.refresh_from_db()
        payment = booking.payment_transactions.get()
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.payment_status, 'Failed')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertIsNone(booking.paid_at)
        self.assertEqual(payment.status, 'Failed')
        self.assertEqual(payment.error_code, 'BAD_REQUEST_ERROR')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_cancelling_a_paid_booking_does_not_falsely_mark_a_refund(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        payment_id = 'pay_cancelled_booking123'
        gateway.payment.fetch.return_value = self._provider_payment(
            order['order_id'], payment_id, order['amount'], 'captured'
        )
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            verified = self.client.post('/api/payments/razorpay/verify/', {
                'booking_id': booking.id,
                'razorpay_order_id': order['order_id'],
                'razorpay_payment_id': payment_id,
                'razorpay_signature': self._checkout_signature(order['order_id'], payment_id),
            }, format='json')
        self.assertEqual(verified.status_code, status.HTTP_200_OK)

        gateway.payment.refund.return_value = {
            'id': 'rfnd_cancel_pending123',
            'amount': order['amount'],
            'status': 'pending',
        }
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            cancelled = self.client.patch(
                f'/api/bookings/{booking.id}/status/',
                {'status': 'Cancelled'},
                format='json',
            )
        self.assertEqual(cancelled.status_code, status.HTTP_200_OK, cancelled.data)
        self.assertEqual(cancelled.data['refund']['http_status'], status.HTTP_202_ACCEPTED)
        self.assertEqual(cancelled.data['refund']['status'], 'pending')
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Cancelled')
        self.assertEqual(booking.payment_status, 'Refund Pending')
        self.assertEqual(booking.escrow_status, 'N/A')
        payment = booking.payment_transactions.get()
        self.assertEqual(payment.status, 'Refund Pending')
        self.assertEqual(payment.refund_id, 'rfnd_cancel_pending123')
        gateway.payment.refund.assert_called_once()

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_pending_payment_remains_unpaid(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        payment_id = 'pay_pending_123'
        gateway.payment.fetch.return_value = self._provider_payment(
            order['order_id'], payment_id, order['amount'], 'created'
        )
        payload = {
            'booking_id': booking.id,
            'razorpay_order_id': order['order_id'],
            'razorpay_payment_id': payment_id,
            'razorpay_signature': self._checkout_signature(order['order_id'], payment_id),
        }

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            response = self.client.post('/api/payments/razorpay/verify/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['status'], 'pending')
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.payment_status, 'Pending')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertEqual(booking.payment_transactions.get().status, 'Pending')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_authorization_is_not_treated_as_capture(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        payment_id = 'pay_authorized_123'
        gateway.payment.fetch.return_value = self._provider_payment(
            order['order_id'], payment_id, order['amount'], 'authorized'
        )
        payload = {
            'booking_id': booking.id,
            'razorpay_order_id': order['order_id'],
            'razorpay_payment_id': payment_id,
            'razorpay_signature': self._checkout_signature(order['order_id'], payment_id),
        }

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            response = self.client.post('/api/payments/razorpay/verify/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['status'], 'authorized')
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.payment_status, 'Authorized')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertEqual(booking.payment_transactions.get().status, 'Authorized')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_checkout_cancellation_does_not_cancel_booking(self):
        booking = self._create_payment_test_booking()
        order, _gateway = self._create_payment_order(booking)

        response = self.client.post('/api/payments/razorpay/cancel/', {
            'razorpay_order_id': order['order_id'],
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['status'], 'cancelled')
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.payment_status, 'Pending')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertEqual(booking.payment_transactions.get().status, 'Cancelled')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_retry_uses_new_order_and_late_capture_wins_safely(self):
        booking = self._create_payment_test_booking()
        first_order, first_gateway = self._create_payment_order(booking)
        failed_id = 'pay_retry_failed123'
        first_gateway.payment.fetch.return_value = self._provider_payment(
            first_order['order_id'], failed_id, first_order['amount'], 'failed'
        )
        with patch('api.payment_views.get_razorpay_client', return_value=first_gateway):
            failed = self.client.post('/api/payments/razorpay/verify/', {
                'booking_id': booking.id,
                'razorpay_order_id': first_order['order_id'],
                'razorpay_payment_id': failed_id,
                'razorpay_signature': self._checkout_signature(first_order['order_id'], failed_id),
            }, format='json')
        self.assertEqual(failed.data['status'], 'failed')

        second_order, _second_gateway = self._create_payment_order(booking, order_id='order_retry_456')
        self.assertNotEqual(first_order['order_id'], second_order['order_id'])

        # A delayed failure for the old order cannot change the current attempt.
        self.client.post('/api/payments/razorpay/failure/', {
            'razorpay_order_id': first_order['order_id'],
            'razorpay_payment_id': failed_id,
            'error_code': 'BAD_REQUEST_ERROR',
            'error_description': 'Old attempt failed',
        }, format='json')
        booking.refresh_from_db()
        self.assertEqual(booking.razorpay_order_id, second_order['order_id'])
        self.assertEqual(booking.payment_status, 'Pending')

        # If the old provider order later captures, record the real charge and
        # cancel the still-pending new attempt instead of losing the payment.
        late_capture_id = 'pay_retry_late123'
        first_gateway.payment.fetch.return_value = self._provider_payment(
            first_order['order_id'], late_capture_id, first_order['amount'], 'captured'
        )
        with patch('api.payment_views.get_razorpay_client', return_value=first_gateway):
            late_capture = self.client.post('/api/payments/razorpay/verify/', {
                'booking_id': booking.id,
                'razorpay_order_id': first_order['order_id'],
                'razorpay_payment_id': late_capture_id,
                'razorpay_signature': self._checkout_signature(first_order['order_id'], late_capture_id),
            }, format='json')

        self.assertEqual(late_capture.status_code, status.HTTP_200_OK)
        booking.refresh_from_db()
        self.assertEqual(booking.razorpay_order_id, first_order['order_id'])
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertEqual(booking.razorpay_payment_id, late_capture_id)
        superseded = PaymentTransaction.objects.get(razorpay_order_id=second_order['order_id'])
        self.assertEqual(superseded.status, 'Cancelled')
        self.assertEqual(superseded.error_code, 'ANOTHER_ORDER_CAPTURED')

    @override_settings(RAZORPAY_KEY_ID="rzp_test_unit_key", RAZORPAY_KEY_SECRET="unit_test_secret")
    def test_razorpay_duplicate_capture_is_preserved_for_reconciliation(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        first_id = 'pay_duplicate_a123'
        second_id = 'pay_duplicate_b123'
        gateway.payment.fetch.side_effect = [
            self._provider_payment(order['order_id'], first_id, order['amount'], 'captured'),
            self._provider_payment(order['order_id'], second_id, order['amount'], 'captured'),
        ]

        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            first = self.client.post('/api/payments/razorpay/verify/', {
                'booking_id': booking.id,
                'razorpay_order_id': order['order_id'],
                'razorpay_payment_id': first_id,
                'razorpay_signature': self._checkout_signature(order['order_id'], first_id),
            }, format='json')
            second_payload = {
                'booking_id': booking.id,
                'razorpay_order_id': order['order_id'],
                'razorpay_payment_id': second_id,
                'razorpay_signature': self._checkout_signature(order['order_id'], second_id),
            }
            second = self.client.post('/api/payments/razorpay/verify/', second_payload, format='json')
            replay = self.client.post('/api/payments/razorpay/verify/', second_payload, format='json')

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_200_OK)
        self.assertEqual(second.data['status'], 'duplicate_capture')
        self.assertEqual(replay.data['status'], 'duplicate_capture')
        self.assertTrue(second.data['duplicate_capture'])
        booking.refresh_from_db()
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertEqual(booking.razorpay_payment_id, first_id)
        self.assertEqual(booking.payment_transactions.filter(status='Captured').count(), 2)
        self.assertEqual(
            booking.payment_transactions.get(razorpay_payment_id=second_id).error_code,
            'DUPLICATE_CAPTURE',
        )

    @override_settings(RAZORPAY_WEBHOOK_SECRET="webhook_unit_secret")
    def test_razorpay_webhook_signature_and_duplicate_delivery(self):
        booking = self._create_payment_test_booking()
        order, _gateway = self._create_payment_order(booking)
        payment_id = 'pay_webhook_123'
        raw_payload = json.dumps({
            'event': 'payment.captured',
            'payload': {
                'payment': {
                    'entity': self._provider_payment(
                        order['order_id'], payment_id, order['amount'], 'captured'
                    )
                }
            },
        }, separators=(',', ':')).encode()
        signature = hmac.new(b'webhook_unit_secret', raw_payload, hashlib.sha256).hexdigest()

        invalid = self.client.generic(
            'POST', '/api/payments/razorpay/webhook/', raw_payload,
            content_type='application/json', HTTP_X_RAZORPAY_SIGNATURE='0' * 64,
        )
        self.assertEqual(invalid.status_code, status.HTTP_400_BAD_REQUEST)
        booking.refresh_from_db()
        self.assertEqual(booking.payment_status, 'Pending')

        first = self.client.generic(
            'POST', '/api/payments/razorpay/webhook/', raw_payload,
            content_type='application/json', HTTP_X_RAZORPAY_SIGNATURE=signature,
        )
        duplicate = self.client.generic(
            'POST', '/api/payments/razorpay/webhook/', raw_payload,
            content_type='application/json', HTTP_X_RAZORPAY_SIGNATURE=signature,
        )
        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(first.data['status'], 'captured')
        self.assertEqual(duplicate.status_code, status.HTTP_200_OK)
        self.assertTrue(duplicate.data['already_recorded'])
        booking.refresh_from_db()
        self.assertEqual(booking.status, 'Approved')
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertEqual(booking.payment_transactions.filter(status='Captured').count(), 1)

    @override_settings(
        RAZORPAY_KEY_ID="rzp_test_unit_key",
        RAZORPAY_KEY_SECRET="unit_test_secret",
        RAZORPAY_WEBHOOK_SECRET="webhook_unit_secret",
    )
    def test_razorpay_full_refund_updates_state_and_blocks_duplicate_request(self):
        booking = self._create_payment_test_booking()
        order, gateway = self._create_payment_order(booking)
        payment_id = 'pay_refund_123'
        gateway.payment.fetch.return_value = self._provider_payment(
            order['order_id'], payment_id, order['amount'], 'captured'
        )
        verify_payload = {
            'booking_id': booking.id,
            'razorpay_order_id': order['order_id'],
            'razorpay_payment_id': payment_id,
            'razorpay_signature': self._checkout_signature(order['order_id'], payment_id),
        }
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            verified = self.client.post('/api/payments/razorpay/verify/', verify_payload, format='json')
        self.assertEqual(verified.status_code, status.HTTP_200_OK)

        gateway.payment.refund.return_value = {
            'id': 'rfnd_unit_123',
            'amount': order['amount'],
            'status': 'processed',
        }
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            cancelled = self.client.patch(
                f'/api/bookings/{booking.id}/status/',
                {'status': 'Cancelled'},
                format='json',
            )
            refund_event = json.dumps({
                'event': 'refund.processed',
                'payload': {
                    'refund': {
                        'entity': {
                            'id': 'rfnd_unit_123',
                            'payment_id': payment_id,
                            'amount': order['amount'],
                        }
                    }
                },
            }, separators=(',', ':')).encode()
            refund_signature = hmac.new(
                b'webhook_unit_secret', refund_event, hashlib.sha256,
            ).hexdigest()
            webhook_response = self.client.generic(
                'POST', '/api/payments/razorpay/webhook/', refund_event,
                content_type='application/json', HTTP_X_RAZORPAY_SIGNATURE=refund_signature,
            )
            repeated = self.client.post(f'/api/payments/refund/{booking.id}/', {
                'reason': 'Repeated request',
            }, format='json')

        self.assertEqual(cancelled.status_code, status.HTTP_200_OK, cancelled.data)
        self.assertEqual(cancelled.data['refund']['status'], 'success')
        self.assertEqual(webhook_response.status_code, status.HTTP_200_OK)
        self.assertEqual(webhook_response.data['status'], 'updated')
        self.assertEqual(repeated.status_code, status.HTTP_200_OK)
        self.assertEqual(repeated.data['message'], 'This payment has already been refunded.')
        self.assertEqual(gateway.payment.refund.call_count, 1)
        booking.refresh_from_db()
        payment = booking.payment_transactions.get()
        self.assertEqual(booking.status, 'Cancelled')
        self.assertEqual(booking.payment_status, 'Refunded')
        self.assertEqual(booking.escrow_status, 'N/A')
        self.assertEqual(payment.status, 'Refunded')
        self.assertEqual(payment.refund_id, 'rfnd_unit_123')

    @override_settings(RAZORPAY_KEY_ID="", RAZORPAY_KEY_SECRET="")
    def test_razorpay_order_requires_real_gateway_configuration(self):
        booking = self._create_payment_test_booking()
        response = self.client.post('/api/payments/razorpay/order/', {
            'booking_id': booking.id,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertFalse(booking.payment_transactions.exists())
        booking.refresh_from_db()
        self.assertIsNone(booking.razorpay_order_id)

    def test_nearby_equipment_and_cart_validation(self):
        # 1. Test nearby equipment search with radius 50km
        res = self.client.get('/api/equipment/nearby/?lat=11.0168&lng=76.9558&radius=50')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('results', res.data)
        self.assertTrue(len(res.data['results']) > 0)
        first_item = res.data['results'][0]
        self.assertIn('distance_km', first_item)
        self.assertIn('rental_price_per_day', first_item)

        # 2. Test cart validation endpoint
        self.client.force_authenticate(user=self.farmer)
        now = timezone.now()
        start = (now + timezone.timedelta(days=1)).isoformat()
        end = (now + timezone.timedelta(days=1, hours=4)).isoformat()

        cart_payload = {
            'farmer_lat': 11.0168,
            'farmer_lng': 76.9558,
            'farm_address': 'Test Farm, Coimbatore',
            'items': [{
                'equipment_id': self.equipment.id,
                'start_date': start,
                'end_date': end,
                'acreage': 3.5,
                'farming_operation': 'Plowing',
                'rental_type': 'hourly',
                'duration': 4,
                'requires_operator': True,
                'delivery_option': 'Delivery'
            }]
        }
        val_res = self.client.post('/api/cart/validate/', cart_payload, format='json')
        self.assertEqual(val_res.status_code, status.HTTP_200_OK)
        self.assertTrue(val_res.data['valid'])
        self.assertGreater(val_res.data['total_cart_amount'], 0)
        self.assertEqual(len(val_res.data['items']), 1)
        self.assertEqual(val_res.data['items'][0]['farming_operation'], 'Plowing')


class ImageStorageAndHealthTest(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(username='storage_farmer', phone_number='+919876599999', role='Farmer', password='Password123')


    def test_health_check_endpoint(self):
        res = self.client.get('/api/health/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['status'], 'healthy')
        self.assertTrue(res.json()['database']['connected'])

    def test_storage_upload_validation(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        self.client.force_authenticate(user=self.user)
        # Test valid image
        dummy_image = SimpleUploadedFile("tractor.jpg", b"\xff\xd8\xff\xe0dummyjpgbytes", content_type="image/jpeg")
        res = self.client.post('/api/storage/upload/', {'file': dummy_image}, format='multipart')
        self.assertIn(res.status_code, [status.HTTP_200_OK, status.HTTP_201_CREATED])
        self.assertIn('url', res.data)

        # Test rejected non-image
        dummy_txt = SimpleUploadedFile("malicious.sh", b"echo hacked", content_type="text/plain")
        res_bad = self.client.post('/api/storage/upload/', {'file': dummy_txt}, format='multipart')
        self.assertEqual(res_bad.status_code, status.HTTP_400_BAD_REQUEST)
