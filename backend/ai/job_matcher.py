"""Date-specific nearest-neighbour operator eligibility and ranking."""
import math
from datetime import timedelta
from django.conf import settings
from django.db.models import Q
from django.utils import timezone
from api.models import OperatorProfile, OperatorJobAssignment
from api.machinery_categories import canonical_machinery_category

ACTIVE = ('REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
          'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN')
PHYSICALLY_BUSY = ('TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
                   'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN')


def haversine_distance(lat1, lon1, lat2, lon2):
    try:
        lat1, lon1, lat2, lon2 = map(float, (lat1, lon1, lat2, lon2))
        if not all(map(math.isfinite, (lat1, lon1, lat2, lon2))) or not (-90 <= lat1 <= 90 and -90 <= lat2 <= 90 and -180 <= lon1 <= 180 and -180 <= lon2 <= 180):
            return float('inf')
    except (ValueError, TypeError):
        return float('inf')
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    delta_phi, delta_lambda = math.radians(lat2-lat1), math.radians(lon2-lon1)
    a = math.sin(delta_phi / 2)**2 + math.cos(phi1)*math.cos(phi2)*math.sin(delta_lambda / 2)**2
    return 6371.0 * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0, 1-a)))


def search_radii():
    return sorted({float(r) for r in settings.OPERATOR_SEARCH_RADII_KM if math.isfinite(float(r)) and float(r) > 0})


def category_supported(profile, category):
    """Match canonical categories and known synonyms without inventing skills."""
    requested = canonical_machinery_category(category)
    supported = profile.supported_machinery
    return bool(requested and isinstance(supported, list) and any(
        canonical_machinery_category(item) == requested for item in supported
    ))


def location_is_fresh(profile):
    now = timezone.now()
    timestamp = profile.location_updated_at
    return bool(timestamp and now - timedelta(minutes=15) <= timestamp <= now)


def operator_eligible(profile, booking):
    # Presence flags describe an Operator's current state, not a future reservation.
    # The matcher separately enforces actual schedule conflicts; verification, a fresh
    # location, and an explicit category match remain required here.
    if not (profile.verification_status == 'Verified'
            and profile.user.is_active and profile.user.role == 'Operator'
            and category_supported(profile, booking.equipment.category) and location_is_fresh(profile)):
        return False
    pickup = haversine_distance(profile.current_latitude, profile.current_longitude,
                                booking.equipment.location_latitude, booking.equipment.location_longitude)
    route = haversine_distance(booking.equipment.location_latitude, booking.equipment.location_longitude,
                               booking.farm_latitude, booking.farm_longitude)
    radii = search_radii()
    try:
        radius = float(profile.service_radius_km)
    except (TypeError, ValueError):
        return False
    return bool(radii and math.isfinite(radius) and radius > 0 and pickup <= min(radius, radii[-1]) and route <= radius)


def schedule_conflicts(profile, booking, *, exclude_assignment_id=None):
    now = timezone.now()
    # Expired offers no longer reserve an operator. Never infer that ambiguous
    # completed-booking assignments were safely resolved; they remain auditable.
    qs = OperatorJobAssignment.objects.filter(operator=profile, status__in=ACTIVE).exclude(
        booking__status__in=('Cancelled', 'Rejected')).exclude(
        status='REQUESTED', expires_at__lte=now).exclude(
        status='ACCEPTED', booking__end_date__lte=now).exclude(
        booking__equipment_returned_at__isnull=False)
    if exclude_assignment_id:
        qs = qs.exclude(pk=exclude_assignment_id)
    elif getattr(booking, 'pk', None):
        qs = qs.exclude(booking_id=booking.pk)
    overlapping = Q(booking__start_date__lt=booking.end_date, booking__end_date__gt=booking.start_date)
    overdue_physical = Q(status__in=PHYSICALLY_BUSY, booking__end_date__lte=now)
    return qs.filter(overlapping | overdue_physical).exists()


def rank_matching_operators_for_booking(booking, max_results=5, exclude_operator_ids=None):
    radii = search_radii()
    if not radii:
        return []
    candidates = OperatorProfile.objects.select_related('user').filter(
        verification_status='Verified',
        current_latitude__isnull=False, current_longitude__isnull=False,
        user__is_active=True, user__role='Operator')
    excluded = set(exclude_operator_ids or ())
    results = []
    for profile in candidates:
        if profile.id in excluded or not operator_eligible(profile, booking) or schedule_conflicts(profile, booking):
            continue
        dist = haversine_distance(profile.current_latitude, profile.current_longitude,
                                  booking.equipment.location_latitude, booking.equipment.location_longitude)
        route = haversine_distance(booking.equipment.location_latitude, booking.equipment.location_longitude,
                                   booking.farm_latitude, booking.farm_longitude)
        tier = next(radius for radius in radii if dist <= radius)
        results.append({'operator': profile, 'distance_km': round(dist, 1), '_distance': dist,
                        'search_radius_km': tier, 'distance_to_farm_km': round(route, 1),
                        'estimated_travel_minutes': max(5, int((dist + route)*3)),
                        'score': round(max(0, 100 - dist), 1), 'machinery_match': True})
    results.sort(key=lambda item: (item['search_radius_km'], item['_distance'], item['operator'].id))
    for result in results:
        result.pop('_distance')
    return results if max_results is None else results[:max_results]
