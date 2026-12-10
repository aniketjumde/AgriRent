from datetime import timedelta
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, User
from api.reservation_rules import availability, conflicting_reservations
from ai.equipment_matcher import check_equipment_schedule_availability


@override_settings(EQUIPMENT_TRANSPORT_BUFFER_MINUTES=30)
class ScheduleAvailabilityTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='schedule_farmer', email='sched-f@example.test', role='Farmer')
        self.owner = User.objects.create_user(username='schedule_owner', email='sched-o@example.test', role='Owner')
        self.eq = Equipment.objects.create(owner=self.owner, title='Schedule tractor', category='Tractor',
            rental_price_per_hour=100, approval_status='Approved', is_available=True,
            location_latitude=18.52, location_longitude=73.85)
        self.start = (timezone.now() + timedelta(days=3)).replace(hour=8, minute=0, second=0, microsecond=0)
        self.end = self.start + timedelta(hours=4)
        self.client = APIClient()
        self.client.force_authenticate(self.farmer)

    def payload(self, start, end):
        return {'equipment_id': self.eq.id, 'start_date': start.isoformat(), 'end_date': end.isoformat(),
                'farmer_lat': 18.52, 'farmer_lng': 73.85, 'rental_type': 'hourly',
                'duration': (end-start).total_seconds()/3600, 'delivery_option': 'Pickup'}

    def reserve(self, start=None, end=None, **kwargs):
        return Booking.objects.create(equipment=self.eq, farmer=self.farmer, start_date=start or self.start,
            end_date=end or self.end, status=kwargs.pop('status', 'Approved'), total_cost=400, **kwargs)

    def test_listing_current_status_and_future_slot_are_independent(self):
        def status():
            result = self.client.get('/api/equipment/')
            self.assertEqual(result.status_code, 200, result.data)
            return next(item for item in result.data if item['id'] == self.eq.id)['current_availability_status']
        self.assertEqual(status(), 'Available')
        booking = self.reserve(start=timezone.now()-timedelta(hours=1), end=timezone.now()+timedelta(hours=1))
        self.assertEqual(status(), 'Busy')
        future = self.client.post('/api/equipment/availability/', self.payload(self.start, self.end), format='json')
        self.assertTrue(future.data['available'], future.data)
        booking.status = 'In Progress'; booking.save(update_fields=['status'])
        self.assertEqual(status(), 'In Use')
        booking.status = 'Completed'; booking.requires_return_confirmation = True
        booking.save(update_fields=['status', 'requires_return_confirmation'])
        self.assertEqual(status(), 'Awaiting Return')
        booking.status = 'Cancelled'; booking.save(update_fields=['status'])
        self.assertEqual(status(), 'Available')
        self.eq.is_available = False; self.eq.save(update_fields=['is_available'])
        self.assertEqual(status(), 'Under Maintenance')

    def test_nearby_default_filter_uses_current_not_four_hour_preview(self):
        self.reserve(start=timezone.now()+timedelta(hours=2), end=timezone.now()+timedelta(hours=3))
        response = self.client.get('/api/equipment/nearby/', {'lat':18.52, 'lng':73.85, 'availability':'available'})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['results'][0]['availability_status'], 'Available')

    def test_search_quote_cart_calendar_and_match_use_same_window(self):
        self.reserve()
        busy_start = self.start + timedelta(hours=1)
        free_start = self.end + timedelta(minutes=30)
        for start, expected in [(busy_start, False), (free_start, True)]:
            end = start + timedelta(hours=2)
            body = self.payload(start, end)
            response = self.client.post('/api/equipment/availability/', body, format='json')
            self.assertEqual(response.data['available'], expected, response.data)
            search = self.client.get('/api/equipment/nearby/', {'lat':18.52, 'lng':73.85,
                'start_date':start.isoformat(), 'end_date':end.isoformat()})
            self.assertEqual(search.status_code, 200, search.data)
            self.assertEqual(search.data['results'][0]['effective_available'], expected)
            quote = self.client.post('/api/pricing/quote/', body, format='json')
            self.assertEqual(quote.status_code, 200, quote.data)
            self.assertEqual(quote.data['is_available'], expected)
            cart = self.client.post('/api/cart/validate/', {'items':[body]}, format='json')
            self.assertEqual(cart.status_code, 200, cart.data)
            self.assertEqual(cart.data['valid'], expected)
            self.assertEqual(check_equipment_schedule_availability(self.eq, start, end)[0], expected)
        calendar = self.client.post('/api/equipment/calendar/', {'equipment_id':self.eq.id,
            'day_start':self.start.replace(hour=0).isoformat(), 'duration_hours':2}, format='json')
        self.assertEqual(calendar.status_code, 200, calendar.data)
        self.assertFalse(calendar.data['slots'][9]['available'])
        self.assertTrue(calendar.data['slots'][13]['available'])
        self.assertNotIn('farmer', str(calendar.data))
        blocked = self.client.post('/api/equipment/availability/', self.payload(busy_start, busy_start+timedelta(hours=2)), format='json')
        self.assertEqual(blocked.data['next_available_start'], (self.end+timedelta(minutes=30)).isoformat())

    def test_stale_quote_cannot_double_book_and_future_booking_works(self):
        body = self.payload(self.start, self.end)
        q1 = self.client.post('/api/pricing/quote/', body, format='json').data
        q2 = self.client.post('/api/pricing/quote/', body, format='json').data
        first = self.client.post('/api/bookings/', {'equipment':self.eq.id, 'quote_id':q1['quote_id']}, format='json')
        self.assertEqual(first.status_code, 201, first.data)
        second = self.client.post('/api/bookings/', {'equipment':self.eq.id, 'quote_id':q2['quote_id']}, format='json')
        self.assertEqual(second.status_code, 409, second.data)
        later_start = self.end + timedelta(minutes=30)
        later = self.client.post('/api/pricing/quote/', self.payload(later_start, later_start+timedelta(hours=2)), format='json')
        self.assertTrue(later.data['is_available'], later.data)
        later_booking = self.client.post('/api/bookings/', {'equipment':self.eq.id, 'quote_id':later.data['quote_id']}, format='json')
        self.assertEqual(later_booking.status_code, 201, later_booking.data)
        self.assertTrue(later_booking.data['payment_before_approval'])

    def test_inactive_and_returned_bookings_do_not_block_new_reservation(self):
        for status in ('Cancelled', 'Rejected', 'Closed', 'Completed'):
            self.reserve(status=status, requires_return_confirmation=True, equipment_returned_at=timezone.now())
        self.reserve(status='Pending', payment_before_approval=True,
                     payment_hold_expires_at=timezone.now()-timedelta(minutes=1))
        self.reserve(status='Pending', payment_before_approval=True, payment_status='Captured',
                     owner_approval_deadline=timezone.now()-timedelta(minutes=1))
        body = self.payload(self.start, self.end)
        self.assertFalse(conflicting_reservations(self.eq, self.start, self.end).exists())
        self.assertTrue(self.client.post('/api/equipment/availability/', body, format='json').data['available'])
        quote = self.client.post('/api/pricing/quote/', body, format='json').data
        self.assertTrue(quote['is_available'])
        result = self.client.post('/api/bookings/', {'equipment': self.eq.id, 'quote_id': quote['quote_id']}, format='json')
        self.assertEqual(result.status_code, 201, result.data)
        self.assertFalse(self.client.post('/api/equipment/availability/', body, format='json').data['available'])

    def test_conflict_suggestions_and_stale_quote_are_actionable(self):
        body = self.payload(self.start, self.end)
        stale = self.client.post('/api/pricing/quote/', body, format='json').data
        booking = self.reserve(end=self.end+timedelta(seconds=30))
        availability_result = self.client.post('/api/equipment/availability/', body, format='json').data
        quote = self.client.post('/api/pricing/quote/', body, format='json').data
        cart = self.client.post('/api/cart/validate/', {'items':[body]}, format='json').data
        expected = (booking.end_date+timedelta(minutes=30)).isoformat()
        self.assertEqual(availability_result['next_available_start'], expected)
        self.assertEqual(quote['next_available_start'], expected)
        self.assertEqual(cart['items'][0]['next_available_start'], expected)
        rejected = self.client.post('/api/bookings/', {'equipment':self.eq.id, 'quote_id':stale['quote_id']}, format='json')
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual(rejected.data['code'], 'slot_unavailable')
        self.assertEqual(rejected.data['equipment_id'], self.eq.id)
        self.assertEqual(rejected.data['next_available_start'], expected)
        self.assertEqual(Booking.objects.count(), 1)

    def test_buffer_cancellation_expiry_and_maintenance(self):
        booking = self.reserve()
        self.assertFalse(conflicting_reservations(self.eq, self.end+timedelta(minutes=30), self.end+timedelta(hours=2)).exists())
        self.assertTrue(conflicting_reservations(self.eq, self.end+timedelta(minutes=29), self.end+timedelta(hours=2)).exists())
        booking.status = 'Cancelled'
        booking.save(update_fields=['status'])
        self.assertEqual(availability(self.eq, self.start, self.end), 'Available')
        booking.status = 'Pending'
        booking.payment_before_approval = True
        booking.payment_hold_expires_at = timezone.now()-timedelta(seconds=1)
        booking.save(update_fields=['status', 'payment_before_approval', 'payment_hold_expires_at'])
        self.assertEqual(availability(self.eq, self.start, self.end), 'Available')
        self.eq.is_available = False
        self.eq.save(update_fields=['is_available'])
        self.assertEqual(availability(self.eq, self.start, self.end), 'Under Maintenance')
        response = self.client.post('/api/equipment/availability/', self.payload(self.start, self.end), format='json')
        self.assertEqual(response.data['status'], 'Under Maintenance')

    def test_in_use_future_and_overdue_return(self):
        booking = self.reserve(status='In Progress', requires_return_confirmation=True)
        self.assertEqual(availability(self.eq, self.start, self.end), 'In Use')
        self.assertEqual(availability(self.eq, self.end+timedelta(hours=1), self.end+timedelta(hours=2)), 'Available')
        booking.start_date = timezone.now()-timedelta(hours=5)
        booking.end_date = timezone.now()-timedelta(hours=1)
        booking.status = 'Completed'
        booking.save(update_fields=['start_date', 'end_date', 'status'])
        self.assertEqual(availability(self.eq, self.start, self.end), 'Awaiting Return')
        result = self.client.post('/api/equipment/availability/', self.payload(self.start, self.end), format='json')
        self.assertIsNone(result.data['next_available_start'])
        self.client.force_authenticate(self.owner)
        response = self.client.post(f'/api/bookings/{booking.id}/confirm-return/')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(availability(self.eq, self.start, self.end), 'Available')

    def test_cancel_endpoint_releases_slot(self):
        booking = self.reserve(status='Pending')
        cancelled = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status':'Cancelled'}, format='json')
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        response = self.client.post('/api/equipment/availability/', self.payload(self.start, self.end), format='json')
        self.assertTrue(response.data['available'], response.data)

    def test_expired_paid_review_releases_slot_without_erasing_payment(self):
        booking = self.reserve(status='Pending', payment_before_approval=True, payment_status='Captured',
            owner_approval_deadline=timezone.now()-timedelta(seconds=1), payment_hold_expires_at=timezone.now()+timedelta(minutes=10))
        self.assertEqual(availability(self.eq, self.start, self.end), 'Available')
        booking.refresh_from_db()
        self.assertEqual(booking.payment_status, 'Captured')
        self.assertEqual(booking.status, 'Pending')  # sweep handles audit/refund, not the read path


