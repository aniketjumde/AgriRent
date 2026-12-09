import json
from datetime import datetime, timedelta
from django.test import TestCase
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient
from api.models import Equipment, Booking, BookingQuote, PaymentTransaction, OperatorProfile, OperatorJobAssignment

User = get_user_model()

class FarmerPricingDashboardTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.create_user(
            username='farmer_test',
            email='farmer.test@agrirent.demo',
            password='Password@123456',
            role='Farmer',
            is_active=True,
            is_verified=True,
            is_email_verified=True
        )
        self.owner = User.objects.create_user(
            username='owner_test',
            email='owner.test@agrirent.demo',
            password='Password@123456',
            role='Owner',
            is_active=True,
            is_verified=True,
            is_email_verified=True
        )
        self.other_farmer = User.objects.create_user(
            username='other_farmer_test',
            email='other.farmer.test@agrirent.demo',
            password='Password@123456',
            role='Farmer',
            is_active=True,
            is_verified=True,
            is_email_verified=True
        )
        self.equipment = Equipment.objects.create(
            title='John Deere 5310 Tractor',
            category='Tractor',
            description='Heavy-duty agricultural tractor',
            rental_price_per_hour=850.00,
            location_latitude=18.5204,
            location_longitude=73.8567,
            address='Hadapsar, Pune, Maharashtra',
            owner=self.owner,
            is_available=True,
            is_verified=True,
            approval_status='Approved'
        )
        self.client.force_authenticate(user=self.farmer)

    def test_nearby_equipment_api_with_pricing_factors(self):
        response = self.client.get('/api/equipment/nearby/?lat=18.5204&lng=73.8567&radius=50')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(response.data['total_found'], 1)
        first_item = response.data['results'][0]
        self.assertIn('pricing_factors', first_item)
        self.assertIn('seasonal_factor', first_item['pricing_factors'])
        self.assertIn('demand_factor', first_item['pricing_factors'])
        self.assertEqual(first_item['rental_price_per_day'], 6800.0)

    def test_pricing_quote_calculation(self):
        start = timezone.now() + timedelta(days=1)
        payload = {
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': (start + timedelta(hours=5)).isoformat(),
            'farmer_lat': 18.5300,
            'farmer_lng': 73.8600,
            'farm_address': 'Hadapsar Farm, Pune',
            'rental_type': 'hourly',
            'duration': 5.0,
            'acreage': 3.0,
            'farming_operation': 'Plowing',
            'requires_operator': True,
            'delivery_option': 'Delivery'
        }
        response = self.client.post('/api/pricing/quote/', payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn('quote_id', response.data)
        self.assertIn('quote_expires_at', response.data)
        breakdown = response.data['pricing_breakdown']
        self.assertGreater(breakdown['raw_base_rental'], 0)
        self.assertGreater(breakdown['estimated_total'], 0)
        self.assertGreater(breakdown['operator_charges'], 0)
        self.assertGreater(breakdown['transport_charges'], 0)
        self.assertEqual(breakdown['gst_tax_rate_pct'], 5)

    def test_cart_validation_with_pricing_engine(self):
        start = timezone.now() + timedelta(days=2)
        payload = {
            'farmer_lat': 18.5204,
            'farmer_lng': 73.8567,
            'farm_address': 'Hadapsar Farm, Pune',
            'items': [{
                'equipment_id': self.equipment.id,
                'start_date': start.isoformat(),
                'end_date': (start + timedelta(days=3)).isoformat(),
                'rental_type': 'daily',
                'duration': 3.0,
                'acreage': 4.0,
                'farming_operation': 'Soil Prep',
                'requires_operator': False,
                'delivery_option': 'Pickup'
            }]
        }
        response = self.client.post('/api/cart/validate/', payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['valid'])
        self.assertEqual(len(response.data['items']), 1)
        self.assertIn('duration_discount_amount', response.data['items'][0])

    def test_booking_creation_with_authoritative_price_lock(self):
        now = timezone.now()
        start_dt = now + timedelta(hours=2)
        end_dt = now + timedelta(hours=6)
        payload = {
            'equipment': self.equipment.id,
            'equipment_id': self.equipment.id,
            'start_date': start_dt.isoformat(),
            'end_date': end_dt.isoformat(),
            'rental_type': 'hourly',
            'duration': 4.0,
            'acreage': 2.5,
            'farming_operation': 'Land Preparation',
            'requires_operator': True,
            'delivery_option': 'Delivery',
            'farmer_lat': 18.5204,
            'farmer_lng': 73.8567,
            'farm_address': 'Hadapsar Farm, Pune',
        }
        quote_response = self.client.post('/api/pricing/quote/', payload, format='json')
        self.assertEqual(quote_response.status_code, status.HTTP_200_OK, quote_response.data)
        payload['quote_id'] = quote_response.data['quote_id']
        response = self.client.post('/api/bookings/', payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        booking_id = response.data['id']
        booking = Booking.objects.get(pk=booking_id)
        self.assertEqual(booking.status, 'Pending')
        self.assertGreater(booking.total_cost, 0)
        self.assertIn('[Price Lock]', booking.notes)

    def test_booking_quote_is_owned_single_use_and_expiring(self):
        start = timezone.now() + timedelta(days=2)
        payload = {
            'equipment': self.equipment.id,
            'equipment_id': self.equipment.id,
            'start_date': start.isoformat(),
            'end_date': (start + timedelta(hours=4)).isoformat(),
            'rental_type': 'hourly',
            'duration': 4,
            'acreage': 2,
            'farming_operation': 'Land Preparation',
            'requires_operator': False,
            'delivery_option': 'Pickup',
            'farmer_lat': 18.5204,
            'farmer_lng': 73.8567,
            'farm_address': 'Hadapsar Farm, Pune',
        }
        quote_response = self.client.post('/api/pricing/quote/', payload, format='json')
        self.assertEqual(quote_response.status_code, status.HTTP_200_OK, quote_response.data)
        payload['quote_id'] = quote_response.data['quote_id']

        self.client.force_authenticate(user=self.other_farmer)
        foreign_use = self.client.post('/api/bookings/', payload, format='json')
        self.assertEqual(foreign_use.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Booking.objects.count(), 0)

        self.client.force_authenticate(user=self.farmer)
        snapshot = BookingQuote.objects.get(quote_id=payload['quote_id'])
        snapshot.expires_at = timezone.now() - timedelta(seconds=1)
        snapshot.save(update_fields=['expires_at'])
        expired_use = self.client.post('/api/bookings/', payload, format='json')
        self.assertEqual(expired_use.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(Booking.objects.count(), 0)

        fresh_start = timezone.now() + timedelta(days=4)
        fresh_payload = {**payload,
            'start_date': fresh_start.isoformat(),
            'end_date': (fresh_start + timedelta(hours=4)).isoformat(),
        }
        fresh_quote = self.client.post('/api/pricing/quote/', fresh_payload, format='json')
        self.assertEqual(fresh_quote.status_code, status.HTTP_200_OK, fresh_quote.data)
        fresh_payload['quote_id'] = fresh_quote.data['quote_id']
        created = self.client.post('/api/bookings/', fresh_payload, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        replay = self.client.post('/api/bookings/', fresh_payload, format='json')
        self.assertEqual(replay.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(Booking.objects.count(), 1)

    def test_batch_booking_creation_is_quote_backed_and_atomic(self):
        second_equipment = Equipment.objects.create(
            title='Second Pune Tractor',
            category='Tractor',
            description='Second approved tractor for batch booking tests',
            rental_price_per_hour=700.00,
            location_latitude=18.5304,
            location_longitude=73.8667,
            address='Kharadi, Pune, Maharashtra',
            owner=self.owner,
            is_available=True,
            is_verified=True,
            approval_status='Approved',
        )

        def make_quote_item(equipment, starts_at):
            item = {
                'equipment': equipment.id,
                'equipment_id': equipment.id,
                'start_date': starts_at.isoformat(),
                'end_date': (starts_at + timedelta(hours=4)).isoformat(),
                'rental_type': 'hourly',
                'duration': 4,
                'acreage': 2,
                'farming_operation': 'Land Preparation',
                'requires_operator': False,
                'delivery_option': 'Pickup',
                'insurance_opt_in': False,
                'micro_rental_shared': False,
                'farmer_lat': 18.5204,
                'farmer_lng': 73.8567,
                'farm_address': 'Hadapsar Farm, Pune',
            }
            quoted = self.client.post('/api/pricing/quote/', item, format='json')
            self.assertEqual(quoted.status_code, status.HTTP_200_OK, quoted.data)
            return {**item, 'quote_id': quoted.data['quote_id']}

        anchor = timezone.now() + timedelta(days=3)
        successful_items = [
            make_quote_item(self.equipment, anchor),
            make_quote_item(second_equipment, anchor + timedelta(days=1)),
        ]
        successful = self.client.post('/api/bookings/batch/', {'items': successful_items}, format='json')
        self.assertEqual(successful.status_code, status.HTTP_201_CREATED, successful.data)
        self.assertEqual(len(successful.data), 2)
        self.assertEqual(Booking.objects.count(), 2)
        for item, booking_data in zip(successful_items, successful.data):
            quote = BookingQuote.objects.get(quote_id=item['quote_id'])
            self.assertEqual(quote.booking_id, booking_data['id'])
            self.assertIsNotNone(quote.consumed_at)

        before_failure = Booking.objects.count()
        invalid_items = [
            make_quote_item(self.equipment, anchor + timedelta(days=3)),
            make_quote_item(second_equipment, anchor + timedelta(days=4)),
        ]
        invalid_items[1]['duration'] = 5
        failed = self.client.post('/api/bookings/batch/', {'items': invalid_items}, format='json')
        self.assertEqual(failed.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(Booking.objects.count(), before_failure)
        for item in invalid_items:
            quote = BookingQuote.objects.get(quote_id=item['quote_id'])
            self.assertIsNone(quote.booking_id)
            self.assertIsNone(quote.consumed_at)

    def test_farmer_dashboard_analytics(self):
        response = self.client.get('/api/dashboard/farmer/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn('total_bookings', response.data)
        self.assertIn('active_rentals', response.data)
        self.assertIn('pending_bookings', response.data)
        self.assertIn('completed_rentals', response.data)
        self.assertIn('total_spent', response.data)
        self.assertIn('nearby_available_equipment', response.data)
        self.assertIn('recent_payments', response.data)

    def test_owner_dashboard_separates_captured_payments_from_payouts(self):
        starts_at = timezone.now() + timedelta(days=1)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=starts_at,
            end_date=starts_at + timedelta(hours=4),
            total_cost=1500.00,
            status='Completed',
        )
        PaymentTransaction.objects.create(
            booking=booking,
            farmer=self.farmer,
            razorpay_order_id='order_owner_dashboard_refund',
            razorpay_payment_id='pay_owner_dashboard_refund',
            amount=1500.00,
            refund_amount=1500.00,
            status='Refund Pending',
        )

        self.client.force_authenticate(user=self.owner)
        response = self.client.get('/api/dashboard/owner/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['captured_payment_volume'], 1500.0)
        self.assertEqual(response.data['refund_pending_amount'], 1500.0)
        self.assertEqual(response.data['total_earnings'], 0.0)
        self.assertEqual(response.data['settled_earnings'], 0.0)
        self.assertFalse(response.data['payout_integration_available'])
        booking.refresh_from_db()
        self.assertEqual(booking.escrow_status, 'N/A')

    def test_admin_dashboard_does_not_label_payment_volume_as_revenue_or_escrow(self):
        starts_at = timezone.now() + timedelta(days=1)
        booking = Booking.objects.create(
            equipment=self.equipment,
            farmer=self.farmer,
            start_date=starts_at,
            end_date=starts_at + timedelta(hours=4),
            total_cost=1200.00,
            status='Completed',
        )
        PaymentTransaction.objects.create(
            booking=booking,
            farmer=self.farmer,
            razorpay_order_id='order_admin_dashboard_capture',
            razorpay_payment_id='pay_admin_dashboard_capture',
            amount=1200.00,
            status='Captured',
        )
        admin = User.objects.create_user(
            username='admin_dashboard_test',
            email='admin.dashboard.test@agrirent.demo',
            password='Password@123456',
            role='Admin',
            is_active=True,
        )
        self.client.force_authenticate(user=admin)

        response = self.client.get('/api/dashboard/admin/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['total_revenue'], 0.0)
        self.assertFalse(response.data['platform_revenue_available'])
        self.assertEqual(response.data['captured_payment_volume'], 1200.0)
        self.assertEqual(response.data['escrow_held'], 0.0)
        self.assertFalse(response.data['payout_integration_available'])
