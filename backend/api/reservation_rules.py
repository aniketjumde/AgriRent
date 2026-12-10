"""Canonical machinery schedule rules. Intervals are half-open and buffered.

A machine out beyond its planned end has no reliable return time: future
availability remains blocked until confirmed return, rather than guessed.
"""
from datetime import timedelta
from django.conf import settings
from django.db.models import Q
from django.utils import timezone
from .models import Booking

ACTIVE = ('Pending', 'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress')
OUT = ('In Transit', 'Arrived', 'In Progress')


def buffer_delta():
    return timedelta(minutes=max(0, getattr(settings, 'EQUIPMENT_TRANSPORT_BUFFER_MINUTES', 30)))


def live_reservations(equipment):
    now = timezone.now()
    expired_unpaid = (Q(status='Pending', payment_before_approval=True, payment_hold_expires_at__lte=now)
                      & ~Q(payment_status='Captured'))
    expired_review = Q(status='Pending', payment_before_approval=True, payment_status='Captured', owner_approval_deadline__lte=now)
    return Booking.objects.filter(equipment=equipment).exclude(expired_unpaid | expired_review)


def outstanding_machinery(equipment):
    return Booking.objects.filter(
        Q(status__in=OUT, equipment_returned_at__isnull=True)
        | Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True),
        equipment=equipment,
    )


def conflicting_reservations(equipment, start, end):
    now = timezone.now()
    buffer = buffer_delta()
    # Before planned return, the machine is reserved only through its scheduled
    # end; overdue physical possession has no safe estimated release time.
    overlap = (Q(status__in=ACTIVE, start_date__lt=end + buffer, end_date__gt=start - buffer)
               & ~Q(status__in=OUT, equipment_returned_at__isnull=False))
    completed_unreturned = Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True,
                             start_date__lt=end + buffer, end_date__gt=start - buffer)
    physical = (Q(status__in=OUT, equipment_returned_at__isnull=True) |
                Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True)) & Q(end_date__gt=max(now, start - buffer))
    overdue = (Q(status__in=OUT, equipment_returned_at__isnull=True) |
               Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True)) & Q(end_date__lte=now)
    return live_reservations(equipment).filter(overlap | completed_unreturned | physical | overdue)


def availability(equipment, start, end):
    if not equipment.is_available:
        return 'Under Maintenance'
    conflicts = list(conflicting_reservations(equipment, start, end).only(
        'status', 'end_date', 'equipment_returned_at', 'requires_return_confirmation'))
    now = timezone.now()
    if any(b.equipment_returned_at is None and (
        (b.status == 'Completed' and b.requires_return_confirmation) or
        (b.status in OUT and b.end_date <= now)) for b in conflicts):
        return 'Awaiting Return'
    if any(b.status in OUT and b.equipment_returned_at is None for b in conflicts):
        return 'In Use'
    return 'Busy' if conflicts else 'Available'



def next_available(equipment, start, end):
    if not equipment.is_available:
        return None
    duration = end - start
    cursor = start
    # Monotonic jumps to the end of conflicts, bounded to avoid unbounded work.
    for _ in range(500):
        conflicts = list(conflicting_reservations(equipment, cursor, cursor + duration).order_by('end_date'))
        if not conflicts:
            return cursor
        now = timezone.now()
        if any(b.end_date <= now and not b.equipment_returned_at and
               (b.status in OUT or (b.status == 'Completed' and b.requires_return_confirmation)) for b in conflicts):
            return None
        next_cursor = max(b.end_date for b in conflicts) + buffer_delta()
        if next_cursor <= cursor:
            return None
        cursor = next_cursor
    return None
