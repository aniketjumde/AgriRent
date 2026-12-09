import math
from datetime import datetime
from django.utils import timezone
from api.models import OperatorProfile, OperatorJobAssignment

def haversine_distance(lat1, lon1, lat2, lon2):
    """
    Calculate the great circle distance in kilometers between two points 
    on the earth (specified in decimal degrees).
    """
    try:
        lat1, lon1, lat2, lon2 = float(lat1), float(lon1), float(lat2), float(lon2)
    except (ValueError, TypeError):
        return 9999.0

    R = 6371.0 # Earth's radius in kilometers
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    a = (math.sin(delta_phi / 2.0) ** 2 +
         math.cos(phi1) * math.cos(phi2) * (math.sin(delta_lambda / 2.0) ** 2))
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return R * c


def rank_matching_operators_for_booking(booking, max_results=5, exclude_operator_ids=None):
    """
    Rank available verified operators for a specific booking using a weighted scoring model.
    Weights:
      - Machinery match (Required / High priority): 30 pts
      - Distance to pickup location (Proximity): 35 pts
      - Experience & Rating: 20 pts
      - Current Workload / Availability: 15 pts
    """
    equipment = booking.equipment
    pickup_lat = float(equipment.location_latitude)
    pickup_lng = float(equipment.location_longitude)
    # A missing destination is not the pickup location. Do not dispatch a
    # route whose service radius cannot be checked (legacy bookings may lack it).
    if booking.farm_latitude is None or booking.farm_longitude is None:
        return []
    farm_lat = float(booking.farm_latitude)
    farm_lng = float(booking.farm_longitude)
    machine_to_farm_km = haversine_distance(pickup_lat, pickup_lng, farm_lat, farm_lng)
    machinery_type = equipment.category

    # Eligible operators: verified, active, available AND online
    candidates = OperatorProfile.objects.select_related('user').filter(
        verification_status='Verified',
        is_available=True,
        is_online=True,
        current_latitude__isnull=False,
        current_longitude__isnull=False,
        user__is_active=True,
        user__role='Operator'
    )

    excluded_ids = set(exclude_operator_ids or [])
    scored_operators = []

    for op in candidates:
        if op.id in excluded_ids:
            continue
        # Check active overlapping assignments
        overlapping = OperatorJobAssignment.objects.filter(
            operator=op,
            status__in=['REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
                        'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS'],
            booking__start_date__lt=booking.end_date,
            booking__end_date__gt=booking.start_date,
        ).exclude(booking=booking).exists()

        if overlapping:
            # Operator is actively busy on another field job
            continue

        # 1. Machinery Match
        supported = op.supported_machinery or []
        # Certification/category compatibility is a hard eligibility rule.
        if machinery_type not in supported:
            continue
        machinery_score = 30.0

        # 2. Distance to pickup location
        dist_km = haversine_distance(op.current_latitude, op.current_longitude, pickup_lat, pickup_lng)
        if dist_km > op.service_radius_km or machine_to_farm_km > op.service_radius_km:
            continue

        # Closer gets higher score, up to 35 pts; farm route burden is a tie-breaker.
        dist_score = max(0.0, 35.0 - (dist_km * 0.7) - (machine_to_farm_km * 0.15))

        # 3. Experience & Reliability Score
        exp_score = min(10.0, float(op.experience_years) * 1.5)
        rel_score = float(getattr(op, 'reliability_score', 4.8) or 4.8) * 2.0 # out of 10
        quality_score = exp_score + rel_score

        # Prefer operators with fewer existing assignments; overlapping work was
        # excluded above and non-overlapping work remains schedulable.
        workload_count = op.job_assignments.filter(status__in=[
            'REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
            'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS'
        ]).count()
        workload_score = max(5.0, 15.0 - (2.0 * workload_count))

        total_score = round(machinery_score + dist_score + quality_score + workload_score, 1)

        scored_operators.append({
            'operator': op,
            'distance_km': round(dist_km, 1),
            '_distance_for_sort': dist_km,
            'distance_to_farm_km': round(machine_to_farm_km, 1),
            'estimated_travel_minutes': max(5, int((dist_km + machine_to_farm_km) * 3)), # approx 20 km/h rural speed
            'score': total_score,
            'machinery_match': (machinery_type in supported)
        })

    # Dispatch the closest eligible operator; score is a tie-breaker.
    scored_operators.sort(key=lambda x: (x['_distance_for_sort'], -x['score'], x['operator'].id))
    for candidate in scored_operators:
        candidate.pop('_distance_for_sort')
    return scored_operators[:max_results]
