from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, OperatorJobAssignment, OperatorProfile, User


class OperatorAssignmentDetailsTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='farmer', email='farmer@example.test', password='x', role='Farmer')
        self.owner = User.objects.create_user(username='owner', email='owner@example.test', password='x', role='Owner')
        self.other = User.objects.create_user(username='other', email='other@example.test', password='x', role='Farmer')
        operator = User.objects.create_user(username='operator', email='operator@example.test', password='x', role='Operator', phone_number='123')
        self.profile = OperatorProfile.objects.create(user=operator, full_name='Test Operator', verification_status='Verified', supported_machinery=['Tractor'], photo_url='https://example.test/operator.jpg')
        equipment = Equipment.objects.create(owner=self.owner, title='Tractor', category='Tractor', description='test', rental_price_per_hour=100, location_latitude=18, location_longitude=73)
        now = timezone.now()
        self.booking = Booking.objects.create(farmer=self.farmer, equipment=equipment, start_date=now, end_date=now+timedelta(days=1), total_cost=500, status='Awaiting Dispatch', requires_operator=True)
        self.client = APIClient()

    def fetch(self, user):
        self.client.force_authenticate(user)
        response = self.client.get('/api/bookings/')
        self.assertEqual(response.status_code, 200, response.data)
        return next(row for row in response.data if row['id'] == self.booking.pk)['operator_assignment_details']

    def test_no_offer_request_acceptance_and_privacy(self):
        self.assertEqual(self.fetch(self.farmer)['status'], 'Searching for Operator...')
        assignment = OperatorJobAssignment.objects.create(booking=self.booking, operator=self.profile, status='REQUESTED', expires_at=timezone.now()+timedelta(minutes=10))
        for viewer in (self.farmer, self.owner):
            detail = self.fetch(viewer)
            self.assertEqual(detail['status'], 'Request Sent')
            self.assertEqual(detail['operator_name'], 'Test Operator')
            self.assertEqual(detail['photo_url'], self.profile.photo_url)
            self.assertEqual(detail['verification_status'], 'Verified')
            self.assertEqual(detail['supported_machinery'], ['Tractor'])
            self.assertTrue(detail['requested_at'])
            self.assertFalse(detail['accepted_at'])
            self.assertFalse(detail['phone'])
            self.assertFalse(detail['email'])
        assignment.status = 'ACCEPTED'
        assignment.accepted_at = timezone.now()
        assignment.save(update_fields=['status', 'accepted_at'])
        for viewer in (self.farmer, self.owner):
            detail = self.fetch(viewer)
            self.assertEqual(detail['status'], 'Accepted')
            self.assertEqual(detail['phone'], '123')
            self.assertEqual(detail['email'], 'operator@example.test')
            self.assertTrue(detail['accepted_at'])
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get('/api/bookings/').data, [])

    def test_rejected_expired_and_new_request(self):
        first = OperatorJobAssignment.objects.create(booking=self.booking, operator=self.profile, status='REJECTED')
        self.assertEqual(self.fetch(self.farmer)['status'], 'Searching for Operator...')
        first.status = 'CANCELLED'
        first.status_notes = 'Operator offer expired before acceptance.'
        first.save(update_fields=['status', 'status_notes'])
        self.assertEqual(self.fetch(self.owner)['status'], 'Searching for Operator...')
        operator = User.objects.create_user(username='operator2', email='operator2@example.test', password='x', role='Operator')
        profile = OperatorProfile.objects.create(user=operator, full_name='New Operator')
        second = OperatorJobAssignment.objects.create(booking=self.booking, operator=profile, status='REQUESTED', expires_at=timezone.now()+timedelta(minutes=5))
        details = self.fetch(self.farmer)
        self.assertEqual((details['id'], details['operator_name'], details['status']), (second.id, 'New Operator', 'Request Sent'))
        second.expires_at = timezone.now()-timedelta(seconds=1)
        second.save(update_fields=['expires_at'])
        self.assertEqual(self.fetch(self.farmer)['status'], 'Searching for Operator...')

    def test_operator_can_set_photo_but_not_verification(self):
        self.client.force_authenticate(self.profile.user)
        response = self.client.put('/api/operator/profile/', {'photo_url': 'https://example.test/new.jpg'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.photo_url, 'https://example.test/new.jpg')
        response = self.client.put('/api/operator/profile/', {'verification_status': 'Verified'}, format='json')
        self.assertEqual(response.status_code, 400)

    def test_acceptance_without_timestamp_does_not_expose_contact(self):
        OperatorJobAssignment.objects.create(booking=self.booking, operator=self.profile, status='ACCEPTED')
        details = self.fetch(self.farmer)
        self.assertNotEqual(details['status'], 'Accepted')
        self.assertEqual(details['phone'], '')
