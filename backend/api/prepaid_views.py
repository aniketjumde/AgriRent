"""Farmer verification and closure for prepaid bookings."""
from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .models import Booking, Notification
from .serializers import BookingSerializer
from .booking_eligibility import verified_capture
from .workflow_service import record_booking_status_event


def close_prepaid_if_ready(booking):
    # Caller must hold the booking lock; no payment or return is inferred.
    if (booking.payment_before_approval and booking.status == 'Completed'
            and booking.service_verified_at and booking.equipment_returned_at and verified_capture(booking)):
        booking.status = 'Closed'
        booking.save(update_fields=['status'])
        record_booking_status_event(booking, 'Completed', 'Closed')
        for recipient in (booking.farmer, booking.equipment.owner, booking.operator_assigned):
            if recipient:
                Notification.objects.create(user=recipient, content=f'Booking #{booking.id} closed after verification, payment and return.')
        return True
    return False


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def verify_service(request, pk):
    with transaction.atomic():
        booking = Booking.objects.select_for_update(of=('self',)).select_related('equipment', 'farmer', 'operator_assigned').filter(pk=pk).first()
        if not booking:
            return Response({'error': 'Booking not found.'}, status=status.HTTP_404_NOT_FOUND)
        if request.user.role != 'Farmer' or request.user.id != booking.farmer_id:
            return Response({'error': 'Only the booking farmer can verify service.'}, status=status.HTTP_403_FORBIDDEN)
        if booking.payment_before_approval and booking.status == 'Closed' and booking.service_verified_at:
            return Response(BookingSerializer(booking, context={'request': request}).data)
        if not booking.payment_before_approval or booking.status != 'Completed':
            return Response({'error': 'Service must be completed before verification.'}, status=status.HTTP_409_CONFLICT)
        if not booking.service_verified_at:
            booking.service_verified_at = timezone.now()
            booking.save(update_fields=['service_verified_at'])
            Notification.objects.create(user=booking.equipment.owner, content=f'Farmer verified service for Booking #{booking.id}.')
        close_prepaid_if_ready(booking)
        return Response(BookingSerializer(booking, context={'request': request}).data)
