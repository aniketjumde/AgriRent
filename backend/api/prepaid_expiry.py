"""Sweep expired prepaid holds; invoked by a scheduler, not a web request."""
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from .models import Booking, PaymentTransaction, Notification
from .booking_eligibility import verified_capture
from .workflow_service import record_booking_status_event


def expire_prepaid_bookings(*, limit=100):
    now = timezone.now()
    candidates = list(Booking.objects.filter(payment_before_approval=True, status='Pending').filter(
        (Q(payment_status='Captured') & Q(owner_approval_deadline__lte=now)) | (~Q(payment_status='Captured') & Q(payment_hold_expires_at__lte=now))
    ).order_by('id').values_list('id', flat=True)[:limit])
    expired = 0
    for pk in candidates:
        with transaction.atomic():
            booking = Booking.objects.select_for_update(of=('self',)).select_related('farmer', 'equipment').get(pk=pk)
            if booking.status != 'Pending':
                continue
            captured = verified_capture(booking)
            deadline = booking.owner_approval_deadline if captured else booking.payment_hold_expires_at
            if not deadline or deadline > timezone.now():
                continue
            booking.status = 'Cancelled'
            booking.prepayment_expired = True
            booking.save(update_fields=['status', 'prepayment_expired'])
            record_booking_status_event(booking, 'Pending', 'Cancelled')
            PaymentTransaction.objects.filter(booking=booking, status='Pending').update(
                status='Cancelled', error_code='BOOKING_EXPIRED',
                error_description='Reservation or owner approval timed out.', updated_at=timezone.now())
            Notification.objects.create(user=booking.farmer, content=f'Booking #{pk} expired; any captured payment requires refund.')
            expired += 1
    # Refund separately after committing cancellation. Retry safely via existing
    # provider reconciliation rules; pending/ambiguous refunds are never reissued.
    refund_ids = list(Booking.objects.filter(payment_before_approval=True, prepayment_expired=True,
        status='Cancelled', payment_status='Captured').values_list('id', flat=True)[:limit])
    from .payment_views import refund_cancelled_booking
    for pk in refund_ids:
        booking = Booking.objects.select_related('farmer').get(pk=pk)
        refund_cancelled_booking(pk, booking.farmer, 'Booking approval or payment hold expired')
    return expired, len(refund_ids)
