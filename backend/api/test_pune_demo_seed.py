import hashlib
import hmac
from datetime import timedelta
from pathlib import Path
from unittest.mock import Mock, patch
from django.conf import settings
from django.core.management import call_command, CommandError
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from api.demo_seed import create_demo_data, PASSWORD, LOCATIONS, refresh_demo_operator_fixtures
from api.models import Booking, Equipment, OperatorProfile, OperatorJobAssignment, PaymentTransaction, User
from api.machinery_categories import CANONICAL_MACHINERY_CATEGORIES
from ai.job_matcher import category_supported, location_is_fresh, rank_matching_operators_for_booking
from api.operator_views import dispatch_booking_to_matching_operators


@override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'],
                   RAZORPAY_KEY_ID='rzp_test_demo_unit', RAZORPAY_KEY_SECRET='demo_unit_secret')
class PuneDemoSeedTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        create_demo_data()

    def setUp(self):
        self.client = APIClient()
        self.farmer = User.objects.get(username='demo_farmer_01')
        self.equipment = Equipment.objects.order_by('id').first()
        self.operator = OperatorProfile.objects.get(user__username='demo_operator_01')
        self.start = timezone.now() + timedelta(days=2)

    def test_counts_relationships_credentials_and_image_assets(self):
        self.assertEqual(User.objects.filter(role='Farmer').count(), 20)
        self.assertEqual(User.objects.filter(role='Owner').count(), 15)
        self.assertEqual(OperatorProfile.objects.filter(verification_status='Verified').count(), 30)
        self.assertEqual(Equipment.objects.count(), 60)
        self.assertFalse(Booking.objects.exists())
        self.assertFalse(PaymentTransaction.objects.exists())
        operators = list(OperatorProfile.objects.order_by('id'))
        self.assertEqual(len(operators), 30)
        for number, operator in enumerate(operators, start=1):
            town, latitude, longitude = LOCATIONS[(number - 1) % len(LOCATIONS)]
            with self.subTest(operator=number, town=town):
                self.assertFalse(operator.is_online)
                self.assertFalse(operator.is_available)
                self.assertEqual(float(operator.current_latitude), latitude)
                self.assertEqual(float(operator.current_longitude), longitude)
                self.assertTrue(location_is_fresh(operator))
        self.assertTrue(all(e.owner.role == 'Owner' and e.is_available for e in Equipment.objects.select_related('owner')))
        self.assertTrue(all(18 <= float(e.location_latitude) <= 20 and 73 <= float(e.location_longitude) <= 75 for e in Equipment.objects.all()))
        for url in set(Equipment.objects.values_list('image_url', flat=True)):
            if url.startswith('/images/'):
                path = settings.BASE_DIR.parent / 'frontend' / 'public' / url.lstrip('/')
                self.assertTrue(path.exists(), path)
                self.assertEqual(path.read_bytes()[:2], b'\xff\xd8')
            else:
                self.fail(f'Demo image must be locally available: {url}')
        login = self.client.post('/api/auth/login/', {'username':self.farmer.username, 'password':PASSWORD}, format='json')
        self.assertEqual(login.status_code, 200, login.data)

    def test_existing_quick_operators_get_refreshed_demo_gps_and_legacy_machinery_skills(self):
        operator = self.operator
        operator.supported_machinery = ['Unrecognized legacy value']
        operator.current_latitude = None
        operator.current_longitude = None
        operator.location_updated_at = timezone.now() - timedelta(days=1)
        operator.service_radius_km = 0
        operator.save(update_fields=(
            'supported_machinery', 'current_latitude', 'current_longitude',
            'location_updated_at', 'service_radius_km',
        ))

        refreshed = refresh_demo_operator_fixtures()
        self.assertEqual(refreshed, 30)
        operator.refresh_from_db()
        self.assertTrue(location_is_fresh(operator))
        self.assertEqual(operator.service_radius_km, 35)
        self.assertFalse(operator.is_online)
        self.assertFalse(operator.is_available)
        for alias in ('Plough', 'Cultivator', 'Rotavator', 'Seed Drill'):
            with self.subTest(alias=alias):
                self.assertTrue(category_supported(operator, alias))

    def test_seeded_fixture_locations_cover_each_catalog_item_and_category(self):
        start = timezone.now() + timedelta(days=3)
        for equipment in Equipment.objects.select_related('owner').order_by('id'):
            booking = Booking(
                farmer=self.farmer, equipment=equipment, start_date=start,
                end_date=start + timedelta(hours=2), total_cost=100,
                status='Approved', requires_operator=True,
                farm_latitude=equipment.location_latitude,
                farm_longitude=equipment.location_longitude,
            )
            matches = rank_matching_operators_for_booking(booking, max_results=None)
            self.assertTrue(matches, f'No seeded operator can serve {equipment.category} at {equipment.address}.')
            self.assertEqual(matches[0]['distance_km'], 0)

    def test_owner_approval_immediately_sends_request_and_names_operator_for_participants(self):
        equipment = Equipment.objects.filter(category='Tractor').order_by('id').first()
        start = timezone.now() + timedelta(days=4)
        booking = Booking.objects.create(
            farmer=self.farmer, equipment=equipment, start_date=start,
            end_date=start + timedelta(hours=2), total_cost=100,
            status='Pending', requires_operator=True, payment_before_approval=False,
            farm_latitude=equipment.location_latitude,
            farm_longitude=equipment.location_longitude,
        )

        self.client.force_authenticate(equipment.owner)
        approved = self.client.patch(
            f'/api/bookings/{booking.id}/status/', {'status': 'Approved'}, format='json',
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        self.assertEqual(approved.data['operator_dispatch_status'], 'REQUESTED')
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.assertEqual(assignment.operator.full_name, 'Demo Operator 01')
        self.assertEqual(booking.operator_assignments.filter(status='REQUESTED').count(), 1)

        self.client.force_authenticate(assignment.operator.user)
        operator_dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(operator_dashboard.status_code, 200, operator_dashboard.data)
        self.assertEqual([job['id'] for job in operator_dashboard.data['new_requests']], [assignment.id])

        for participant in (self.farmer, equipment.owner):
            self.client.force_authenticate(participant)
            row = next(item for item in self.client.get('/api/bookings/').data if item['id'] == booking.id)
            self.assertEqual(row['operator_assignment_details']['status'], 'Request Sent')
            self.assertEqual(row['operator_assignment_details']['operator_name'], 'Demo Operator 01')

    def test_workflow_worker_persists_request_for_selected_operator_dashboard(self):
        equipment = Equipment.objects.filter(category='Tractor').order_by('id').first()
        start = timezone.now() + timedelta(days=5)
        booking = Booking.objects.create(
            farmer=self.farmer, equipment=equipment, start_date=start,
            end_date=start + timedelta(hours=2), total_cost=100,
            status='Approved', requires_operator=True, payment_before_approval=False,
            farm_latitude=equipment.location_latitude,
            farm_longitude=equipment.location_longitude,
        )

        call_command('run_workflow_worker', once=True)
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.assertEqual(assignment.operator.current_latitude, equipment.location_latitude)
        self.assertFalse(assignment.operator.is_online)
        self.assertFalse(assignment.operator.is_available)
        self.assertEqual(booking.operator_assignments.filter(status='REQUESTED').count(), 1)

        self.client.force_authenticate(assignment.operator.user)
        dashboard = self.client.get('/api/operator/dashboard/')
        self.assertEqual(dashboard.status_code, 200, dashboard.data)
        self.assertEqual([job['id'] for job in dashboard.data['new_requests']], [assignment.id])
        self.assertEqual(dashboard.data['new_requests'][0]['status'], 'REQUESTED')

    def test_all_demo_operators_cover_every_category_and_receive_future_offers(self):
        operators = list(OperatorProfile.objects.select_related('user').order_by('id'))
        self.assertEqual(len(operators), 30)
        self.assertTrue(all(not operator.is_online and not operator.is_available for operator in operators))

        qualified_by_category = {
            category: [operator for operator in operators if category_supported(operator, category)]
            for category in CANONICAL_MACHINERY_CATEGORIES
        }
        for category, qualified in qualified_by_category.items():
            with self.subTest(category=category):
                self.assertGreaterEqual(len(qualified), 10)

        for index, category in enumerate(CANONICAL_MACHINERY_CATEGORIES):
            equipment = Equipment.objects.filter(category=category).order_by('id').first()
            self.assertIsNotNone(equipment, f'Pune demo catalog is missing {category}')
            OperatorProfile.objects.filter(pk__in=[operator.pk for operator in operators]).update(
                current_latitude=equipment.location_latitude,
                current_longitude=equipment.location_longitude,
                location_updated_at=timezone.now(),
            )
            start = timezone.now() + timedelta(days=10 + index)
            booking = Booking.objects.create(
                farmer=self.farmer, equipment=equipment, start_date=start,
                end_date=start + timedelta(hours=2), total_cost=100,
                status='Approved', requires_operator=True,
                farm_latitude=equipment.location_latitude, farm_longitude=equipment.location_longitude,
            )
            matches = rank_matching_operators_for_booking(booking, max_results=None)
            self.assertEqual(
                [match['operator'].id for match in matches],
                [operator.id for operator in qualified_by_category[category]],
            )
            if category == 'Tractor':
                self.assertEqual(len(matches), 30, 'Every existing demo operator account should be exercised.')
            offer = dispatch_booking_to_matching_operators(booking)
            self.assertIsNotNone(offer, f'No automatic operator request was sent for {category}')
            self.assertEqual(offer.status, 'REQUESTED')
            self.assertEqual(offer.operator_id, matches[0]['operator'].id)

            if category == 'Tractor':
                requested_operator_ids = []
                for index, match in enumerate(matches):
                    self.assertIsNotNone(offer, 'Dispatch stopped before every demo operator received an offer.')
                    self.assertEqual(offer.status, 'REQUESTED')
                    self.assertEqual(offer.operator_id, match['operator'].id)
                    requested_operator_ids.append(offer.operator_id)
                    self.client.force_authenticate(match['operator'].user)
                    rejected = self.client.post(
                        f'/api/operator/jobs/{offer.id}/reject/',
                        {'reason': 'Pune demo sequential-dispatch coverage'}, format='json',
                    )
                    self.assertEqual(rejected.status_code, 200, rejected.data)
                    offer = booking.operator_assignments.filter(status='REQUESTED').first()
                    if index < len(matches) - 1:
                        self.assertIsNotNone(offer, 'Expected the next eligible demo operator to receive the request.')
                    else:
                        self.assertIsNone(offer, 'All demo operators were tried; no duplicate request should remain active.')

                self.assertCountEqual(requested_operator_ids, [operator.id for operator in operators])
                self.assertEqual(booking.operator_assignments.filter(status='REJECTED').count(), len(operators))
                self.assertFalse(booking.operator_assignments.filter(status='REQUESTED').exists())
                self.client.force_authenticate(None)

    def test_quick_access_logins(self):
        User.objects.create_superuser(username='demo_admin', email='demo_admin@example.test',
            password=PASSWORD, role='Admin', is_verified=True, is_email_verified=True)
        for role in ('farmer', 'owner', 'operator', 'admin'):
            username = 'demo_admin' if role == 'admin' else f'demo_{role}_01'
            with self.subTest(username=username):
                response = self.client.post('/api/auth/login/', {'username': username, 'password': PASSWORD}, format='json')
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(response.data['user']['role'], role.capitalize())

    def test_stale_location_is_not_eligible(self):
        from ai.job_matcher import location_is_fresh
        self.client.force_authenticate(self.operator.user)
        response = self.client.post('/api/operator/availability/', {'is_online': True, 'is_available': True,
            'current_latitude': 18.5204, 'current_longitude': 73.8567}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.operator.refresh_from_db()
        self.assertTrue(location_is_fresh(self.operator))
        self.operator.location_updated_at = timezone.now() - timedelta(minutes=16)
        self.operator.save()
        self.operator.refresh_from_db()
        self.assertFalse(location_is_fresh(self.operator))
        self.client.force_authenticate(self.farmer)
        nearby = self.client.get('/api/operator/nearby/', {'latitude': 18.5204, 'longitude': 73.8567})
        self.assertEqual(nearby.status_code, 200, getattr(nearby, 'data', None))
        self.assertNotIn(self.operator.id, [o['id'] for o in nearby.data])

    def test_command_refuses_in_memory_or_unconfirmed_database(self):
        with self.assertRaises(CommandError):
            call_command('reset_seed_pune_demo', confirm_reset_demo=True)
        self.assertEqual(Equipment.objects.count(), 60)

    def test_seeded_catalog_to_signed_mock_payment_and_operator_completion(self):
        self.client.force_authenticate(self.farmer)
        nearby = self.client.get('/api/equipment/nearby/', {'lat':18.5204, 'lng':73.8567, 'radius':10})
        self.assertEqual(nearby.status_code, 200, nearby.data)
        self.assertIn(self.equipment.id, [item['id'] for item in nearby.data['results']])
        quote = self.client.post('/api/pricing/quote/', {'equipment_id': self.equipment.id,
            'start_date':self.start.isoformat(), 'end_date':(self.start+timedelta(hours=4)).isoformat(),
            'rental_type':'hourly', 'duration':4, 'farmer_lat':18.5204, 'farmer_lng':73.8567,
            'farm_address':'Fictional demo farm', 'requires_operator':True, 'delivery_option':'Pickup'}, format='json')
        self.assertEqual(quote.status_code, 200, quote.data)
        self.assertTrue(quote.data['is_available'])
        res = self.client.post('/api/bookings/', {'equipment':self.equipment.id, 'quote_id':quote.data['quote_id']}, format='json')
        self.assertEqual(res.status_code, 201, res.data)
        booking = Booking.objects.get(pk=res.data['id'])
        self.assertTrue(booking.payment_before_approval)
        self.client.force_authenticate(self.equipment.owner)
        denied = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(denied.status_code, 400)
        self.client.force_authenticate(self.farmer)
        gateway = Mock()
        gateway.order.create.side_effect = lambda data: {'id':'order_demo_seed', 'amount':data['amount'], 'currency':'INR'}
        gateway.payment.fetch.return_value = {'id':'pay_demo_seed', 'order_id':'order_demo_seed',
            'amount':int(booking.total_cost*100), 'currency':'INR', 'status':'captured'}
        signature = hmac.new(b'demo_unit_secret', b'order_demo_seed|pay_demo_seed', hashlib.sha256).hexdigest()
        with patch('api.payment_views.get_razorpay_client', return_value=gateway):
            order = self.client.post('/api/payments/razorpay/order/', {'booking_id':booking.id}, format='json')
            self.assertEqual(order.status_code, 200, order.data)
            paid = self.client.post('/api/payments/razorpay/verify/', {'booking_id':booking.id,
                'razorpay_order_id':'order_demo_seed', 'razorpay_payment_id':'pay_demo_seed',
                'razorpay_signature':signature}, format='json')
            self.assertEqual(paid.status_code, 200, paid.data)
        # Operator must provide actual coordinates through the normal availability API.
        self.client.force_authenticate(self.operator.user)
        online = self.client.post('/api/operator/availability/', {'is_online':True, 'is_available':True,
            'current_latitude':18.5204, 'current_longitude':73.8567}, format='json')
        self.assertEqual(online.status_code, 200, online.data)
        self.client.force_authenticate(self.equipment.owner)
        approved = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Approved'}, format='json')
        self.assertEqual(approved.status_code, 200, approved.data)
        assignment = OperatorJobAssignment.objects.get(booking=booking, status='REQUESTED')
        self.assertEqual(assignment.operator_id, self.operator.id)
        self.client.force_authenticate(self.operator.user)
        accepted = self.client.post(f'/api/operator/jobs/{assignment.id}/accept/')
        self.assertEqual(accepted.status_code, 200, accepted.data)
        for state in ('TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP'):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        self.client.force_authenticate(self.equipment.owner)
        self.assertEqual(self.client.post(f'/api/operator/jobs/{assignment.id}/confirm-handover/').status_code, 200)
        self.client.force_authenticate(self.operator.user)
        for state in ('MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM'):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(minutes=2)):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':'IN_PROGRESS'}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        with patch('django.utils.timezone.now', return_value=self.start+timedelta(hours=1)):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status':'WORK_COMPLETED'}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        self.client.force_authenticate(self.farmer)
        self.assertEqual(self.client.post(f'/api/bookings/{booking.id}/verify-service/').status_code, 200)
        self.client.force_authenticate(self.operator.user)
        for state in ('RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'):
            result = self.client.post(f'/api/operator/jobs/{assignment.id}/status/', {'status': state}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        self.client.force_authenticate(self.equipment.owner)
        closed = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(closed.status_code, 200, closed.data)
        self.assertEqual(closed.data['status'], 'Closed')
