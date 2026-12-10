from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError, PermissionDenied

from .models import Booking, Notification, OperatorJobAssignment, PaymentTransaction, JobStatusHistory, BookingStatusEvent


ACTIVE_BOOKING_STATUSES = ('Pending', 'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress')
TERMINAL_BOOKING_STATUSES = ('Completed', 'Closed', 'Cancelled', 'Rejected')
ACTIVE_ASSIGNMENT_STATUSES = (
    'REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
    'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS',
    'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN',
)
ALLOWED_STATUS_TRANSITIONS = {
    'Pending': ['Approved', 'Rejected', 'Cancelled'],
    'Approved': ['Awaiting Dispatch', 'In Transit', 'Cancelled', 'Rejected'],
    'Awaiting Dispatch': ['In Transit', 'Cancelled'],
    'In Transit': ['Arrived', 'Cancelled'],
    'Arrived': ['In Progress', 'Cancelled'],
    'In Progress': ['Completed'],
    'Completed': ['Closed'],
    'Closed': [],
    'Rejected': [],
    'Cancelled': [],
}


class BookingTransitionError(ValidationError):
    """A booking transition is structurally invalid or lacks required evidence."""


def resolve_booking_escrow_status(booking, *, completed=False):
    """Return no escrow state: provider payment/refund states live on PaymentTransaction."""
    return 'N/A'


def _has_verified_capture(booking):
    from .booking_eligibility import verified_capture
    return verified_capture(booking)


def _has_active_assignment(booking):
    return booking.operator_assignments.filter(status__in=ACTIVE_ASSIGNMENT_STATUSES).exists()


def _actor_is_operator(booking, actor_user):
    if booking.operator_assigned_id == actor_user.id:
        return True
    profile = getattr(actor_user, 'operator_profile', None)
    return bool(profile and booking.operator_assignments.filter(
        operator=profile,
        status__in=ACTIVE_ASSIGNMENT_STATUSES,
    ).exists())


PHYSICAL_ASSIGNMENT_STATUSES = (
    'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
    'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED',
    'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN',
)


def operator_work_status(profile):
    """Derive presence from live work; future offers are not physical work."""
    now = timezone.now()
    returning = Q(booking__status='Completed', status__in=('WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'))
    jobs = profile.job_assignments.filter(
        ~Q(booking__status__in=TERMINAL_BOOKING_STATUSES) | returning,
        booking__equipment_returned_at__isnull=True,
    )
    busy = jobs.filter(Q(status__in=PHYSICAL_ASSIGNMENT_STATUSES) |
                       Q(status='ACCEPTED', booking__status__in=('Approved', 'Awaiting Dispatch'),
                         booking__start_date__lte=now, booking__end_date__gt=now)).exists()
    return 'On Job' if busy else ('Available' if profile.is_online and profile.is_available else 'Offline')


def _release_operator_availability(profile):
    # is_available is the operator's preference, not a replacement for schedule checks.
    profile.current_work_status = operator_work_status(profile)
    profile.save(update_fields=['current_work_status', 'updated_at'])


def record_booking_status_event(booking, previous_status, new_status, actor=None):
    """Record the actual actor, or System for automated transitions, in the same transaction."""
    return BookingStatusEvent.objects.create(
        booking=booking, previous_status=previous_status, new_status=new_status,
        actor=actor, actor_name=actor.username if actor else '', actor_role=actor.role if actor else 'System',
    )


def notify_parties(booking, new_status, actor_user, *, reason=''):
    messages = {
        'Approved': f"Booking #{booking.id} for {booking.equipment.title} was approved by the owner.",
        'Rejected': f"Booking #{booking.id} for {booking.equipment.title} was rejected by the owner.",
        'Cancelled': f"Booking #{booking.id} was cancelled. Payment/refund status: {booking.payment_status}.",
        'Awaiting Dispatch': f"Booking #{booking.id} is awaiting operator dispatch/acceptance.",
        'In Transit': f"Booking #{booking.id} and {booking.equipment.title} are in transit to the farm.",
        'Arrived': f"Booking #{booking.id} has arrived at the farm destination.",
        'In Progress': f"Field service started for Booking #{booking.id}.",
        'Completed': f"Field service for Booking #{booking.id} is complete. Payment remains {booking.payment_status}; settlement is not inferred.",
        'Closed': f"Booking #{booking.id} was closed by the Farmer/Owner.",
    }
    content = messages.get(new_status, f"Booking #{booking.id} status changed to {new_status}.")
    if reason:
        content += f" Reason: {reason[:200]}"
    recipients = {booking.farmer, booking.equipment.owner}
    if booking.operator_assigned_id:
        recipients.add(booking.operator_assigned)
    for recipient in recipients:
        if recipient and recipient.pk != actor_user.pk:
            Notification.objects.create(user=recipient, content=content)


