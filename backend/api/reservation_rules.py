"""Shared machinery reservation conflict rules.

A dispatched machine is unavailable until return, even if the planned end has
passed. Legacy completed records without return tracking are not reinterpreted.
"""
from django.db.models import Q
from .models import Booking

ACTIVE = ('Pending', 'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress')


def outstanding_machinery(equipment):
    return Booking.objects.filter(
        Q(status__in=('In Transit', 'Arrived', 'In Progress'), equipment_returned_at__isnull=True)
        | Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True),
        equipment=equipment,
    )


def conflicting_reservations(equipment, start, end):
    overlap = Q(status__in=ACTIVE, start_date__lt=end, end_date__gt=start)
    physically_out = Q(status__in=('In Transit', 'Arrived', 'In Progress'), equipment_returned_at__isnull=True)
    return_due = Q(status='Completed', requires_return_confirmation=True, equipment_returned_at__isnull=True)
    return Booking.objects.filter(overlap | physically_out | return_due, equipment=equipment)
