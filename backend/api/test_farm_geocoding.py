from django.utils import timezone as gps_test_timezone
from datetime import timedelta
from unittest.mock import Mock, patch
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, GeocodingRateLimit, OperatorJobAssignment, OperatorProfile, User


@override_settings(GEOCODING_BASE_URL='https://geo.example.test', GEOCODING_USER_AGENT='AgriRent test suite')
class FarmGeocodingTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.create_user(username='geo_farmer', email='geo-f@example.test', password='test', role='Farmer')
        self.owner = User.objects.create_user(username='geo_owner', email='geo-o@example.test', password='test', role='Owner')
        self.op = User.objects.create_user(username='geo_operator', email='geo-op@example.test', password='test', role='Operator')
        self.client.force_authenticate(self.farmer)

    @patch('api.geocoding_views.requests.get')
    def test_reverse_and_global_rate_gate(self, get):
        get.return_value = Mock(json=lambda: {'display_name': 'Field Road, Test Village, India'})
        response = self.client.post('/api/location/geocode/', {'action':'reverse','latitude':18.52,'longitude':73.85}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['address'], 'Field Road, Test Village, India')
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertEqual(get.call_args.kwargs['params']['lat'], '18.52')
        self.assertEqual(get.call_args.kwargs['headers']['User-Agent'], 'AgriRent test suite')
        second = self.client.post('/api/location/geocode/', {'action':'search','query':'Test Village'}, format='json')
        self.assertEqual(second.status_code, 429)
        self.assertEqual(get.call_count, 1)
        self.assertEqual(list(GeocodingRateLimit._meta.fields)[1].name, 'next_allowed_at')

    @patch('api.geocoding_views.requests.get')
    def test_search_validation_and_provider_failure(self, get):
        bad = self.client.post('/api/location/geocode/', {'action':'reverse','latitude':'NaN','longitude':73}, format='json')
        self.assertEqual(bad.status_code, 400)
        self.assertFalse(get.called)
        get.return_value = Mock(json=lambda: [{'lat':'18.5','lon':'73.8','display_name':'Test Village'}, {'lat':'999','lon':'0','display_name':'Invalid'}])
        response = self.client.post('/api/location/geocode/', {'action':'search','query':'Test Village'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['results'], [{'latitude':18.5,'longitude':73.8,'address':'Test Village'}])
        GeocodingRateLimit.objects.update(next_allowed_at=timezone.now()-timedelta(seconds=1))
        import requests
        get.side_effect = requests.Timeout()
        response = self.client.post('/api/location/geocode/', {'action':'reverse','latitude':18.5,'longitude':73.8}, format='json')
        self.assertEqual(response.status_code, 502)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post('/api/location/geocode/', {'action':'search','query':'Test Village'}, format='json').status_code, 403)

    def test_quote_to_booking_to_operator_uses_supplied_location(self):
        equipment = Equipment.objects.create(owner=self.owner, title='Geo tractor', category='Tractor', description='test',
            rental_price_per_hour=500, approval_status='Approved', is_available=True, location_latitude=18.52, location_longitude=73.85)
        profile = OperatorProfile.objects.create(user=self.op, verification_status='Verified', is_online=True, location_updated_at=gps_test_timezone.now(), is_available=True,
            supported_machinery=['Tractor'], service_radius_km=100, current_latitude=18.52, current_longitude=73.85)
        start = timezone.now() + timedelta(days=3)
        quote_body = {'equipment_id':equipment.id, 'start_date':start.isoformat(), 'end_date':(start+timedelta(hours=4)).isoformat(),
            'rental_type':'hourly', 'duration':4, 'farmer_lat':18.6, 'farmer_lng':73.9, 'farm_address':'Field Road, Test Village',
            'requires_operator':True, 'delivery_option':'Delivery'}
        quote = self.client.post('/api/pricing/quote/', quote_body, format='json')
        self.assertEqual(quote.status_code, 200, quote.data)
        booking = self.client.post('/api/bookings/', {'equipment':equipment.id, 'quote_id':quote.data['quote_id']}, format='json')
        self.assertEqual(booking.status_code, 201, booking.data)
        record = Booking.objects.get(pk=booking.data['id'])
        self.assertEqual(float(record.farm_latitude), 18.6)
        self.assertEqual(record.farm_address, 'Field Road, Test Village')
        from api.models import PaymentTransaction
        from api.payment_views import _record_capture
        payment = PaymentTransaction.objects.create(booking=record, farmer=self.farmer,
            razorpay_order_id='order_geo_fixture', amount=record.total_cost, status='Pending')
        _record_capture(payment, record, 'pay_geo_fixture')
        self.client.force_authenticate(self.owner)
        approved = self.client.patch(f'/api/bookings/{record.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(approved.status_code, 200, approved.data)
        job = OperatorJobAssignment.objects.get(booking=record, operator=profile)
        self.assertEqual(float(job.destination_latitude), 18.6)
        self.assertEqual(float(job.destination_longitude), 73.9)
        self.assertEqual(job.destination_address, 'Field Road, Test Village')
        self.client.force_authenticate(self.op)
        accepted = self.client.post(f'/api/operator/jobs/{job.id}/accept/')
        self.assertEqual(accepted.status_code, 200, accepted.data)
        tracked = self.client.get(f'/api/operator/jobs/{job.id}/tracking/')
        self.assertEqual(tracked.data['destination']['latitude'], 18.6)

    def test_nearby_does_not_guess_farm_location(self):
        self.assertEqual(self.client.get('/api/equipment/nearby/').status_code, 400)
        self.assertEqual(self.client.get('/api/equipment/nearby/?lat=18.5').status_code, 400)
