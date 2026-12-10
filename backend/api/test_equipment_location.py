from datetime import timedelta
from unittest.mock import Mock, patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from ai.job_matcher import rank_matching_operators_for_booking
from api.models import Booking, Equipment, OperatorProfile, User
from api.pricing_engine import haversine_distance


@override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'],
                   GEOCODING_BASE_URL='https://geo.example.test')
class EquipmentLocationTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.owner = User.objects.create_user(username='location_owner', email='location-owner@example.test', password='test', role='Owner')
        self.farmer = User.objects.create_user(username='location_farmer', email='location-farmer@example.test', password='test', role='Farmer')
        self.payload = {'title': 'Location tractor', 'description': 'Test', 'category': 'Tractor',
                        'rental_price_per_hour': '500', 'address': 'Shirur pickup',
                        'location_latitude': '18.827600', 'location_longitude': '74.374000'}
        self.client.force_authenticate(self.owner)

    def create(self):
        response = self.client.post('/api/equipment/', self.payload, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return Equipment.objects.get(pk=response.data['id'])

    def test_requires_valid_complete_location_and_persists_edit(self):
        for changes in ({'location_latitude': None}, {'location_longitude': '181'}, {'address': '  '}, {'location_latitude': 'NaN'}):
            response = self.client.post('/api/equipment/', {**self.payload, **changes}, format='json')
            self.assertEqual(response.status_code, 400, response.data)
        missing = dict(self.payload); del missing['location_longitude']
        self.assertEqual(self.client.post('/api/equipment/', missing, format='json').status_code, 400)
        equipment = self.create()
        result = self.client.put(f'/api/equipment/{equipment.id}/', {'location_latitude': '18.52'}, format='json')
        self.assertEqual(result.status_code, 400, result.data)
        result = self.client.put(f'/api/equipment/{equipment.id}/', {'location_latitude': '18.520400', 'location_longitude': '73.856700', 'address': 'Pune pickup'}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        equipment.refresh_from_db()
        self.assertEqual((str(equipment.location_latitude), str(equipment.location_longitude), equipment.address), ('18.520400', '73.856700', 'Pune pickup'))

    @patch('api.geocoding_views.requests.get')
    def test_owner_search_and_reverse_geocoding(self, get):
        get.return_value = Mock(json=lambda: [{'lat': '18.52', 'lon': '73.85', 'display_name': 'Pune'}])
        response = self.client.post('/api/location/geocode/', {'action': 'search', 'query': 'Pune'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['results'][0]['address'], 'Pune')
        from api.models import GeocodingRateLimit
        GeocodingRateLimit.objects.update(next_allowed_at=timezone.now() - timedelta(seconds=1))
        get.return_value = Mock(json=lambda: {'display_name': 'Pune pickup'})
        response = self.client.post('/api/location/geocode/', {'action': 'reverse', 'latitude': 18.52, 'longitude': 73.85}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['address'], 'Pune pickup')

    def test_saved_location_drives_discovery_quote_and_nearest_operator(self):
        equipment = self.create()
        Equipment.objects.filter(pk=equipment.pk).update(approval_status='Approved', is_verified=True)
        equipment.refresh_from_db()
        self.client.force_authenticate(self.farmer)
        near = self.client.get('/api/equipment/nearby/', {'lat': 18.8276, 'lng': 74.374, 'radius': 5})
        self.assertIn(equipment.id, [entry['id'] for entry in near.data['results']])
        far = self.client.get('/api/equipment/nearby/', {'lat': 18.5204, 'lng': 73.8567, 'radius': 5})
        self.assertNotIn(equipment.id, [entry['id'] for entry in far.data['results']])
        start = timezone.now() + timedelta(days=2)
        data = {'equipment_id': equipment.id, 'start_date': start.isoformat(), 'end_date': (start + timedelta(hours=4)).isoformat(),
                'duration': 4, 'farmer_lat': 18.52, 'farmer_lng': 73.85, 'farm_address': 'Pune farm', 'delivery_option': 'Delivery'}
        quote = self.client.post('/api/pricing/quote/', data, format='json')
        self.assertEqual(quote.status_code, 200, quote.data)
        self.assertEqual(quote.data['equipment_location']['address'], 'Shirur pickup')
        self.assertAlmostEqual(quote.data['distance_km'], haversine_distance(18.52, 73.85, 18.8276, 74.374), places=1)
        self.assertGreater(quote.data['pricing_breakdown']['transport_charges'], 200)
        for name, lat, lng in [('near', 18.8276, 74.374), ('far', 18.75, 74.3)]:
            user = User.objects.create_user(username=name, email=f'{name}@example.test', role='Operator')
            OperatorProfile.objects.create(user=user, verification_status='Verified', is_online=True, is_available=True,
                current_latitude=lat, current_longitude=lng, location_updated_at=timezone.now(), supported_machinery=['Tractor'], service_radius_km=100)
        booking = Booking(equipment=equipment, farmer=self.farmer, start_date=start, end_date=start+timedelta(hours=4),
                          farm_latitude=18.52, farm_longitude=73.85)
        matches = rank_matching_operators_for_booking(booking)
        self.assertEqual(matches[0]['operator'].user.username, 'near')
        self.client.force_authenticate(self.owner)
        moved = self.client.put(f'/api/equipment/{equipment.id}/', {'location_latitude': '18.52', 'location_longitude': '73.85', 'address': 'New pickup'}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        # Reapproval does not make an old pickup/transport quote valid again.
        Equipment.objects.filter(pk=equipment.pk).update(approval_status='Approved', is_verified=True)
        self.client.force_authenticate(self.farmer)
        stale = self.client.post('/api/bookings/', {'equipment': equipment.id, 'quote_id': quote.data['quote_id']}, format='json')
        self.assertEqual(stale.status_code, 409, stale.data)

    def test_location_changes_blocked_during_active_booking(self):
        equipment = self.create()
        start = timezone.now() + timedelta(days=2)
        Booking.objects.create(equipment=equipment, farmer=self.farmer, status='Pending', start_date=start, end_date=start+timedelta(hours=4), total_cost=1000)
        result = self.client.put(f'/api/equipment/{equipment.id}/', {'location_latitude': '18.52', 'location_longitude': '73.85', 'address': 'Changed'}, format='json')
        self.assertEqual(result.status_code, 409, result.data)
