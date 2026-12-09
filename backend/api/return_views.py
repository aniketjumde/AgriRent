"""Owner confirmation of physical equipment return; independent of payment state."""
from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .models import Booking, Notification
from .serializers import BookingSerializer


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def confirm_equipment_return(request, pk):
    with transaction.atomic():
        booking = Booking.objects.select_for_update(of=('self',)).select_related('equipment', 'farmer', 'operator_assigned').filter(pk=pk).first()
        if not booking:
            return Response({'error': 'Booking not found.'}, status=status.HTTP_404_NOT_FOUND)
        if request.user.role != 'Owner' or request.user.id != booking.equipment.owner_id:
            return Response({'error': 'Only the equipment owner may confirm return.'}, status=status.HTTP_403_FORBIDDEN)
        if booking.status not in {'Completed', 'Closed'}:
            return Response({'error': 'Work must be completed before confirming return.'}, status=status.HTTP_409_CONFLICT)
        if not booking.equipment_returned_at:
            booking.equipment_returned_at = timezone.now()
            booking.save(update_fields=['equipment_returned_at'])
            Notification.objects.create(user=booking.farmer, content=f'Equipment return confirmed for Booking #{booking.pk}.')
            if booking.operator_assigned_id:
                Notification.objects.create(user=booking.operator_assigned, content=f'Equipment return confirmed for Booking #{booking.pk}.')
        return Response(BookingSerializer(booking, context={'request': request}).data)
