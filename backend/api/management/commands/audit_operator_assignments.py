"""Audit legacy terminal-booking / active-assignment mismatches safely."""
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from api.models import Booking, JobStatusHistory, OperatorJobAssignment, OperatorProfile
from api.workflow_service import ACTIVE_ASSIGNMENT_STATUSES, TERMINAL_BOOKING_STATUSES


class Command(BaseCommand):
    help = 'Audit terminal bookings with active operator assignments; dry run by default.'

    def add_arguments(self, parser):
        parser.add_argument('--database', default='default')
        modes = parser.add_mutually_exclusive_group()
        modes.add_argument('--resolve-completed-as-cancelled', type=int, metavar='ASSIGNMENT_ID', help='After manual review, close one ambiguous Completed/Closed booking assignment without claiming operator completion.')
        parser.add_argument('--reason', default='', help='Required explanation of the review evidence for an explicit resolution.')
        modes.add_argument('--apply-cancelled', action='store_true',
                            help='Cancel active assignments only for Cancelled/Rejected bookings. Completed/Closed require manual review.')

    def handle(self, *args, **options):
        db = options['database']
        apply = options['apply_cancelled']
        reviewed_id = options['resolve_completed_as_cancelled']
        reason = options['reason'].strip()
        if reviewed_id is not None and not reason:
            raise CommandError('--reason is required for an explicitly reviewed assignment.')
        resolved = False
        pairs = list(OperatorJobAssignment.objects.using(db).filter(
            booking__status__in=TERMINAL_BOOKING_STATUSES, status__in=ACTIVE_ASSIGNMENT_STATUSES,
        ).exclude(booking__status='Completed', status__in=['WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN']).order_by('booking_id', 'pk').values_list('booking_id', 'pk'))
        changed = 0
        for booking_id, assignment_id in pairs:
            with transaction.atomic(using=db):
                booking = Booking.objects.using(db).select_for_update().get(pk=booking_id)
                assignment = OperatorJobAssignment.objects.using(db).select_for_update().get(pk=assignment_id)
                if booking.status not in TERMINAL_BOOKING_STATUSES or assignment.status not in ACTIVE_ASSIGNMENT_STATUSES:
                    continue
                if booking.status == 'Completed' and assignment.status in {'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}:
                    continue
                explicit_resolution = reviewed_id == assignment.pk and booking.status in {'Completed', 'Closed'}
                action = 'reviewed-cancel' if explicit_resolution else ('manual-review' if booking.status in {'Completed', 'Closed'} else ('cancel' if apply else 'would-cancel'))
                self.stdout.write(f'booking={booking.pk} booking_status={booking.status} assignment={assignment.pk} assignment_status={assignment.status} action={action}')
                if (apply and booking.status in {'Cancelled', 'Rejected'}) or explicit_resolution:
                    old = assignment.status
                    now = timezone.now()
                    note = f'Legacy reconciliation: booking was already {booking.status}; active assignment closed without inferring work completion.'
                    if explicit_resolution:
                        note += f' Reviewer explanation: {reason[:500]}'
                        resolved = True
                    assignment.status = 'CANCELLED'
                    assignment.cancelled_at = now
                    assignment.status_notes = ((assignment.status_notes or '') + '\n' + note).strip()
                    assignment.save(using=db, update_fields=['status', 'cancelled_at', 'status_notes'])
                    JobStatusHistory.objects.using(db).create(assignment=assignment, from_status=old, to_status='CANCELLED', note=note)
                    profile = OperatorProfile.objects.using(db).select_for_update().get(pk=assignment.operator_id)
                    active = OperatorJobAssignment.objects.using(db).filter(operator=profile, status__in=ACTIVE_ASSIGNMENT_STATUSES).filter(~Q(booking__status__in=TERMINAL_BOOKING_STATUSES) | Q(booking__status='Completed', status__in=['WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'])).exists()
                    profile.current_work_status = 'On Job' if active else ('Available' if profile.is_online and profile.is_available else 'Offline')
                    profile.save(using=db, update_fields=['current_work_status', 'updated_at'])
                    changed += 1
        if reviewed_id is not None and not resolved:
            raise CommandError('Requested assignment is not an active mismatch on a Completed/Closed booking; no explicit resolution was made.')
        self.stdout.write(f'Candidates={len(pairs)} changed={changed}; unresolved Completed/Closed mismatches require manual review. Mode={"apply-cancelled" if apply else "dry-run"}.')
