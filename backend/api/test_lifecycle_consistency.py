from datetime import timedelta
from io import StringIO
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from api.models import Booking, Equipment, JobStatusHistory, OperatorJobAssignment, OperatorProfile, User


class TerminalBookingConsistencyTests(TestCase):
    def setUp(self):
        self.farmer = User.objects.create_user(username='cons_farmer', email='cons-f@example.test', password='test', role='Farmer')
        self.owner = User.objects.create_user(username='cons_owner', email='cons-own@example.test', password='test', role='Owner')
        self.operator = User.objects.create_user(username='cons_op', email='cons-op@example.test', password='test', role='Operator')
        self.admin = User.objects.create_user(username='cons_admin', email='cons-admin@example.test', password='test', role='Admin')
        self.profile = OperatorProfile.objects.create(user=self.operator, is_online=True, is_available=True, current_work_status='On Job')
        self.equipment = Equipment.objects.create(owner=self.owner, title='Test tractor', category='Tractor', description='test', rental_price_per_hour=100, approval_status='Approved', location_latitude=18.52, location_longitude=73.85, address='Pune')
        self.client = APIClient()

    def make_job(self, booking_status='Completed', assignment_status='ACCEPTED'):
        start = timezone.now()+timedelta(days=1)
        booking = Booking.objects.create(farmer=self.farmer, equipment=self.equipment, start_date=start, end_date=start+timedelta(hours=2),
            status=booking_status, total_cost=200, requires_operator=True, operator_assigned=self.operator)
        job = OperatorJobAssignment.objects.create(booking=booking, operator=self.profile, status=assignment_status, status_notes='Original evidence')
        return booking, job

    def test_terminal_jobs_are_in_history_needing_review_not_active_and_no_mutation(self):
        booking, job = self.make_job()
        self.client.force_authenticate(self.operator)
        response = self.client.get('/api/operator/dashboard/')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data['active_jobs'])
        self.assertFalse(response.data['upcoming_jobs'])
        self.assertEqual(response.data['summary']['active_jobs_count'], 0)
        self.assertEqual(response.data['summary']['reconciliation_required_count'], 1)
        record = response.data['history_jobs'][0]
        self.assertTrue(record['needs_reconciliation'])
        self.assertEqual(record['booking_status'], 'Completed')
        transition = self.client.patch(f'/api/operator/jobs/{job.pk}/status/', {'status': 'TRAVELLING_TO_PICKUP'}, format='json')
        self.assertEqual(transition.status_code, 409)
        self.assertEqual(self.client.get(f'/api/operator/jobs/{job.pk}/tracking/').status_code, 409)
        location = self.client.post(f'/api/operator/jobs/{job.pk}/location/', {'latitude': 18, 'longitude': 73}, format='json')
        self.assertEqual(location.status_code, 409)
        booking.refresh_from_db(); job.refresh_from_db()
        self.assertEqual((booking.status, job.status, job.status_notes), ('Completed', 'ACCEPTED', 'Original evidence'))

    def test_admin_cannot_complete_booking_with_active_assignment(self):
        booking, job = self.make_job('In Progress', 'ACCEPTED')
        self.client.force_authenticate(self.admin)
        response = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Completed'}, format='json')
        self.assertEqual(response.status_code, 400)
        booking.refresh_from_db(); job.refresh_from_db()
        self.assertEqual((booking.status, job.status), ('In Progress', 'ACCEPTED'))

    def test_owner_cancellation_synchronizes_assignment_and_history(self):
        booking, job = self.make_job('Awaiting Dispatch')
        self.client.force_authenticate(self.owner)
        response = self.client.patch(f'/api/bookings/{booking.id}/status/', {'status': 'Cancelled'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        booking.refresh_from_db(); job.refresh_from_db()
        self.assertEqual((booking.status, job.status), ('Cancelled', 'CANCELLED'))
        self.assertTrue(JobStatusHistory.objects.filter(assignment=job, from_status='ACCEPTED', to_status='CANCELLED').exists())

    def test_audit_dry_run_and_selective_idempotent_reconciliation(self):
        completed, pending = self.make_job('Completed')
        cancelled, stale = self.make_job('Cancelled')
        output = StringIO()
        call_command('audit_operator_assignments', stdout=output)
        self.assertIn('manual-review', output.getvalue())
        self.assertIn('would-cancel', output.getvalue())
        stale.refresh_from_db(); self.assertEqual(stale.status, 'ACCEPTED')
        call_command('audit_operator_assignments', apply_cancelled=True, stdout=StringIO())
        stale.refresh_from_db(); pending.refresh_from_db()
        self.assertEqual(stale.status, 'CANCELLED')
        self.assertIn('Original evidence', stale.status_notes)
        self.assertEqual(pending.status, 'ACCEPTED')
        self.assertTrue(JobStatusHistory.objects.filter(assignment=stale, from_status='ACCEPTED', to_status='CANCELLED').exists())
        call_command('audit_operator_assignments', apply_cancelled=True, stdout=StringIO())
        self.assertEqual(JobStatusHistory.objects.filter(assignment=stale).count(), 1)

    def test_reviewed_completed_assignment_requires_reason_and_preserves_evidence(self):
        from django.core.management.base import CommandError
        booking, job = self.make_job()
        with self.assertRaises(CommandError):
            call_command('audit_operator_assignments', resolve_completed_as_cancelled=job.pk, stdout=StringIO())
        job.refresh_from_db(); self.assertEqual(job.status, 'ACCEPTED')
        call_command('audit_operator_assignments', resolve_completed_as_cancelled=job.pk,
                     reason='Operator confirmed this assignment was not performed', stdout=StringIO())
        booking.refresh_from_db(); job.refresh_from_db()
        self.assertEqual(booking.status, 'Completed')
        self.assertEqual(job.status, 'CANCELLED')
        self.assertIn('Original evidence', job.status_notes)
        self.assertIn('Operator confirmed', job.status_notes)
        self.assertIsNone(job.completed_at)
        self.assertTrue(JobStatusHistory.objects.filter(assignment=job, from_status='ACCEPTED', to_status='CANCELLED').exists())
