"""Owner confirmation of physical equipment return; independent of payment state."""
from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .models import Booking, Notification, JobStatusHistory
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
        handover_at_pickup = booking.status == 'Awaiting Dispatch' and booking.operator_assignments.filter(
            status='ARRIVED_AT_PICKUP', owner_handover_confirmed_at__isnull=False
        ).exists()
        if not handover_at_pickup and booking.status not in {'In Transit', 'Arrived', 'Completed', 'Closed'}:
            return Response({'error': 'Return may be confirmed after the machine has left pickup or after work is complete.'}, status=status.HTTP_409_CONFLICT)
        # New operator-assisted work retains the assignment until the operator
        # reports arrival back at the original pickup point. Legacy COMPLETED
        # assignments remain compatible and are not rewritten retrospectively.
        returning = booking.operator_assignments.select_for_update().filter(
            status__in=['WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN']).first()
        if returning and returning.status != 'ARRIVED_AT_RETURN':
            return Response({'error': 'The operator must arrive at the machinery pickup location before return can be confirmed.'}, status=status.HTTP_409_CONFLICT)
        if returning and not booking.equipment_returned_at:
            returning.status = 'COMPLETED'
            returning.save(update_fields=['status'])
            JobStatusHistory.objects.create(assignment=returning, from_status='ARRIVED_AT_RETURN', to_status='COMPLETED',
                actor=request.user, actor_name=request.user.username, actor_role=request.user.role,
                note='Owner confirmed machinery return.')
            from .workflow_service import _release_operator_availability
            from .models import OperatorProfile
            profile = OperatorProfile.objects.select_for_update().get(pk=returning.operator_id)
            profile.total_jobs_completed += 1
            profile.save(update_fields=['total_jobs_completed', 'updated_at'])
            _release_operator_availability(profile)
            from .operator_views import _retry_on_operator_change
            transaction.on_commit(_retry_on_operator_change)
        if not booking.equipment_returned_at:
            booking.equipment_returned_at = timezone.now()
            booking.save(update_fields=['equipment_returned_at'])
            Notification.objects.create(user=booking.farmer, content=f'Equipment return confirmed for Booking #{booking.pk}.')
            if booking.operator_assigned_id:
                Notification.objects.create(user=booking.operator_assigned, content=f'Equipment return confirmed for Booking #{booking.pk}.')
        from .prepaid_views import close_prepaid_if_ready
        close_prepaid_if_ready(booking)
        return Response(BookingSerializer(booking, context={'request': request}).data)