from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from django.db import connection, close_old_connections
from django.test import TransactionTestCase
from api.booking_services import create_booking_from_quote, BookingWorkflowError


@skipUnless(connection.vendor == 'postgresql', 'Requires PostgreSQL row locks')
@override_settings(EQUIPMENT_TRANSPORT_BUFFER_MINUTES=30)
class ConcurrentScheduleTests(TransactionTestCase):
    def test_simultaneous_overlapping_quotes_only_one_reservation(self):
        farmer = User.objects.create_user(username='race_f', email='race-f@example.test', role='Farmer')
        owner = User.objects.create_user(username='race_o', email='race-o@example.test', role='Owner')
        machine = Equipment.objects.create(owner=owner, title='Race machine', category='Tractor',
            rental_price_per_hour=100, approval_status='Approved', location_latitude=18.52, location_longitude=73.85)
        start = timezone.now()+timedelta(days=2)
        body = {'equipment_id':machine.id, 'start_date':start.isoformat(), 'end_date':(start+timedelta(hours=2)).isoformat(),
                'farmer_lat':18.52, 'farmer_lng':73.85, 'rental_type':'hourly', 'duration':2}
        client = APIClient()
        client.force_authenticate(farmer)
        quotes = [client.post('/api/pricing/quote/', body, format='json').data['quote_id'] for _ in range(2)]
        barrier = Barrier(2)
        def create(quote_id):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                try:
                    create_booking_from_quote(User.objects.get(pk=farmer.pk), {'equipment':machine.id, 'quote_id':quote_id})
                    return 'created'
                except BookingWorkflowError as exc:
                    return exc.status_code
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(create, quotes))
        self.assertCountEqual(outcomes, ['created', 409])
        self.assertEqual(Booking.objects.filter(equipment=machine).count(), 1)
