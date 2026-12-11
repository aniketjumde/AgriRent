import math
from datetime import datetime
from decimal import Decimal
from django.utils import timezone
from django.conf import settings
import logging
from django.db import transaction
from django.db.models import Sum, Count, Q, Case, When, IntegerField
from rest_framework import status, permissions
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import (
    User, Equipment, Booking, Notification,
    OperatorProfile, OperatorJobAssignment, JobStatusHistory, PaymentTransaction
)
from .serializers import (
    OperatorProfileSerializer, OperatorJobAssignmentSerializer, JobStatusHistorySerializer
)
from .workflow_service import (
    resolve_booking_escrow_status, sync_booking_status_from_assignment,
    BookingTransitionError, _release_operator_availability, TERMINAL_BOOKING_STATUSES,
    operator_work_status, PHYSICAL_ASSIGNMENT_STATUSES,
)
from .booking_services import BookingWorkflowError, parse_bool
from ai.job_matcher import rank_matching_operators_for_booking, haversine_distance, operator_eligible, schedule_conflicts, location_is_fresh, category_supported

logger = logging.getLogger(__name__)

def _retry_on_operator_change():
    try:
        from .operator_retry import retry_waiting_operator_bookings
        retry_waiting_operator_bookings(limit=50)
    except Exception:
        logger.exception('Automatic operator retry failed; scheduled retry can recover')



# --- OPERATOR PROFILE & VERIFICATION VIEWS ---

class OperatorProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        if user.role != 'Operator':
            return Response({"error": "Only Operator accounts can access an operator profile."}, status=status.HTTP_403_FORBIDDEN)
        profile, created = OperatorProfile.objects.get_or_create(
            user=user,
            defaults={
                'full_name': user.get_full_name() or user.username.capitalize(),
                'phone': user.phone_number or '',
                'skills': [],
                'supported_machinery': [],
                'verification_status': 'Verified' if user.role == 'Admin' else 'Pending'
            }
        )
        serializer = OperatorProfileSerializer(profile)
        return Response(serializer.data)

    def put(self, request):
        user = request.user
        if not hasattr(request.data, 'keys'):
            return Response({"error": "Operator profile body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
        if user.role != 'Operator':
            return Response({"error": "Only Operator accounts can update an operator profile."}, status=status.HTTP_403_FORBIDDEN)
        profile, _ = OperatorProfile.objects.get_or_create(user=user)
        
        # Only allow self-service profile fields. Presence/availability and GPS are
        # controlled by the validated availability endpoint; verification is Admin-only.
        updatable = {
            'full_name', 'photo_url', 'phone', 'experience_years', 'skills', 'supported_machinery',
            'service_area', 'service_radius_km', 'working_hours', 'license_number',
            'document_url', 'hourly_compensation_rate'
        }
        forbidden = {
            'verification_status', 'verification_notes', 'total_jobs_completed', 'is_online',
            'is_available', 'current_work_status', 'current_latitude', 'current_longitude'
        }
        if forbidden.intersection(request.data.keys()):
            return Response({"error": "Verification, availability, and performance fields cannot be changed here."}, status=status.HTTP_400_BAD_REQUEST)
        data = {key: request.data[key] for key in updatable if key in request.data}
        if not data:
            return Response({"error": "No supported profile fields were supplied."}, status=status.HTTP_400_BAD_REQUEST)

        if 'service_radius_km' in data:
            try:
                radius = float(data['service_radius_km'])
            except (TypeError, ValueError):
                return Response({"error": "service_radius_km must be numeric."}, status=status.HTTP_400_BAD_REQUEST)
            if not 0.1 <= radius <= 500:
                return Response({"error": "service_radius_km must be between 0.1 and 500 km."}, status=status.HTTP_400_BAD_REQUEST)
        serializer = OperatorProfileSerializer(profile, data=data, partial=True)
        if serializer.is_valid():
            serializer.save()
            _retry_on_operator_change()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


@api_view(['PATCH', 'POST'])
@permission_classes([permissions.IsAuthenticated])
@transaction.atomic
def update_operator_availability_view(request):
    """Update the authenticated Operator's discoverability and validated GPS position."""
    if not hasattr(request.data, 'keys'):
        return Response({"error": "Availability body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    if request.user.role != 'Operator':
        return Response({"error": "Only Operator accounts can change operator availability."}, status=status.HTTP_403_FORBIDDEN)
    profile, _ = OperatorProfile.objects.get_or_create(user=request.user)
    profile = OperatorProfile.objects.select_for_update().select_related('user').get(pk=profile.pk)
    try:
        if 'is_online' in request.data:
            profile.is_online = parse_bool(request.data['is_online'], 'is_online')
            if not profile.is_online:
                profile.current_work_status = 'On Job' if profile.job_assignments.filter(status__in=OP_ACTIVE_ASSIGNMENT_STATES).exists() else 'Offline'
            elif profile.current_work_status == 'Offline':
                profile.current_work_status = 'Available'
        if 'is_available' in request.data:
            profile.is_available = parse_bool(request.data['is_available'], 'is_available')
        if not profile.is_online:
            profile.is_available = False
        coordinates_supplied = 'current_latitude' in request.data or 'current_longitude' in request.data
        if coordinates_supplied:
            if 'current_latitude' not in request.data or 'current_longitude' not in request.data:
                return Response({"error": "Both current_latitude and current_longitude are required."}, status=status.HTTP_400_BAD_REQUEST)
            latitude, longitude = float(request.data['current_latitude']), float(request.data['current_longitude'])
            if not (math.isfinite(latitude) and math.isfinite(longitude) and -90 <= latitude <= 90 and -180 <= longitude <= 180):
                return Response({"error": "Operator coordinates are out of range."}, status=status.HTTP_400_BAD_REQUEST)
            profile.current_latitude = latitude
            profile.current_longitude = longitude
            profile.location_updated_at = timezone.now()
        if 'is_online' in request.data and profile.is_online and not coordinates_supplied:
            return Response({"error": "A fresh latitude and longitude are required when going online."}, status=status.HTTP_400_BAD_REQUEST)
    except (ValueError, TypeError, BookingWorkflowError) as exc:
        detail = exc.detail if isinstance(exc, BookingWorkflowError) else str(exc)
        return Response({"error": str(detail)}, status=status.HTTP_400_BAD_REQUEST)
    profile.save()
    _release_operator_availability(profile)
    if coordinates_supplied and profile.verification_status == 'Verified' and profile.user.is_active:
        transaction.on_commit(_retry_on_operator_change)
    return Response(OperatorProfileSerializer(profile).data)


@api_view(['GET'])
@permission_classes([permissions.IsAuthenticated])
def list_nearby_online_operators_view(request):
    """Return approximate, privacy-minimized operator discovery data to booking roles."""
    if request.user.role not in {'Farmer', 'Owner', 'Admin'}:
        return Response({"error": "Only Farmers, Owners, or Admins can search operators."}, status=status.HTTP_403_FORBIDDEN)
    if 'latitude' not in request.query_params or 'longitude' not in request.query_params:
        return Response({"error": "latitude and longitude are required; no default location is assumed."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        lat = float(request.query_params['latitude'])
        lng = float(request.query_params['longitude'])
        radius = float(request.query_params.get('radius', 50))
    except (TypeError, ValueError):
        return Response({"error": "latitude, longitude, and radius must be valid numbers."}, status=status.HTTP_400_BAD_REQUEST)
    if not (-90 <= lat <= 90 and -180 <= lng <= 180 and 0 <= radius <= 500):
        return Response({"error": "Coordinates or radius are out of range."}, status=status.HTTP_400_BAD_REQUEST)
    machinery_type = request.query_params.get('category')
    operators = OperatorProfile.objects.select_related('user').filter(
        verification_status='Verified', is_online=True, is_available=True,
        current_latitude__isnull=False, current_longitude__isnull=False,
        user__is_active=True, user__role='Operator',
    )
    results = []
    for profile in operators:
        if not location_is_fresh(profile):
            continue
        if machinery_type and not category_supported(profile, machinery_type):
            continue
        distance = haversine_distance(lat, lng, profile.current_latitude, profile.current_longitude)
        if distance <= min(radius, profile.service_radius_km):
            results.append({
                'id': profile.id,
                'name': profile.full_name or profile.user.username,
                'rating': profile.user.reliability_score,
                'is_online': profile.is_online,
                'is_available': profile.is_available,
                'work_status': operator_work_status(profile),
                'distance_km': round(distance, 1),
                'supported_machinery': profile.supported_machinery,
                'experience_years': profile.experience_years,
            })
    results.sort(key=lambda item: item['distance_km'])
    return Response(results)


@api_view(['GET', 'POST'])
@permission_classes([permissions.IsAuthenticated])
def admin_operator_verifications_view(request, pk=None):
    """Admin view to list pending operators and approve or reject verification."""
    if request.user.role != 'Admin':
        return Response({"error": "Only Admins can verify operators."}, status=status.HTTP_403_FORBIDDEN)
        
    if request.method == 'GET':
        status_param = request.query_params.get('status')
        qs = OperatorProfile.objects.select_related('user').all()
        if status_param:
            qs = qs.filter(verification_status=status_param)
        serializer = OperatorProfileSerializer(qs, many=True)
        return Response(serializer.data)

    elif request.method == 'POST':
        if not pk:
            return Response({"error": "Operator ID required in URL."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            profile = OperatorProfile.objects.get(pk=pk)
        except OperatorProfile.DoesNotExist:
            return Response({"error": "Operator profile not found."}, status=status.HTTP_404_NOT_FOUND)
            
        new_status = request.data.get('verification_status')
        if new_status not in ['Pending', 'Verified', 'Rejected']:
            return Response({"error": "Invalid verification status choice."}, status=status.HTTP_400_BAD_REQUEST)
            
        profile.verification_status = new_status
        profile.verification_notes = request.data.get('verification_notes', '')
        profile.save()

        if profile.verification_status == 'Verified' and profile.user.is_active:
            _retry_on_operator_change()

        # Send notification to operator
        Notification.objects.create(
            user=profile.user,
            content=f"Your AgriRent Operator verification status has been updated to '{new_status}'. Note: {profile.verification_notes or 'All documents reviewed.'}"
        )
        return Response(OperatorProfileSerializer(profile).data)


# --- AUTOMATIC JOB DISPATCH & MATCHING ---

OP_ACTIVE_ASSIGNMENT_STATES = [
    'REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
    'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS',
    'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'
]


def _operator_schedule_conflict(profile, booking, *, exclude_assignment_id=None):
    return schedule_conflicts(profile, booking, exclude_assignment_id=exclude_assignment_id)


def _operator_is_eligible(profile, booking):
    return operator_eligible(profile, booking)


def _notify_operator_waiting(booking):
    if booking.operator_waiting_notified_at:
        return
    for user_id in {booking.farmer_id, booking.equipment.owner_id}:
        Notification.objects.create(user_id=user_id, content=(
            f'Booking #{booking.pk}: Searching for an Operator. Matching will retry automatically '
            'as operators become eligible for the requested schedule.'))
    booking.operator_waiting_notified_at = timezone.now()
    booking.save(update_fields=['operator_waiting_notified_at'])


def dispatch_booking_to_matching_operators(booking, *, selected_operator_id=None):
    """Atomically reserve the nearest eligible operator, unless explicitly overridden."""
    with transaction.atomic():
        locked_booking = Booking.objects.select_for_update(of=('self',)).select_related(
            'equipment', 'equipment__owner', 'farmer', 'selected_operator_profile', 'quote_snapshot',
        ).get(pk=booking.pk)
        if locked_booking.status not in {'Approved', 'Awaiting Dispatch'} or not locked_booking.requires_operator:
            return None
        if locked_booking.payment_before_approval:
            from .booking_eligibility import verified_capture
            if not verified_capture(locked_booking):
                logger.warning('Prepaid booking %s lacks verified full capture; not dispatching', locked_booking.pk)
                return None
        existing = OperatorJobAssignment.objects.select_for_update().filter(
            booking=locked_booking, status__in=OP_ACTIVE_ASSIGNMENT_STATES,
        ).first()
        if existing:
            return existing

        locked_booking.operator_last_attempt_at = timezone.now()
        locked_booking.save(update_fields=['operator_last_attempt_at'])
        if locked_booking.start_date <= timezone.now() or locked_booking.operator_assigned_id:
            _notify_operator_waiting(locked_booking)
            return None
        selected_id = selected_operator_id
        cutoff = timezone.now() - timezone.timedelta(minutes=max(1, settings.OPERATOR_REOFFER_COOLDOWN_MINUTES))
        already_tried = set(locked_booking.operator_assignments.filter(requested_at__gte=cutoff).values_list('operator_id', flat=True))
        ranked = rank_matching_operators_for_booking(
            locked_booking,
            max_results=None,
            exclude_operator_ids=already_tried if not selected_id else (),
        )
        if selected_id:
            ranked = [candidate for candidate in ranked if candidate['operator'].id == selected_id]
        if not ranked:
            _notify_operator_waiting(locked_booking)
            return None

        for candidate in ranked:
            profile = OperatorProfile.objects.select_for_update(of=('self',)).select_related('user').get(pk=candidate['operator'].pk)
            if not _operator_is_eligible(profile, locked_booking):
                continue
            if _operator_schedule_conflict(profile, locked_booking):
                continue

            distance_km = candidate['distance_km']
            travel_minutes = candidate['estimated_travel_minutes']
            duration_hours = max(1.0, (locked_booking.end_date - locked_booking.start_date).total_seconds() / 3600.0)
            quote_breakdown = getattr(getattr(locked_booking, 'quote_snapshot', None), 'pricing_breakdown', {}) or {}
            quoted_operator_charge = quote_breakdown.get('operator_charges')
            compensation = (
                round(float(Decimal(str(quoted_operator_charge))), 2)
                if quoted_operator_charge is not None
                else round(float(profile.hourly_compensation_rate or 250.0) * min(duration_hours, 8.0), 2)
            )
            pickup_lat = locked_booking.equipment.location_latitude
            pickup_lng = locked_booking.equipment.location_longitude
            destination_lat = locked_booking.farm_latitude
            destination_lng = locked_booking.farm_longitude
            destination_address = locked_booking.farm_address or 'Farmer destination (address not provided)'
            expires_at = min(locked_booking.start_date, timezone.now() + timezone.timedelta(minutes=max(1, settings.OPERATOR_OFFER_MINUTES)))
            assignment = OperatorJobAssignment.objects.create(
                booking=locked_booking,
                operator=profile,
                status='REQUESTED',
                compensation_amount=compensation,
                pickup_latitude=pickup_lat,
                pickup_longitude=pickup_lng,
                pickup_address=locked_booking.equipment.address,
                destination_latitude=destination_lat,
                destination_longitude=destination_lng,
                destination_address=destination_address,
                current_operator_lat=profile.current_latitude,
                current_operator_lng=profile.current_longitude,
                estimated_travel_distance_km=distance_km,
                estimated_arrival_minutes=travel_minutes,
                expires_at=expires_at,
                status_notes=f"AI match score {candidate['score']}/100; offer expires at {expires_at.isoformat()}.",
            )
            JobStatusHistory.objects.create(
                assignment=assignment,
                from_status='',
                to_status='REQUESTED', actor_role='System',
                operator_lat=profile.current_latitude,
                operator_lng=profile.current_longitude,
                note='Date-specific operator offer created.',
            )
            Notification.objects.create(
                user=profile.user,
                content=f"New field job request #{assignment.id} for {locked_booking.equipment.title}. Accept or decline before the offer expires.",
            )
            if locked_booking.operator_waiting_notified_at:
                locked_booking.operator_waiting_notified_at = None
                locked_booking.save(update_fields=['operator_waiting_notified_at'])
            if locked_booking.status == 'Approved':
                from .workflow_service import notify_parties, record_booking_status_event
                old_status = locked_booking.status
                locked_booking.status = 'Awaiting Dispatch'
                locked_booking.notes = ((locked_booking.notes or '') + f" [Status Transition] {old_status} -> Awaiting Dispatch at {timezone.now().isoformat()} by dispatch service")[-12000:]
                locked_booking.save(update_fields=['status', 'notes'])
                record_booking_status_event(locked_booking, old_status, 'Awaiting Dispatch')
                notify_parties(locked_booking, 'Awaiting Dispatch', locked_booking.equipment.owner)
            return assignment
        _notify_operator_waiting(locked_booking)
        return None


def _expire_assignment_and_redispatch(assignment_id):
    booking_id = None
    with transaction.atomic():
        try:
            booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=assignment_id)
            booking = Booking.objects.select_for_update().get(pk=booking_id)
            assignment = OperatorJobAssignment.objects.select_for_update().get(pk=assignment_id, booking_id=booking_id)
        except (OperatorJobAssignment.DoesNotExist, Booking.DoesNotExist):
            return False
        # Completed/closed mismatches are ambiguous and require manual audit.
        if booking.status in {'Completed', 'Closed'}:
            return False
        if assignment.status != 'REQUESTED' or not assignment.expires_at or assignment.expires_at > timezone.now():
            return False
        assignment.status = 'CANCELLED'
        assignment.cancelled_at = timezone.now()
        assignment.status_notes = 'Operator offer expired before acceptance.'
        assignment.save(update_fields=['status', 'cancelled_at', 'status_notes'])
        JobStatusHistory.objects.create(
            assignment=assignment, from_status='REQUESTED', to_status='CANCELLED', actor_role='System', note=assignment.status_notes
        )
        booking_id = assignment.booking_id
        should_retry = booking.status in {'Approved', 'Awaiting Dispatch'}
    if booking_id and should_retry:
        dispatch_booking_to_matching_operators(Booking.objects.get(pk=booking_id))
    return True


@api_view(['GET', 'POST'])
@permission_classes([permissions.IsAuthenticated])
def find_matching_operators_view(request, booking_id):
    """Expose safe candidate summaries to booking participants; only Owners/Admin dispatch."""
    try:
        booking = Booking.objects.select_related('equipment', 'equipment__owner', 'farmer').get(pk=booking_id)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)
    is_participant = request.user.role == 'Admin' or request.user in (booking.farmer, booking.equipment.owner) or booking.operator_assigned_id == request.user.id
    if not is_participant:
        return Response({"error": "Only booking participants can view matching operators."}, status=status.HTTP_403_FORBIDDEN)

    if request.method == 'GET':
        ranked = rank_matching_operators_for_booking(booking, max_results=10)
        results = [{
            'operator_id': candidate['operator'].id,
            'full_name': candidate['operator'].full_name or candidate['operator'].user.username,
            'rating': candidate['operator'].user.reliability_score,
            'distance_km': candidate['distance_km'],
            'estimated_travel_minutes': candidate['estimated_travel_minutes'],
            'match_score': candidate['score'],
            'supported_machinery': candidate['operator'].supported_machinery,
            'experience_years': candidate['operator'].experience_years,
        } for candidate in ranked]
        return Response({
            'booking_id': booking.id,
            'status': booking.status,
            'matching_operators': results,
        })

    if not hasattr(request.data, 'get'):
        return Response({"error": "Dispatch request body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    if request.user.role not in {'Owner', 'Admin'} or (request.user.role == 'Owner' and booking.equipment.owner_id != request.user.id):
        return Response({"error": "Only the equipment Owner or Admin can dispatch an operator."}, status=status.HTTP_403_FORBIDDEN)
    try:
        with transaction.atomic():
            locked_booking = Booking.objects.select_for_update(of=('self',)).select_related(
                'equipment', 'equipment__owner', 'farmer', 'selected_operator_profile'
            ).get(pk=booking_id)
            if locked_booking.status not in {'Approved', 'Awaiting Dispatch'}:
                return Response({"error": "Operators can only be dispatched after owner approval."}, status=status.HTTP_409_CONFLICT)
            if not locked_booking.requires_operator:
                return Response({"error": "The Farmer did not request an operator for this booking."}, status=status.HTTP_409_CONFLICT)
            active = OperatorJobAssignment.objects.select_for_update().filter(
                booking=locked_booking, status__in=OP_ACTIVE_ASSIGNMENT_STATES
            ).first()
            if active:
                return Response(OperatorJobAssignmentSerializer(active, context={'request': request}).data, status=status.HTTP_200_OK)
            raw_operator_id = request.data.get('operator_id')
            if raw_operator_id not in (None, ''):
                try:
                    operator_id = int(raw_operator_id)
                except (TypeError, ValueError):
                    return Response({"error": "operator_id must be an integer."}, status=status.HTTP_400_BAD_REQUEST)
                eligible_ids = {
                    item['operator'].id
                    for item in rank_matching_operators_for_booking(locked_booking, max_results=50)
                }
                if operator_id not in eligible_ids:
                    return Response({"error": "The selected operator is not qualified and available for this booking schedule."}, status=status.HTTP_409_CONFLICT)
                locked_booking.selected_operator_profile_id = operator_id
                locked_booking.save(update_fields=['selected_operator_profile'])
            assignment = dispatch_booking_to_matching_operators(locked_booking)
            if not assignment:
                return Response({
                    'message': 'Searching for Operator...',
                    'status': 'SEARCHING_FOR_OPERATOR',
                    'operator_matching_status': 'Searching for Operator...',
                    'assignment': None,
                }, status=status.HTTP_202_ACCEPTED)
            return Response(OperatorJobAssignmentSerializer(assignment, context={'request': request}).data, status=status.HTTP_201_CREATED)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)



# --- OPERATOR DASHBOARD & JOB ASSIGNMENTS ---

@api_view(['GET'])
@permission_classes([permissions.IsAuthenticated])
def operator_dashboard_jobs_view(request):
    """
    Returns lists of jobs for the logged-in operator:
    new requests, active jobs, upcoming/schedule, completed jobs, and earnings summary.
    """
    user = request.user
    if user.role != 'Operator':
        return Response({"error": "Only Operator accounts can access the operator dashboard."}, status=status.HTTP_403_FORBIDDEN)
    try:
        profile = user.operator_profile
    except OperatorProfile.DoesNotExist:
        profile = OperatorProfile.objects.create(
            user=user,
            full_name=user.username.capitalize(),
            phone=user.phone_number or '',
            verification_status='Pending'
        )

    expired_offers = list(OperatorJobAssignment.objects.filter(
        operator=profile, status='REQUESTED', expires_at__lte=timezone.now()
    ).exclude(booking__status__in=TERMINAL_BOOKING_STATUSES).values_list('id', flat=True))
    for expired_id in expired_offers:
        _expire_assignment_and_redispatch(expired_id)

    all_jobs = OperatorJobAssignment.objects.filter(operator=profile).select_related(
        'booking', 'booking__equipment', 'booking__equipment__owner', 'booking__farmer'
    ).order_by('-requested_at')

    # Keep history intact, but do not present stale/returned assignments as work.
    now = timezone.now()
    returning = Q(booking__status='Completed', status__in=['WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'])
    stale_accepted = Q(status__in=('ACCEPTED', 'REQUESTED'), booking__end_date__lte=now)
    returned_active = Q(booking__equipment_returned_at__isnull=False, status__in=OP_ACTIVE_ASSIGNMENT_STATES)
    invalid_unstarted = Q(status__in=('REQUESTED', 'ACCEPTED')) & ~Q(booking__status__in=('Approved', 'Awaiting Dispatch'))
    review_condition = ((Q(booking__status__in=TERMINAL_BOOKING_STATUSES, status__in=OP_ACTIVE_ASSIGNMENT_STATES) & ~returning)
                        | stale_accepted | returned_active | invalid_unstarted)
    review_jobs = all_jobs.filter(review_condition)
    nonterminal_jobs = all_jobs.filter(~Q(booking__status__in=TERMINAL_BOOKING_STATUSES) | returning).exclude(review_condition)
    new_requests = nonterminal_jobs.filter(status='REQUESTED', booking__end_date__gt=now)
    active_in_progress = nonterminal_jobs.filter(status__in=PHYSICAL_ASSIGNMENT_STATUSES + ('ACCEPTED',))
    # Accepted but unstarted jobs are reserved, not physical work, even if the
    # scheduled start has passed. Travel is the point at which work becomes active.
    upcoming_jobs = active_in_progress.filter(status='ACCEPTED').order_by('booking__start_date', 'id')
    ongoing_jobs = active_in_progress.exclude(status='ACCEPTED').order_by(
        Case(When(status__in=PHYSICAL_ASSIGNMENT_STATUSES, then=0), default=1, output_field=IntegerField()),
        'booking__start_date', 'id')
    cancelled_jobs = all_jobs.filter(status='CANCELLED')
    completed_jobs = all_jobs.filter(status='COMPLETED')
    history_jobs = all_jobs.filter(Q(status__in=['COMPLETED', 'REJECTED', 'CANCELLED']) | review_condition)
    profile.current_work_status = operator_work_status(profile)

    # Earnings are shown only when a provider-verified capture exists. The app
    # does not integrate owner/operator payout settlement, so paid-out totals stay zero.
    verified_booking_ids = PaymentTransaction.objects.filter(
        status='Captured', razorpay_payment_id__isnull=False
    ).exclude(razorpay_payment_id='').exclude(error_code='DUPLICATE_CAPTURE').values('booking_id')
    completed_compensation_pending = completed_jobs.filter(
        booking_id__in=verified_booking_ids
    ).aggregate(total=Sum('compensation_amount'))['total'] or 0
    active_compensation = active_in_progress.filter(
        booking_id__in=verified_booking_ids
    ).aggregate(total=Sum('compensation_amount'))['total'] or 0

    # Performance metrics use real assignment timestamps and recorded GPS milestones.
    accepted_states = [
        'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
        'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED',
        'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN', 'COMPLETED'
    ]
    total_assigned_count = all_jobs.exclude(status='CANCELLED').exclude(pk__in=review_jobs.values('pk')).count()
    accepted_count = all_jobs.filter(status__in=accepted_states).exclude(pk__in=review_jobs.values('pk')).count()
    acceptance_rate = round((accepted_count / total_assigned_count * 100), 1) if total_assigned_count > 0 else 100.0
    completion_rate = round((completed_jobs.count() / accepted_count * 100), 1) if accepted_count > 0 else 100.0

    work_seconds = sum(
        max(0, (job.completed_at - job.work_started_at).total_seconds())
        for job in completed_jobs if job.completed_at and job.work_started_at
    )
    total_hours_worked = round(work_seconds / 3600.0, 1)
    total_distance_covered = 0.0
    for job in completed_jobs:
        gps_points = list(job.status_history.exclude(operator_lat__isnull=True).exclude(operator_lng__isnull=True)
                          .order_by('recorded_at').values_list('operator_lat', 'operator_lng'))
        total_distance_covered += sum(
            haversine_distance(a[0], a[1], b[0], b[1])
            for a, b in zip(gps_points, gps_points[1:])
        )
    total_distance_covered = round(total_distance_covered, 1)

    # Notifications for operator
    user_notifications = Notification.objects.filter(user=user).order_by('-created_at')[:15]

    # Bookings are offered through persisted, date-specific assignments only; do not
    # invent unassigned jobs or estimated payout amounts here.
    nearby_available = []

    from .serializers import NotificationSerializer
    return Response({
        'profile': OperatorProfileSerializer(profile).data,
        'summary': {
            'total_jobs_completed': completed_jobs.count(),
            'active_jobs_count': ongoing_jobs.count(),
            'ongoing_jobs_count': ongoing_jobs.count(),
            'cancelled_jobs_count': cancelled_jobs.count(),
            'reconciliation_required_count': review_jobs.count(),
            'upcoming_jobs_count': upcoming_jobs.count(),
            'pending_requests_count': new_requests.count(),
            'total_earnings': 0.0,
            'settled_earnings': 0.0,
            'completed_compensation_pending_settlement': float(completed_compensation_pending),
            'active_compensation_on_captured_bookings': float(active_compensation),
            'pending_earnings': float(completed_compensation_pending),
            'payout_integration_available': False,
            'acceptance_rate': acceptance_rate,
            'completion_rate': completion_rate,
            'total_hours_worked': total_hours_worked,
            'total_distance_covered': total_distance_covered,
            'rating': profile.user.reliability_score,
            'verification_status': profile.verification_status,
            'is_available': profile.is_available,
            'current_work_status': profile.current_work_status
        },
        'new_requests': OperatorJobAssignmentSerializer(new_requests, many=True, context={'request': request}).data,
        'active_jobs': OperatorJobAssignmentSerializer(ongoing_jobs, many=True, context={'request': request}).data,
        'upcoming_jobs': OperatorJobAssignmentSerializer(upcoming_jobs, many=True, context={'request': request}).data,
        'ongoing_jobs': OperatorJobAssignmentSerializer(ongoing_jobs, many=True, context={'request': request}).data,
        'cancelled_jobs': OperatorJobAssignmentSerializer(cancelled_jobs, many=True, context={'request': request}).data,
        'completed_jobs': OperatorJobAssignmentSerializer(completed_jobs, many=True, context={'request': request}).data,
        'history_jobs': OperatorJobAssignmentSerializer(history_jobs, many=True, context={'request': request}).data,
        'review_jobs': OperatorJobAssignmentSerializer(review_jobs, many=True, context={'request': request}).data,
        'nearby_available_jobs': nearby_available,
        'notifications': NotificationSerializer(user_notifications, many=True).data
    })


# --- JOB ACCEPTANCE & REJECTION ---

@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def operator_accept_job_view(request, pk):
    if request.user.role not in {'Operator', 'Admin'}:
        return Response({"error": "Only the assigned Operator or Admin can accept this job."}, status=status.HTTP_403_FORBIDDEN)
    expired = False
    try:
        with transaction.atomic():
            booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=pk)
            booking = Booking.objects.select_for_update(of=('self',)).select_related('equipment', 'equipment__owner', 'farmer').get(pk=booking_id)
            assignment = OperatorJobAssignment.objects.select_for_update(of=('self',)).select_related(
                'booking', 'booking__equipment', 'booking__equipment__owner', 'booking__farmer', 'operator', 'operator__user'
            ).get(pk=pk, booking_id=booking_id)
            profile = OperatorProfile.objects.select_for_update(of=('self',)).select_related('user').get(pk=assignment.operator_id)
            if request.user.role != 'Admin' and profile.user_id != request.user.id:
                return Response({"error": "Unauthorized to accept this assignment."}, status=status.HTTP_403_FORBIDDEN)
            if assignment.status != 'REQUESTED':
                return Response({"error": f"Cannot accept job in '{assignment.status}' state."}, status=status.HTTP_409_CONFLICT)
            if assignment.expires_at and assignment.expires_at <= timezone.now():
                expired = True
            else:
                if booking.status not in {'Approved', 'Awaiting Dispatch'} or booking.end_date <= timezone.now():
                    return Response({"error": "Booking is no longer available for operator acceptance."}, status=status.HTTP_409_CONFLICT)
                if not _operator_is_eligible(profile, booking):
                    return Response({"error": "Operator is no longer verified, has a fresh location, or is qualified for this booking."}, status=status.HTTP_409_CONFLICT)
                if _operator_schedule_conflict(profile, booking, exclude_assignment_id=assignment.id):
                    return Response({"error": "Operator has an overlapping reserved job."}, status=status.HTTP_409_CONFLICT)
                if booking.operator_assigned_id and booking.operator_assigned_id != profile.user_id:
                    return Response({"error": "This booking has already been assigned to another operator."}, status=status.HTTP_409_CONFLICT)

                previous_status = assignment.status
                assignment.status = 'ACCEPTED'
                assignment.accepted_at = timezone.now()
                assignment.eta_timestamp = (timezone.now() + timezone.timedelta(minutes=assignment.estimated_arrival_minutes)
                                            if assignment.estimated_arrival_minutes is not None else None)
                assignment.save(update_fields=['status', 'accepted_at', 'eta_timestamp'])
                booking.operator_assigned = profile.user
                booking.requires_operator = True
                booking.save(update_fields=['operator_assigned', 'requires_operator'])
                OperatorJobAssignment.objects.filter(
                    booking=booking, status='REQUESTED'
                ).exclude(pk=assignment.pk).update(
                    status='CANCELLED', cancelled_at=timezone.now(),
                    status_notes='Another operator accepted this booking.'
                )
                _release_operator_availability(profile)
                JobStatusHistory.objects.create(
                    assignment=assignment,
                    from_status=previous_status,
                    to_status='ACCEPTED', actor=request.user, actor_name=request.user.username, actor_role=request.user.role,
                    operator_lat=assignment.current_operator_lat,
                    operator_lng=assignment.current_operator_lng,
                    note='Operator accepted the date-reserved job offer.',
                )
                sync_booking_status_from_assignment(assignment, 'ACCEPTED', request.user)
                Notification.objects.create(user=booking.equipment.owner, content=f"Operator {profile.full_name or profile.user.username} accepted Booking #{booking.id}.")
                Notification.objects.create(user=booking.farmer, content=f"Operator {profile.full_name or profile.user.username} accepted Booking #{booking.id}.")
    except OperatorJobAssignment.DoesNotExist:
        return Response({"error": "Job assignment not found."}, status=status.HTTP_404_NOT_FOUND)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)
    if expired:
        _expire_assignment_and_redispatch(pk)
        return Response({"error": "This operator offer has expired."}, status=status.HTTP_410_GONE)
    assignment.refresh_from_db()
    return Response(OperatorJobAssignmentSerializer(assignment, context={'request': request}).data, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def operator_reject_job_view(request, pk):
    if not hasattr(request.data, 'get'):
        return Response({"error": "Job rejection body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    if request.user.role not in {'Operator', 'Admin'}:
        return Response({"error": "Only the assigned Operator or Admin can decline this job."}, status=status.HTTP_403_FORBIDDEN)
    reason = str(request.data.get('reason') or 'Operator unavailable at requested time').strip()[:500]
    retry_booking_id = None
    try:
        with transaction.atomic():
            booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=pk)
            booking = Booking.objects.select_for_update(of=('self',)).get(pk=booking_id)
            assignment = OperatorJobAssignment.objects.select_for_update(of=('self',)).select_related(
                'booking', 'booking__equipment', 'booking__equipment__owner', 'booking__farmer', 'operator', 'operator__user'
            ).get(pk=pk, booking_id=booking_id)
            if request.user.role != 'Admin' and assignment.operator.user_id != request.user.id:
                return Response({"error": "Unauthorized to decline this assignment."}, status=status.HTTP_403_FORBIDDEN)
            if booking.status in TERMINAL_BOOKING_STATUSES:
                return Response({"error": "Booking is terminal; this assignment requires reconciliation."}, status=status.HTTP_409_CONFLICT)
            if assignment.status != 'REQUESTED':
                return Response({"error": f"Only a REQUESTED job can be declined; current state is '{assignment.status}'."}, status=status.HTTP_409_CONFLICT)
            assignment.status = 'REJECTED'
            assignment.rejected_at = timezone.now()
            assignment.rejection_reason = reason
            assignment.save(update_fields=['status', 'rejected_at', 'rejection_reason'])
            JobStatusHistory.objects.create(
                assignment=assignment, from_status='REQUESTED', to_status='REJECTED', actor=request.user, actor_name=request.user.username, actor_role=request.user.role,
                note=f"Declined by operator: {reason}",
            )
            if booking.status in {'Approved', 'Awaiting Dispatch'}:
                retry_booking_id = booking.pk
            for recipient in (booking.farmer, booking.equipment.owner):
                Notification.objects.create(user=recipient, content=f"Operator declined Booking #{booking.id}. {reason}")
    except OperatorJobAssignment.DoesNotExist:
        return Response({"error": "Job assignment not found."}, status=status.HTTP_404_NOT_FOUND)

    new_assignment = dispatch_booking_to_matching_operators(Booking.objects.get(pk=retry_booking_id)) if retry_booking_id else None
    return Response({
        "message": "Job declined.",
        "assignment_id": int(pk),
        "status": "REJECTED",
        "reassignment_created": bool(new_assignment),
        "reassignment_status": new_assignment.status if new_assignment else None,
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def confirm_handover_view(request, pk):
    """The owner records handover before the operator can confirm collection."""
    try:
        with transaction.atomic():
            booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=pk)
            booking = Booking.objects.select_for_update().select_related('equipment', 'farmer').get(pk=booking_id)
            assignment = OperatorJobAssignment.objects.select_for_update().select_related('operator__user').get(pk=pk)
            if request.user.role != 'Owner' or booking.equipment.owner_id != request.user.id:
                return Response({'error': 'Only the equipment owner can confirm handover.'}, status=status.HTTP_403_FORBIDDEN)
            if booking.status in TERMINAL_BOOKING_STATUSES or assignment.status != 'ARRIVED_AT_PICKUP':
                return Response({'error': 'The operator must arrive at pickup before handover.'}, status=status.HTTP_409_CONFLICT)
            if not assignment.owner_handover_confirmed_at:
                assignment.owner_handover_confirmed_at = timezone.now()
                assignment.save(update_fields=['owner_handover_confirmed_at'])
                JobStatusHistory.objects.create(assignment=assignment, from_status=assignment.status, to_status=assignment.status, actor=request.user, actor_name=request.user.username, actor_role=request.user.role, note='Owner confirmed machinery handover.')
                Notification.objects.create(user=assignment.operator.user, content=f'Owner confirmed handover for Booking #{booking.id}; confirm collection after inspection.')
                Notification.objects.create(user=booking.farmer, content=f'Owner confirmed machinery handover for Booking #{booking.id}.')
            return Response(OperatorJobAssignmentSerializer(assignment, context={'request': request}).data)
    except (OperatorJobAssignment.DoesNotExist, Booking.DoesNotExist):
        return Response({'error': 'Job assignment not found.'}, status=status.HTTP_404_NOT_FOUND)


# --- JOB LIFECYCLE & STATUS TRANSITIONS ---

VALID_TRANSITIONS = {
    'REQUESTED': ['CANCELLED'],
    'ACCEPTED': ['TRAVELLING_TO_PICKUP', 'CANCELLED'],
    'TRAVELLING_TO_PICKUP': ['ARRIVED_AT_PICKUP', 'CANCELLED'],
    'ARRIVED_AT_PICKUP': ['MACHINE_COLLECTED', 'CANCELLED'],
    'MACHINE_COLLECTED': ['TRAVELLING_TO_FARM', 'CANCELLED'],
    'TRAVELLING_TO_FARM': ['ARRIVED_AT_FARM', 'CANCELLED'],
    'ARRIVED_AT_FARM': ['IN_PROGRESS', 'CANCELLED'],
    'IN_PROGRESS': ['WORK_COMPLETED'],
    'WORK_COMPLETED': ['RETURNING_TO_PICKUP'],
    'RETURNING_TO_PICKUP': ['ARRIVED_AT_RETURN'],
    'ARRIVED_AT_RETURN': [],
    'COMPLETED': [],
    'REJECTED': [],
    'CANCELLED': []
}

OPERATOR_NEXT_STATUS = {
    'ACCEPTED': 'TRAVELLING_TO_PICKUP', 'TRAVELLING_TO_PICKUP': 'ARRIVED_AT_PICKUP',
    'ARRIVED_AT_PICKUP': 'MACHINE_COLLECTED', 'MACHINE_COLLECTED': 'TRAVELLING_TO_FARM',
    'TRAVELLING_TO_FARM': 'ARRIVED_AT_FARM', 'ARRIVED_AT_FARM': 'IN_PROGRESS',
    'IN_PROGRESS': 'WORK_COMPLETED', 'WORK_COMPLETED': 'RETURNING_TO_PICKUP',
    'RETURNING_TO_PICKUP': 'ARRIVED_AT_RETURN',
}


def operator_next_action(assignment, user):
    """Advisory action for this assignment; transition endpoint rechecks under locks."""
    from .booking_eligibility import travel_reason, start_reason, verified_capture
    from .workflow_service import ALLOWED_STATUS_TRANSITIONS, ASSIGNMENT_BOOKING_STATUS
    from .reservation_rules import outstanding_machinery
    booking = assignment.booking
    current = assignment.status
    target = OPERATOR_NEXT_STATUS.get(current)
    reason = ''
    if current == 'ARRIVED_AT_RETURN':
        reason = 'Waiting for the Owner to confirm machinery return.'
    elif not target:
        reason = 'No operator progress action is available for this assignment.'
    elif not user or not (getattr(user, 'role', None) == 'Admin' or
                          (getattr(user, 'role', None) == 'Operator' and assignment.operator.user_id == user.id)):
        reason = 'Only the assigned Operator can update this job.'
    elif booking.equipment_returned_at:
        reason = 'The machinery was returned; this assignment needs review.'
    elif booking.status in TERMINAL_BOOKING_STATUSES and not (booking.status == 'Completed' and target in {'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}):
        reason = f'Booking is {booking.status}; this assignment needs review.'
    else:
        booking_target = ASSIGNMENT_BOOKING_STATUS.get(target)
        if booking_target and booking_target != booking.status and booking_target not in ALLOWED_STATUS_TRANSITIONS.get(booking.status, []):
            reason = f'Booking is {booking.status}; this assignment needs review before continuing.'
        elif target == 'TRAVELLING_TO_PICKUP':
            returning = Q(booking__status='Completed', status__in=('WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'))
            if booking.end_date <= timezone.now():
                reason = 'This booking window has ended; contact support for reconciliation.'
            elif assignment.operator.job_assignments.filter(
                ~Q(booking__status__in=TERMINAL_BOOKING_STATUSES) | returning,
                status__in=PHYSICAL_ASSIGNMENT_STATUSES, booking__equipment_returned_at__isnull=True,
            ).exclude(pk=assignment.pk).exists():
                reason = 'Complete your current job and return the machinery before starting another.'
            elif not verified_capture(booking) or not booking.payment_transactions.filter(
                status='Captured', purpose='FULL', amount=booking.total_cost,
                razorpay_payment_id__isnull=False,
            ).exclude(razorpay_payment_id='').exclude(error_code__in=['DUPLICATE_CAPTURE', 'CAPTURE_AFTER_BOOKING_CLOSED']).exists():
                reason = 'A verified full payment is required before travel or dispatch.'
            else:
                reason = travel_reason(booking)
        elif target == 'MACHINE_COLLECTED':
            if not assignment.owner_handover_confirmed_at:
                reason = 'Waiting for the equipment owner to confirm handover.'
            elif outstanding_machinery(booking.equipment).exclude(pk=booking.pk).exists():
                reason = 'Another booking has not yet returned this machine.'
        elif target == 'IN_PROGRESS':
            reason = start_reason(booking)
        elif target == 'WORK_COMPLETED' and not verified_capture(booking):
            reason = 'A verified captured payment is required before service can complete.'
    return {'status': target, 'allowed': bool(target and not reason), 'reason': reason}


@api_view(['PATCH', 'POST'])
@permission_classes([permissions.IsAuthenticated])
def update_job_status_transition_view(request, pk):
    """Advance one operator milestone and synchronize the canonical booking status."""
    if not hasattr(request.data, 'get'):
        return Response({"error": "Job status body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    if request.user.role not in {'Operator', 'Admin'}:
        return Response({"error": "Only the assigned Operator or Admin can update job progress."}, status=status.HTTP_403_FORBIDDEN)
    target_status = request.data.get('status')
    if not target_status:
        return Response({"error": "Field 'status' is required."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        with transaction.atomic():
            booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=pk)
            booking = Booking.objects.select_for_update(of=('self',)).select_related('equipment', 'equipment__owner', 'farmer').get(pk=booking_id)
            assignment = OperatorJobAssignment.objects.select_for_update(of=('self',)).select_related(
                'booking', 'booking__equipment', 'booking__equipment__owner', 'booking__farmer', 'operator', 'operator__user'
            ).get(pk=pk, booking_id=booking_id)
            if request.user.role != 'Admin' and assignment.operator.user_id != request.user.id:
                return Response({"error": "Unauthorized to update this assignment."}, status=status.HTTP_403_FORBIDDEN)
            current_status = assignment.status
            allowed_next = VALID_TRANSITIONS.get(current_status, [])
            if target_status not in allowed_next:
                return Response({
                    "error": f"Invalid transition from '{current_status}' to '{target_status}'. Allowed: {allowed_next}"
                }, status=status.HTTP_400_BAD_REQUEST)
            if booking.status in TERMINAL_BOOKING_STATUSES and not (booking.status == 'Completed' and current_status in {'WORK_COMPLETED', 'RETURNING_TO_PICKUP'}):
                return Response({"error": f"Booking is {booking.status}; this assignment requires reconciliation and cannot advance."}, status=status.HTTP_409_CONFLICT)
            if assignment.expires_at and assignment.expires_at <= timezone.now() and current_status == 'REQUESTED':
                return Response({"error": "This operator offer has expired."}, status=status.HTTP_410_GONE)

            if target_status == 'CANCELLED' and not booking.equipment_returned_at and (current_status in {'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM'} or assignment.owner_handover_confirmed_at):
                return Response({'error': 'The machine has left pickup; arrange a safe return before cancelling.'}, status=status.HTTP_409_CONFLICT)

            if booking.equipment_returned_at and target_status != 'CANCELLED':
                return Response({'error': 'The machinery was returned; the assignment cannot continue.'}, status=status.HTTP_409_CONFLICT)

            if target_status == 'MACHINE_COLLECTED':
                from .reservation_rules import outstanding_machinery
                if outstanding_machinery(booking.equipment).exclude(pk=booking.pk).exists():
                    return Response({'error': 'Another booking has not yet returned this machine.'}, status=status.HTTP_409_CONFLICT)

            if target_status == 'MACHINE_COLLECTED' and not assignment.owner_handover_confirmed_at:
                return Response({'error': 'The equipment owner must confirm handover before collection.'}, status=status.HTTP_409_CONFLICT)

            locked_profile = OperatorProfile.objects.select_for_update().get(pk=assignment.operator_id)
            if target_status != 'CANCELLED':
                next_action = operator_next_action(assignment, request.user)
                if next_action['status'] != target_status or not next_action['allowed']:
                    return Response({'error': next_action['reason'] or 'This action is not available.'}, status=status.HTTP_409_CONFLICT)
            if target_status == 'TRAVELLING_TO_PICKUP':
                if booking.end_date <= timezone.now():
                    return Response({'error': 'This booking window has ended; contact support for reconciliation.'}, status=status.HTTP_409_CONFLICT)
                returning = Q(booking__status='Completed', status__in=('WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'))
                other_work = locked_profile.job_assignments.filter(
                    ~Q(booking__status__in=TERMINAL_BOOKING_STATUSES) | returning,
                    status__in=PHYSICAL_ASSIGNMENT_STATUSES, booking__equipment_returned_at__isnull=True,
                ).exclude(pk=assignment.pk).exists()
                if other_work:
                    return Response({'error': 'Complete your current job and return the machinery before starting another.'}, status=status.HTTP_409_CONFLICT)
                from .booking_eligibility import travel_reason
                reason = travel_reason(booking)
                if reason:
                    return Response({'error': reason}, status=status.HTTP_409_CONFLICT)

            if target_status == 'IN_PROGRESS':
                from .booking_eligibility import start_reason
                reason = start_reason(booking)
                if reason:
                    return Response({'error': reason}, status=status.HTTP_409_CONFLICT)

            note = str(request.data.get('note') or '')[:1000]
            now = timezone.now()
            if ('latitude' in request.data) != ('longitude' in request.data):
                return Response({"error": "latitude and longitude must be supplied together."}, status=status.HTTP_400_BAD_REQUEST)
            if 'latitude' in request.data:
                try:
                    latitude, longitude = float(request.data['latitude']), float(request.data['longitude'])
                except (TypeError, ValueError):
                    return Response({"error": "Invalid GPS coordinates."}, status=status.HTTP_400_BAD_REQUEST)
                if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
                    return Response({"error": "GPS coordinates are out of range."}, status=status.HTTP_400_BAD_REQUEST)
                assignment.current_operator_lat = latitude
                assignment.current_operator_lng = longitude
                assignment.operator.current_latitude = latitude
                assignment.operator.current_longitude = longitude
                assignment.operator.location_updated_at = timezone.now()
            if 'estimated_arrival_minutes' in request.data:
                try:
                    eta_minutes = int(request.data['estimated_arrival_minutes'])
                except (TypeError, ValueError):
                    return Response({"error": "estimated_arrival_minutes must be an integer."}, status=status.HTTP_400_BAD_REQUEST)
                if not 0 <= eta_minutes <= 24 * 60:
                    return Response({"error": "estimated_arrival_minutes is out of range."}, status=status.HTTP_400_BAD_REQUEST)
                assignment.estimated_arrival_minutes = eta_minutes
                assignment.eta_timestamp = now + timezone.timedelta(minutes=eta_minutes)

            if 'latitude' in request.data:
                assignment.operator.save(update_fields=['current_latitude', 'current_longitude', 'location_updated_at', 'updated_at'])
            assignment.status = target_status
            assignment.status_notes = note
            # Recalculate when the target changes from pickup to farm; never carry
            # a pickup ETA into the next leg, or fabricate a missing waypoint.
            if target_status in {'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM'}:
                if (assignment.current_operator_lat is not None and assignment.current_operator_lng is not None
                        and assignment.destination_latitude is not None and assignment.destination_longitude is not None):
                    distance = haversine_distance(assignment.current_operator_lat, assignment.current_operator_lng,
                                                  assignment.destination_latitude, assignment.destination_longitude)
                    assignment.estimated_travel_distance_km = round(distance, 1)
                    assignment.estimated_arrival_minutes = max(1, int(distance * 2.4))
                    assignment.eta_timestamp = now + timezone.timedelta(minutes=assignment.estimated_arrival_minutes)
                else:
                    assignment.estimated_travel_distance_km = None
                    assignment.estimated_arrival_minutes = None
                    assignment.eta_timestamp = None
            elif target_status in {'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN', 'COMPLETED', 'CANCELLED'}:
                assignment.estimated_travel_distance_km = None
                assignment.estimated_arrival_minutes = None
                assignment.eta_timestamp = None
            if target_status == 'ARRIVED_AT_PICKUP':
                assignment.pickup_arrival_at = now
            elif target_status == 'MACHINE_COLLECTED':
                assignment.machine_collected_at = now
            elif target_status == 'ARRIVED_AT_FARM':
                assignment.farm_arrival_at = now
            elif target_status == 'IN_PROGRESS':
                assignment.work_started_at = now
            elif target_status == 'WORK_COMPLETED':
                assignment.completed_at = now
            elif target_status == 'CANCELLED':
                assignment.cancelled_at = now
            assignment.save()

            sync_booking_status_from_assignment(assignment, target_status, request.user)
            # Current work status reflects physical progress, not future offers.
            _release_operator_availability(locked_profile)
            if target_status in {'COMPLETED', 'CANCELLED'}:
                transaction.on_commit(_retry_on_operator_change)
            JobStatusHistory.objects.create(
                assignment=assignment,
                from_status=current_status,
                to_status=target_status, actor=request.user, actor_name=request.user.username, actor_role=request.user.role,
                operator_lat=assignment.current_operator_lat,
                operator_lng=assignment.current_operator_lng,
                note=note,
            )
            if target_status in {'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}:
                Notification.objects.create(user=booking.farmer, content=f"Operator job #{assignment.id} advanced to {target_status.replace('_', ' ').title()}.")
                Notification.objects.create(user=booking.equipment.owner, content=f"Operator job #{assignment.id} advanced to {target_status.replace('_', ' ').title()}.")
    except OperatorJobAssignment.DoesNotExist:
        return Response({"error": "Job assignment not found."}, status=status.HTTP_404_NOT_FOUND)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)
    except BookingTransitionError as exc:
        return Response({"error": str(exc.detail[0] if isinstance(exc.detail, list) else exc.detail)}, status=status.HTTP_409_CONFLICT)
    assignment.refresh_from_db()
    response_data = OperatorJobAssignmentSerializer(assignment, context={'request': request}).data
    if target_status == 'CANCELLED' and booking.payment_status == 'Captured':
        from .payment_views import refund_cancelled_booking
        refund_response = refund_cancelled_booking(
            booking.id, request.user, 'Operator cancelled the active delivery job.', system_initiated=True
        )
        response_data['refund'] = {
            'http_status': refund_response.status_code,
            **(refund_response.data if isinstance(refund_response.data, dict) else {'message': 'Refund request recorded.'}),
        }
    return Response(response_data, status=status.HTTP_200_OK)


# --- LIVE GPS TRACKING & ROUTE UPDATES ---

@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
@transaction.atomic
def update_operator_location_view(request, pk):
    """
    Called periodically by operator client to submit live GPS coordinates and update ETA.
    Restricted to active assigned operator.
    """
    user = request.user
    try:
        booking_id = OperatorJobAssignment.objects.values_list('booking_id', flat=True).get(pk=pk)
        booking = Booking.objects.select_for_update().get(pk=booking_id)
        assignment = OperatorJobAssignment.objects.select_for_update(of=('self',)).select_related('operator').get(pk=pk, booking_id=booking_id)
    except (OperatorJobAssignment.DoesNotExist, Booking.DoesNotExist):
        return Response({"error": "Job assignment not found."}, status=status.HTTP_404_NOT_FOUND)

    if assignment.operator.user != user and user.role != 'Admin':
        return Response({"error": "Unauthorized location update."}, status=status.HTTP_403_FORBIDDEN)

    if booking.status in TERMINAL_BOOKING_STATUSES and not (booking.status == 'Completed' and assignment.status in {'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}):
        return Response({"error": "Booking is terminal; this assignment requires reconciliation."}, status=status.HTTP_409_CONFLICT)

    # Active states for tracking
    active_tracking_states = [
        'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
        'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS',
        'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'
    ]
    if assignment.status not in active_tracking_states:
        return Response({"error": f"Live tracking is inactive in status '{assignment.status}'."}, status=status.HTTP_400_BAD_REQUEST)

    lat = request.data.get('latitude')
    lng = request.data.get('longitude')
    if lat is None or lng is None:
        return Response({"error": "latitude and longitude required."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        lat, lng = float(lat), float(lng)
    except (ValueError, TypeError):
        return Response({"error": "Invalid coordinate numbers."}, status=status.HTTP_400_BAD_REQUEST)

    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return Response({"error": "GPS coordinates are out of range."}, status=status.HTTP_400_BAD_REQUEST)
    assignment.current_operator_lat = lat
    assignment.current_operator_lng = lng

    # Auto compute distance to current target:
    # If before machine pickup -> distance to pickup
    # If after machine pickup -> distance to farm destination
    if assignment.status in ['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN']:
        target_lat = (float(assignment.pickup_latitude) if assignment.pickup_latitude is not None else None)
        target_lng = (float(assignment.pickup_longitude) if assignment.pickup_longitude is not None else None)
    else:
        target_lat = (float(assignment.destination_latitude) if assignment.destination_latitude is not None else None)
        target_lng = (float(assignment.destination_longitude) if assignment.destination_longitude is not None else None)

    if target_lat is None or target_lng is None or assignment.status in {'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'ARRIVED_AT_RETURN'}:
        assignment.estimated_travel_distance_km = None
        assignment.estimated_arrival_minutes = None
        assignment.eta_timestamp = None
        assignment.save(update_fields=['current_operator_lat', 'current_operator_lng', 'estimated_travel_distance_km', 'estimated_arrival_minutes', 'eta_timestamp'])
        assignment.operator.current_latitude = lat
        assignment.operator.current_longitude = lng
        assignment.operator.location_updated_at = timezone.now()
        assignment.operator.save(update_fields=['current_latitude', 'current_longitude', 'location_updated_at', 'updated_at'])
        return Response({"assignment_id": assignment.id, "status": assignment.status, "current_lat": lat, "current_lng": lng, "estimated_travel_distance_km": None, "estimated_arrival_minutes": None, "eta_timestamp": None})
    dist_km = haversine_distance(lat, lng, target_lat, target_lng)
    assignment.estimated_travel_distance_km = round(dist_km, 1)
    
    # Calculate ETA in minutes (assuming 25 km/h rural transit)
    eta_minutes = max(1, int(dist_km * 2.4))
    assignment.estimated_arrival_minutes = eta_minutes
    assignment.eta_timestamp = timezone.now() + timezone.timedelta(minutes=eta_minutes)
    assignment.save(update_fields=['current_operator_lat', 'current_operator_lng', 'estimated_travel_distance_km', 'estimated_arrival_minutes', 'eta_timestamp'])

    # Also update operator profile current coords
    assignment.operator.current_latitude = lat
    assignment.operator.current_longitude = lng
    assignment.operator.location_updated_at = timezone.now()
    assignment.operator.save(update_fields=['current_latitude', 'current_longitude', 'location_updated_at', 'updated_at'])

    return Response({
        "assignment_id": assignment.id,
        "status": assignment.status,
        "current_lat": lat,
        "current_lng": lng,
        "estimated_travel_distance_km": assignment.estimated_travel_distance_km,
        "estimated_arrival_minutes": eta_minutes,
        "eta_timestamp": assignment.eta_timestamp.isoformat()
    })


@api_view(['GET'])
@permission_classes([permissions.IsAuthenticated])
def get_job_tracking_data_view(request, pk):
    """
    Returns authorized live location, pickup waypoint, destination waypoint, 
    and route ETA for the Operator, Farmer, Machine Owner, or Admin.
    """
    user = request.user
    try:
        assignment = OperatorJobAssignment.objects.select_related(
            'booking', 'booking__equipment', 'booking__equipment__owner', 'booking__farmer', 'operator'
        ).get(pk=pk)
    except OperatorJobAssignment.DoesNotExist:
        return Response({"error": "Job assignment not found."}, status=status.HTTP_404_NOT_FOUND)

    # Stakeholder authorization check
    is_operator = (assignment.operator.user == user)
    is_farmer = (assignment.booking.farmer == user)
    is_owner = (assignment.booking.equipment.owner == user)
    is_admin = (user.role == 'Admin')

    if not (is_operator or is_farmer or is_owner or is_admin):
        return Response({"error": "Unauthorized access to job tracking data."}, status=status.HTTP_403_FORBIDDEN)

    if assignment.booking.status in TERMINAL_BOOKING_STATUSES and assignment.status in OP_ACTIVE_ASSIGNMENT_STATES and not (assignment.booking.status == 'Completed' and assignment.status in {'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'}):
        return Response({"error": "Booking is terminal; this assignment requires reconciliation."}, status=status.HTTP_409_CONFLICT)

    # Do not expose the Operator's live position/contact or farm route before they accept.
    if assignment.status not in {
        'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
        'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN', 'COMPLETED',
    }:
        return Response({"error": "Live tracking is available after the Operator accepts the assignment."}, status=status.HTTP_409_CONFLICT)

    return Response({
        "assignment_id": assignment.id,
        "booking_id": assignment.booking.id,
        "status": assignment.status,
        "machine_title": assignment.booking.equipment.title,
        "operator": {
            "name": assignment.operator.full_name or assignment.operator.user.username,
            "phone": assignment.operator.phone or assignment.operator.user.phone_number,
            "rating": assignment.operator.user.reliability_score,
            "current_latitude": (float(assignment.current_operator_lat) if assignment.current_operator_lat is not None else None),
            "current_longitude": (float(assignment.current_operator_lng) if assignment.current_operator_lng is not None else None),
        },
        "pickup": {
            "address": assignment.pickup_address,
            "latitude": (float(assignment.pickup_latitude) if assignment.pickup_latitude is not None else None),
            "longitude": (float(assignment.pickup_longitude) if assignment.pickup_longitude is not None else None),
            "owner_name": assignment.booking.equipment.owner.username,
            "owner_phone": assignment.booking.equipment.owner.phone_number
        },
        "destination": {
            "address": assignment.destination_address,
            "latitude": (float(assignment.destination_latitude) if assignment.destination_latitude is not None else None),
            "longitude": (float(assignment.destination_longitude) if assignment.destination_longitude is not None else None),
            "farmer_name": assignment.booking.farmer.username,
            "farmer_phone": assignment.booking.farmer.phone_number
        },
        "eta": {
            "distance_km": assignment.estimated_travel_distance_km,
            "minutes": assignment.estimated_arrival_minutes,
            "timestamp": assignment.eta_timestamp.isoformat() if assignment.eta_timestamp else None
        },
        "milestones": {
            "requested_at": assignment.requested_at,
            "accepted_at": assignment.accepted_at,
            "pickup_arrival_at": assignment.pickup_arrival_at,
            "machine_collected_at": assignment.machine_collected_at,
            "farm_arrival_at": assignment.farm_arrival_at,
            "work_started_at": assignment.work_started_at,
            "completed_at": assignment.completed_at
        }
    })


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def owner_request_operator_view(request, booking_id):
    """
    Machine Owner workflow:
    Machine Owner lists or manages equipment and requests an Operator when needed.
    Identifies equipment pickup location and requirements -> AI finds nearby eligible Operators
    -> sends job requests -> selected Operator accepts -> Owner and Farmer receive updates.
    Prevents duplicate assignments if active request already exists.
    """
    user = request.user
    try:
        booking = Booking.objects.select_related('equipment', 'equipment__owner', 'farmer').get(pk=booking_id)
    except Booking.DoesNotExist:
        return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)

    # Permission check: Machine Owner or Admin
    if booking.equipment.owner != user and user.role != 'Admin':
        return Response({"error": "Only the machine owner or Admin can request an operator for this equipment."}, status=status.HTTP_403_FORBIDDEN)

    if booking.status not in {'Approved', 'Awaiting Dispatch'}:
        return Response({"error": "Owner approval is required before operator dispatch."}, status=status.HTTP_409_CONFLICT)
    if not booking.requires_operator:
        return Response({"error": "The Farmer did not request an operator for this booking."}, status=status.HTTP_409_CONFLICT)

    # Avoid duplicate active operator request
    existing_active = OperatorJobAssignment.objects.filter(
        booking=booking, status__in=OP_ACTIVE_ASSIGNMENT_STATES,
    ).exclude(status='REQUESTED', expires_at__lte=timezone.now()).first()

    if existing_active:
        return Response({
            "message": f"An active operator assignment (#{existing_active.id}) already exists in status '{existing_active.status}'.",
            "assignment": OperatorJobAssignmentSerializer(existing_active, context={'request': request}).data
        }, status=status.HTTP_200_OK)

    assignment = dispatch_booking_to_matching_operators(booking)
    if assignment:
        Notification.objects.create(
            user=booking.farmer,
            content=f"Machine owner {user.username} requested an operator for Booking #{booking.id}. AI match initiated."
        )
        return Response(OperatorJobAssignmentSerializer(assignment, context={'request': request}).data, status=status.HTTP_201_CREATED)
    else:
        return Response({
            'message': 'Searching for Operator...',
            'status': 'SEARCHING_FOR_OPERATOR',
            'operator_matching_status': 'Searching for Operator...',
            'assignment': None,
        }, status=status.HTTP_202_ACCEPTED)
