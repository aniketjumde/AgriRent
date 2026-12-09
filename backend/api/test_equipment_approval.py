from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from api.models import Equipment, Notification, User


class EquipmentApprovalWorkflowTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.owner = User.objects.create_user(
            username='approval_owner',
            email='approval-owner@example.test',
            password='StrongPassword@123',
            role='Owner',
        )
        self.other_owner = User.objects.create_user(
            username='other_approval_owner',
            email='other-approval-owner@example.test',
            password='StrongPassword@123',
            role='Owner',
        )
        self.farmer = User.objects.create_user(
            username='approval_farmer',
            email='approval-farmer@example.test',
            password='StrongPassword@123',
            role='Farmer',
        )
        self.admin = User.objects.create_user(
            username='approval_admin',
            email='approval-admin@example.test',
            password='StrongPassword@123',
            role='Admin',
        )
        self.equipment_payload = {
            'title': 'Approval Test Tractor',
            'category': 'Tractor',
            'description': 'A well maintained tractor for field preparation.',
            'rental_price_per_hour': '650.00',
            'location_latitude': '18.520400',
            'location_longitude': '73.856700',
            'address': 'Pune, Maharashtra',
            'is_available': True,
            # The server must ignore client-supplied approval state.
            'is_verified': True,
            'approval_status': 'Approved',
            'rejection_reason': 'Client must not be able to set this.',
        }

    def create_listing(self, owner=None):
        self.client.force_authenticate(user=owner or self.owner)
        return self.client.post('/api/equipment/', self.equipment_payload, format='json')

    @staticmethod
    def quote_payload(equipment_id, *, start=None, delivery_option='Pickup'):
        start = start or (timezone.now() + timedelta(days=2))
        end = start + timedelta(hours=4)
        return {
            'equipment_id': equipment_id,
            'start_date': start.isoformat(),
            'end_date': end.isoformat(),
            'rental_type': 'hourly',
            'duration': 4,
            'acreage': 2,
            'farming_operation': 'Land Preparation',
            'requires_operator': False,
            'delivery_option': delivery_option,
            'farmer_lat': 18.5204,
            'farmer_lng': 73.8567,
            'farm_address': 'Pune Farm, Maharashtra',
        }

    def test_owner_listing_is_persisted_pending_and_scoped_by_role(self):
        created = self.create_listing()
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        listing_id = created.data['id']
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.owner, self.owner)
        self.assertEqual(listing.approval_status, 'Pending')
        self.assertFalse(listing.is_verified)
        self.assertEqual(listing.rejection_reason, '')
        self.assertEqual(created.data['approval_status'], 'Pending')

        self.client.force_authenticate(user=self.owner)
        owner_list = self.client.get('/api/equipment/')
        self.assertIn(listing_id, [item['id'] for item in owner_list.data])
        self.assertEqual(self.client.get(f'/api/equipment/{listing_id}/').status_code, status.HTTP_200_OK)

        self.client.force_authenticate(user=self.other_owner)
        other_owner_list = self.client.get('/api/equipment/')
        self.assertNotIn(listing_id, [item['id'] for item in other_owner_list.data])
        self.assertEqual(self.client.get(f'/api/equipment/{listing_id}/').status_code, status.HTTP_404_NOT_FOUND)

        self.client.force_authenticate(user=self.farmer)
        farmer_list = self.client.get('/api/equipment/')
        self.assertNotIn(listing_id, [item['id'] for item in farmer_list.data])
        self.assertEqual(self.client.get(f'/api/equipment/{listing_id}/').status_code, status.HTTP_404_NOT_FOUND)

        self.client.force_authenticate(user=self.admin)
        admin_list = self.client.get('/api/equipment/')
        self.assertIn(listing_id, [item['id'] for item in admin_list.data])
        self.assertEqual(self.client.get('/api/dashboard/admin/').data['pending_verifications'], 1)

    def test_only_admin_can_review_and_owner_cannot_forge_approval(self):
        created = self.create_listing()
        listing_id = created.data['id']

        self.client.force_authenticate(user=self.owner)
        denied_owner = self.client.post(f'/api/equipment/{listing_id}/verify/', {'action': 'approve'}, format='json')
        self.assertEqual(denied_owner.status_code, status.HTTP_403_FORBIDDEN)
        forged_update = self.client.put(
            f'/api/equipment/{listing_id}/',
            {'approval_status': 'Approved', 'is_verified': True, 'rejection_reason': ''},
            format='json',
        )
        self.assertEqual(forged_update.status_code, status.HTTP_200_OK)
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.approval_status, 'Pending')
        self.assertFalse(listing.is_verified)

        self.client.force_authenticate(user=self.farmer)
        denied_farmer = self.client.post(f'/api/equipment/{listing_id}/verify/', {'action': 'reject', 'reason': 'No'}, format='json')
        denied_creation = self.client.post('/api/equipment/', self.equipment_payload, format='json')
        self.assertEqual(denied_farmer.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(denied_creation.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(user=self.admin)
        invalid_action = self.client.post(f'/api/equipment/{listing_id}/verify/', {'action': 'publish'}, format='json')
        self.assertEqual(invalid_action.status_code, status.HTTP_400_BAD_REQUEST)

    def test_admin_rejection_requires_reason_and_is_shown_to_owner_not_farmer(self):
        created = self.create_listing()
        listing_id = created.data['id']
        self.client.force_authenticate(user=self.admin)

        missing_reason = self.client.post(
            f'/api/equipment/{listing_id}/verify/', {'action': 'reject', 'rejection_reason': '   '}, format='json'
        )
        self.assertEqual(missing_reason.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Equipment.objects.get(pk=listing_id).approval_status, 'Pending')

        reason = 'Please upload a readable registration certificate.'
        rejected = self.client.post(
            f'/api/equipment/{listing_id}/verify/',
            {'action': 'reject', 'rejection_reason': reason},
            format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_200_OK)
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.approval_status, 'Rejected')
        self.assertFalse(listing.is_verified)
        self.assertEqual(listing.rejection_reason, reason)
        self.assertEqual(Notification.objects.filter(user=self.owner).count(), 1)

        # A repeated decision is idempotent and does not duplicate notifications.
        repeated = self.client.post(
            f'/api/equipment/{listing_id}/verify/',
            {'action': 'reject', 'rejection_reason': reason},
            format='json',
        )
        self.assertEqual(repeated.status_code, status.HTTP_200_OK)
        self.assertEqual(Notification.objects.filter(user=self.owner).count(), 1)

        self.client.force_authenticate(user=self.owner)
        owner_listing = self.client.get(f'/api/equipment/{listing_id}/')
        self.assertEqual(owner_listing.status_code, status.HTTP_200_OK)
        self.assertEqual(owner_listing.data['approval_status'], 'Rejected')
        self.assertEqual(owner_listing.data['rejection_reason'], reason)

        self.client.force_authenticate(user=self.farmer)
        farmer_list = self.client.get('/api/equipment/')
        self.assertNotIn(listing_id, [item['id'] for item in farmer_list.data])
        self.assertEqual(self.client.get(f'/api/equipment/{listing_id}/').status_code, status.HTTP_404_NOT_FOUND)

        nearby = self.client.get('/api/equipment/nearby/?lat=18.5204&lng=73.8567&radius=50')
        self.assertNotIn(listing_id, [item['id'] for item in nearby.data['results']])
        rejected_quote_request = self.quote_payload(listing_id)
        self.assertEqual(
            self.client.post('/api/pricing/quote/', rejected_quote_request, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.client.post('/api/cart/validate/', {
                'farmer_lat': rejected_quote_request['farmer_lat'],
                'farmer_lng': rejected_quote_request['farmer_lng'],
                'farm_address': rejected_quote_request['farm_address'],
                'items': [rejected_quote_request],
            }, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.client.post('/api/equipment/availability/', {
                'equipment_id': listing_id,
                'start_date': rejected_quote_request['start_date'],
                'end_date': rejected_quote_request['end_date'],
            }, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        booking = self.client.post('/api/bookings/', {
            'equipment': listing_id,
            'start_date': rejected_quote_request['start_date'],
            'end_date': rejected_quote_request['end_date'],
        }, format='json')
        self.assertEqual(booking.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('quote_id', booking.data['error'])

    def test_owner_edit_resubmits_rejected_listing_for_review(self):
        created = self.create_listing()
        listing_id = created.data['id']
        self.client.force_authenticate(user=self.admin)
        self.client.post(
            f'/api/equipment/{listing_id}/verify/',
            {'action': 'reject', 'reason': 'Please correct the listing description.'},
            format='json',
        )

        self.client.force_authenticate(user=self.owner)
        updated = self.client.put(
            f'/api/equipment/{listing_id}/',
            {'title': 'Corrected approval test tractor'},
            format='json',
        )
        self.assertEqual(updated.status_code, status.HTTP_200_OK)
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.approval_status, 'Pending')
        self.assertFalse(listing.is_verified)
        self.assertEqual(listing.rejection_reason, '')
        self.assertEqual(updated.data['approval_status'], 'Pending')

        self.client.force_authenticate(user=self.admin)
        pending = self.client.get('/api/equipment/')
        self.assertIn(listing_id, [item['id'] for item in pending.data])

    def test_owner_price_edit_resubmits_approved_listing_for_review(self):
        created = self.create_listing()
        listing_id = created.data['id']

        self.client.force_authenticate(user=self.admin)
        approved = self.client.post(
            f'/api/equipment/{listing_id}/verify/', {'action': 'approve'}, format='json'
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK)

        self.client.force_authenticate(user=self.owner)
        updated = self.client.put(
            f'/api/equipment/{listing_id}/',
            {'rental_price_per_hour': '725.00'},
            format='json',
        )
        self.assertEqual(updated.status_code, status.HTTP_200_OK)
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.rental_price_per_hour, 725)
        self.assertEqual(listing.approval_status, 'Pending')
        self.assertFalse(listing.is_verified)
        self.assertEqual(listing.rejection_reason, '')

        self.client.force_authenticate(user=self.admin)
        pending = self.client.get('/api/equipment/')
        self.assertIn(listing_id, [item['id'] for item in pending.data])

    def test_approved_listing_is_browseable_and_bookable(self):
        created = self.create_listing()
        listing_id = created.data['id']

        self.client.force_authenticate(user=self.admin)
        approved = self.client.post(f'/api/equipment/{listing_id}/verify/', {'action': 'approve'}, format='json')
        self.assertEqual(approved.status_code, status.HTTP_200_OK)
        listing = Equipment.objects.get(pk=listing_id)
        self.assertEqual(listing.approval_status, 'Approved')
        self.assertTrue(listing.is_verified)
        self.assertEqual(listing.rejection_reason, '')
        self.assertEqual(Notification.objects.filter(user=self.owner).count(), 1)

        self.client.force_authenticate(user=self.farmer)
        farmer_list = self.client.get('/api/equipment/')
        self.assertIn(listing_id, [item['id'] for item in farmer_list.data])
        self.assertEqual(self.client.get(f'/api/equipment/{listing_id}/').status_code, status.HTTP_200_OK)
        nearby = self.client.get('/api/equipment/nearby/?lat=18.5204&lng=73.8567&radius=50')
        self.assertIn(listing_id, [item['id'] for item in nearby.data['results']])
        quote_request = self.quote_payload(listing_id, start=timezone.now() + timedelta(days=1))
        quote = self.client.post('/api/pricing/quote/', quote_request, format='json')
        self.assertEqual(quote.status_code, status.HTTP_200_OK, quote.data)
        booking = self.client.post('/api/bookings/', {
            **quote_request,
            'equipment': listing_id,
            'quote_id': quote.data['quote_id'],
        }, format='json')
        self.assertEqual(booking.status_code, status.HTTP_201_CREATED, booking.data)
