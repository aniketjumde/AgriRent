"""Audit stale and terminal-booking assignment mismatches safely."""
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from api.models import Booking, JobStatusHistory, OperatorJobAssignment, OperatorProfile
from api.workflow_service import ACTIVE_ASSIGNMENT_STATUSES, TERMINAL_BOOKING_STATUSES, _release_operator_availability


class Command(BaseCommand):
    help = 'Audit stale or terminal-booking active assignments; dry run by default.'

    def add_arguments(self, parser):
        parser.add_argument('--database', default='default')
        modes = parser.add_mutually_exclusive_group()
        modes.add_argument('--resolve-completed-as-cancelled', type=int, metavar='ASSIGNMENT_ID', help='After manual review, close one ambiguous Completed/Closed booking assignment without claiming operator completion.')
        parser.add_argument('--reason', default='', help='Required explanation of the review evidence for an explicit resolution.')
        modes.add_argument('--apply-cancelled', action='store_true',
                            help='Cancel unstarted active assignments on Cancelled/Rejected bookings; physical or ambiguous work requires manual review.')

    def handle(self, *args, **options):
        db = options['database']
        apply = options['apply_cancelled']
        reviewed_id = options['resolve_completed_as_cancelled']
        reason = options['reason'].strip()
        if reviewed_id is not None and not reason:
            raise CommandError('--reason is required for an explicitly reviewed assignment.')
        resolved = False
        returning_states = {'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}
        terminal = Q(booking__status__in=TERMINAL_BOOKING_STATUSES) & ~Q(booking__status='Completed', status__in=returning_states)
        stale = Q(status__in=['REQUESTED', 'ACCEPTED'], booking__end_date__lte=timezone.now())
        returned = Q(booking__equipment_returned_at__isnull=False)
        invalid_unstarted = Q(status__in=['REQUESTED', 'ACCEPTED']) & ~Q(booking__status__in=['Approved', 'Awaiting Dispatch'])
        pairs = list(OperatorJobAssignment.objects.using(db).filter(
            terminal | stale | returned | invalid_unstarted, status__in=ACTIVE_ASSIGNMENT_STATUSES,
        ).order_by('booking_id', 'pk').values_list('booking_id', 'pk'))
        changed = 0
        for booking_id, assignment_id in pairs:
            with transaction.atomic(using=db):
                booking = Booking.objects.using(db).select_for_update().get(pk=booking_id)
                assignment = OperatorJobAssignment.objects.using(db).select_for_update().get(pk=assignment_id)
                if assignment.status not in ACTIVE_ASSIGNMENT_STATUSES:
                    continue
                active_return = booking.status == 'Completed' and assignment.status in returning_states
                terminal_mismatch = booking.status in TERMINAL_BOOKING_STATUSES and not active_return
                stale_unstarted = assignment.status in {'REQUESTED', 'ACCEPTED'} and booking.end_date <= timezone.now()
                returned_mismatch = bool(booking.equipment_returned_at)
                invalid_unstarted = assignment.status in {'REQUESTED', 'ACCEPTED'} and booking.status not in {'Approved', 'Awaiting Dispatch'}
                if not (terminal_mismatch or stale_unstarted or returned_mismatch or invalid_unstarted):
                    continue
                explicit_resolution = reviewed_id == assignment.pk and booking.status in {'Completed', 'Closed'} and not active_return
                safe_cancel = (booking.status in {'Cancelled', 'Rejected'}
                               and assignment.status in {'REQUESTED', 'ACCEPTED'}
                               and not assignment.owner_handover_confirmed_at
                               and not assignment.machine_collected_at)
                action = 'reviewed-cancel' if explicit_resolution else (('cancel' if apply else 'would-cancel') if safe_cancel else 'manual-review')
                self.stdout.write(f'booking={booking.pk} booking_status={booking.status} assignment={assignment.pk} assignment_status={assignment.status} action={action}')
                if (apply and safe_cancel) or explicit_resolution:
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
                    _release_operator_availability(profile)
                    changed += 1
        if reviewed_id is not None and not resolved:
            raise CommandError('Requested assignment is not an active mismatch on a Completed/Closed booking; no explicit resolution was made.')
        self.stdout.write(f'Candidates={len(pairs)} changed={changed}; other mismatches require manual review. Mode={"apply-cancelled" if apply else "dry-run"}.')
