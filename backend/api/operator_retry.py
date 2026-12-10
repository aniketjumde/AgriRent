"""Bounded scheduled recovery for expired offers and operatorless bookings."""
from django.db.models import F
from django.utils import timezone
from .models import Booking, OperatorJobAssignment
from .operator_views import OP_ACTIVE_ASSIGNMENT_STATES, _expire_assignment_and_redispatch, dispatch_booking_to_matching_operators


def retry_waiting_operator_bookings(*, limit=100):
    ids = list(Booking.objects.filter(requires_operator=True, operator_assigned__isnull=True,
        status__in=('Approved', 'Awaiting Dispatch'), start_date__gt=timezone.now()).exclude(
        operator_assignments__status__in=OP_ACTIVE_ASSIGNMENT_STATES).order_by(
        F('operator_last_attempt_at').asc(nulls_first=True), 'start_date', 'pk').values_list('pk', flat=True)[:limit])
    dispatched = 0
    for pk in ids:
        booking = Booking.objects.filter(pk=pk).first()
        if booking and dispatch_booking_to_matching_operators(booking):
            dispatched += 1
    return len(ids), dispatched


def process_operator_dispatch(*, limit=100):
    expired_ids = list(OperatorJobAssignment.objects.filter(status='REQUESTED', expires_at__lte=timezone.now(),
        booking__status__in=('Approved', 'Awaiting Dispatch', 'Cancelled', 'Rejected')).order_by('expires_at', 'pk').values_list('pk', flat=True)[:limit])
    expired = sum(bool(_expire_assignment_and_redispatch(pk)) for pk in expired_ids)
    attempted, dispatched = retry_waiting_operator_bookings(limit=limit)
    return expired, attempted, dispatched