def transition_booking_status(booking, new_status, actor_user, reason=''):
    """Lock and apply one authorized booking transition and its local side effects."""
    if not isinstance(new_status, str) or not new_status:
        raise BookingTransitionError('Field status is required.')

    with transaction.atomic():
        locked = Booking.objects.select_for_update(of=('self',)).select_related(
            'equipment', 'equipment__owner', 'farmer', 'operator_assigned', 'selected_operator_profile'
        ).get(pk=booking.pk)
        owner = locked.equipment.owner_id == actor_user.id
        farmer = locked.farmer_id == actor_user.id
        operator = _actor_is_operator(locked, actor_user)
        admin = actor_user.role == 'Admin'

        if new_status in {'In Progress', 'Completed', 'Closed'} and _has_active_assignment(locked):
            raise BookingTransitionError('Active operator assignments must progress through the operator workflow before this booking transition.')
        if new_status in {'Approved', 'Rejected'} and not (owner or admin):
            raise PermissionDenied('Only the equipment owner or Admin can approve/reject bookings.')
        if new_status in {'Approved', 'Rejected'} and locked.payment_before_approval:
            if not locked.booking_submitted_at or not _has_verified_capture(locked):
                raise BookingTransitionError('The booking must be paid before owner review.')
            if not locked.owner_approval_deadline or locked.owner_approval_deadline <= timezone.now():
                raise BookingTransitionError('The owner approval deadline has expired; cancellation and refund are required.')
        if new_status == 'Cancelled':
            if not (farmer or owner or admin):
                raise PermissionDenied('Only the Farmer, equipment Owner, or Admin can cancel this booking.')
            if locked.status in {'In Progress', 'Completed', 'Closed'}:
                raise BookingTransitionError('A booking cannot be cancelled after field service has started.')
            if locked.status in {'In Transit', 'Arrived'} and not locked.equipment_returned_at:
                raise BookingTransitionError('The machine has left pickup; arrange a safe return before cancelling.')
            if not locked.equipment_returned_at and locked.operator_assignments.filter(status__in=ACTIVE_ASSIGNMENT_STATUSES, owner_handover_confirmed_at__isnull=False).exists():
                raise BookingTransitionError('Handover has been confirmed; arrange a safe return before cancelling.')
        elif new_status == 'Awaiting Dispatch':
            raise PermissionDenied('Awaiting Dispatch is set by the dispatch workflow, not by a direct status request.')
        elif new_status in {'In Transit', 'Arrived'}:
            if locked.equipment_returned_at:
                raise BookingTransitionError('The machinery has already been returned; cancel this booking instead.')
            if locked.requires_operator:
                raise PermissionDenied('Operator-assisted delivery milestones must be updated through the assigned Operator job.')
            if not (owner or admin):
                raise PermissionDenied('Only the equipment Owner or Admin can update equipment-only delivery status.')
            if new_status == 'In Transit':
                from .booking_eligibility import travel_reason
                reason = travel_reason(locked)
                if reason:
                    raise BookingTransitionError(reason)
                from .reservation_rules import outstanding_machinery
                if outstanding_machinery(locked.equipment).exclude(pk=locked.pk).exists():
                    raise BookingTransitionError('Another booking has not yet returned this machine.')
        elif new_status == 'In Progress':
            if locked.requires_operator:
                if not (operator or admin):
                    raise PermissionDenied('Only the assigned Operator can start an operator-required service.')
                if not locked.operator_assignments.filter(status='IN_PROGRESS').exists():
                    raise BookingTransitionError('The operator assignment must be at IN_PROGRESS before service starts.')
            elif not (owner or farmer or admin):
                raise PermissionDenied('Only the booking Farmer, equipment Owner, or Admin can start service.')
            from .booking_eligibility import start_reason
            reason = start_reason(locked)
            if reason:
                raise BookingTransitionError(reason)
        elif new_status == 'Completed':
            if locked.requires_operator:
                if not (operator or admin):
                    raise PermissionDenied('Only the assigned Operator can complete an operator-required service.')
                if not locked.operator_assignments.filter(status='COMPLETED').exists():
                    raise BookingTransitionError('The operator assignment must be COMPLETED before the booking can complete.')
            elif not (owner or farmer or admin):
                raise PermissionDenied('Only the booking Farmer, equipment Owner, or Admin can complete service.')
            if locked.status != 'In Progress':
                raise BookingTransitionError('Service must be in progress before it can be completed.')
        elif new_status == 'Closed':
            if not (farmer or owner or admin):
                raise PermissionDenied('Only the Farmer, equipment Owner, or Admin can close a completed booking.')
            if locked.payment_before_approval and not locked.service_verified_at:
                raise BookingTransitionError('The farmer must verify service before closing.')
            if locked.requires_return_confirmation and not locked.equipment_returned_at:
                raise BookingTransitionError('Equipment return must be confirmed by the owner before closing.')
            if locked.requires_return_confirmation and not _has_verified_capture(locked):
                raise BookingTransitionError('A verified captured payment is required before closing.')

        current_status = locked.status
        allowed_next = ALLOWED_STATUS_TRANSITIONS.get(current_status, [])
        if new_status not in allowed_next:
            raise BookingTransitionError(
                f"Invalid transition from '{current_status}' to '{new_status}'. Permitted: {allowed_next}"
            )
        if locked.requires_operator and new_status in {'In Transit', 'Arrived'}:
            if not locked.operator_assignments.filter(status__in=ACTIVE_ASSIGNMENT_STATUSES).exists():
                raise BookingTransitionError('An active operator assignment is required for this delivery milestone.')

        now = timezone.now()
        audit = f" [Status Transition] {current_status} -> {new_status} at {now.isoformat()} by {actor_user.username} ({actor_user.role})"
        if reason:
            audit += f" | Reason: {str(reason)[:500]}"
        locked.notes = ((locked.notes or '') + audit)[-12000:]
        locked.status = new_status
        if new_status == 'In Progress':
            locked.work_started_at = now
        elif new_status == 'Completed':
            locked.work_completed_at = now
        locked.escrow_status = resolve_booking_escrow_status(locked, completed=new_status in {'Completed', 'Closed'})
        locked.save(update_fields=['status', 'notes', 'escrow_status', 'work_started_at', 'work_completed_at'])
        record_booking_status_event(locked, current_status, new_status, actor_user)

        if new_status in {'Rejected', 'Cancelled'}:
            PaymentTransaction.objects.filter(booking=locked, status='Pending').update(
                status='Cancelled',
                error_code='BOOKING_CLOSED_BEFORE_PAYMENT',
                error_description='The booking was closed before payment was confirmed.',
                updated_at=now,
            )
            for assignment in locked.operator_assignments.select_for_update().filter(status__in=ACTIVE_ASSIGNMENT_STATUSES):
                old_assignment_status = assignment.status
                assignment.status = 'CANCELLED'
                assignment.cancelled_at = now
                assignment.status_notes = f"Booking {new_status.lower()} by {actor_user.username}."
                assignment.save(update_fields=['status', 'cancelled_at', 'status_notes'])
                JobStatusHistory.objects.create(
                    assignment=assignment,
                    from_status=old_assignment_status,
                    to_status='CANCELLED', actor=actor_user, actor_name=actor_user.username, actor_role=actor_user.role,
                    note=assignment.status_notes,
                )
                _release_operator_availability(assignment.operator)
            locked.escrow_status = resolve_booking_escrow_status(locked)
            locked.save(update_fields=['escrow_status'])

        notify_parties(locked, new_status, actor_user, reason=reason)
        return locked


ASSIGNMENT_BOOKING_STATUS = {
    'ACCEPTED': 'Awaiting Dispatch',
    'TRAVELLING_TO_PICKUP': 'Awaiting Dispatch',
    'ARRIVED_AT_PICKUP': 'Awaiting Dispatch',
    'MACHINE_COLLECTED': 'In Transit',
    'TRAVELLING_TO_FARM': 'In Transit',
    'ARRIVED_AT_FARM': 'Arrived',
    'IN_PROGRESS': 'In Progress',
    'WORK_COMPLETED': 'Completed',
    'COMPLETED': 'Completed',
    'CANCELLED': 'Cancelled',
}


def sync_booking_status_from_assignment(assignment, target_status, actor_user):
    """Map an operator job milestone into its single canonical Booking lifecycle."""
    booking = Booking.objects.select_for_update(of=('self',)).select_related('equipment', 'equipment__owner', 'farmer').get(
        pk=assignment.booking_id
    )
    if booking.status in TERMINAL_BOOKING_STATUSES and not (booking.status == 'Completed' and target_status in {'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}):
        raise BookingTransitionError(f'Booking is {booking.status}; operator milestones cannot advance a terminal booking. Reconciliation may be required.')
    next_status = ASSIGNMENT_BOOKING_STATUS.get(target_status)
    if not next_status or next_status == booking.status:
        return booking
    if next_status not in ALLOWED_STATUS_TRANSITIONS.get(booking.status, []):
        raise BookingTransitionError(
            f"Operator milestone {target_status} cannot transition booking from '{booking.status}' to '{next_status}'."
        )
    if next_status == 'In Progress':
        from .booking_eligibility import verified_capture
        if not verified_capture(booking):
            raise BookingTransitionError('A verified captured payment is required before service can start.')
        now = timezone.now()
        if booking.start_date >= booking.end_date or not booking.start_date <= now < booking.end_date:
            raise BookingTransitionError('Service can start only during the booked time window.')
    if next_status == 'Completed' and not _has_verified_capture(booking):
        raise BookingTransitionError('A verified captured payment is required before service can complete.')
    old_status = booking.status
    booking.status = next_status
    if next_status == 'In Progress':
        booking.work_started_at = assignment.work_started_at
    elif next_status == 'Completed':
        booking.work_completed_at = assignment.completed_at
    booking.escrow_status = resolve_booking_escrow_status(booking, completed=next_status in {'Completed', 'Closed'})
    audit = f" [Status Transition] {old_status} -> {next_status} at {timezone.now().isoformat()} by {actor_user.username} ({actor_user.role})"
    booking.notes = ((booking.notes or '') + audit)[-12000:]
    booking.save(update_fields=['status', 'escrow_status', 'notes', 'work_started_at', 'work_completed_at'])
    record_booking_status_event(booking, old_status, next_status, actor_user)
    notify_parties(booking, next_status, actor_user)
    return booking
