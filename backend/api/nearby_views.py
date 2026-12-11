import math
from datetime import timedelta

from django.utils import timezone
from rest_framework import status, permissions
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from django.db.models import Q

from .models import Equipment, Booking, OperatorProfile
from .machinery_categories import canonical_machinery_category
from .reservation_rules import conflicting_reservations, availability as schedule_status, next_available, buffer_delta
from .booking_services import (
    BookingWorkflowError, quote_snapshot_for_request,
)
from .serializers import EquipmentSerializer
from .pricing_engine import (
    haversine_distance,
    get_farming_season,
    calculate_seasonal_factor,
    calculate_local_demand_factor
)


@api_view(['GET'])
@permission_classes([permissions.AllowAny])
def nearby_equipment_view(request):
    """
    Returns agricultural equipment filtered by:
    - GPS location & radius (5, 10, 25, 50, or custom km)
    - Category (Tractor, Harvester, Rotavator, Seeder, Sprayer, etc.)
    - Price range (max_price)
    - Availability status (available, busy, all)
    - Slot booking conflicts for given start_date & end_date
    - Sorting by distance, price, or rating
    - Dynamic live pricing estimate and operator availability in the cluster
    """
    try:
        farmer_lat = float(request.query_params.get('lat'))
        farmer_lng = float(request.query_params.get('lng'))
        radius_km = float(request.query_params.get('radius', 50))
    except (ValueError, TypeError):
        return Response({"error": "lat, lng and radius must be valid numbers."}, status=status.HTTP_400_BAD_REQUEST)
    if (
        not math.isfinite(farmer_lat) or not math.isfinite(farmer_lng) or not math.isfinite(radius_km)
        or not (-90 <= farmer_lat <= 90 and -180 <= farmer_lng <= 180)
        or radius_km < 0 or radius_km > 500
    ):
        return Response({"error": "Coordinates or search radius are out of range."}, status=status.HTTP_400_BAD_REQUEST)
    category = request.query_params.get('category', '').strip()
    canonical_category = canonical_machinery_category(category) if category and category.casefold() != 'all' else None
    max_price = request.query_params.get('max_price')
    availability = request.query_params.get('availability', 'all')  # all, available, busy
    search = request.query_params.get('search', '').strip().lower()
    sort_by = request.query_params.get('sort_by', 'distance')  # distance, price_low, price_high, rating
    start_date_str = request.query_params.get('start_date')
    end_date_str = request.query_params.get('end_date')

    # Date range parsing for conflict checks; malformed partial ranges must not
    # silently turn an availability search into an unfiltered search.
    start_date = None
    end_date = None
    if start_date_str or end_date_str:
        if not start_date_str or not end_date_str:
            return Response({"error": "Both start_date and end_date are required together."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            from .booking_services import parse_booking_window
            start_date, end_date, _duration = parse_booking_window(start_date_str, end_date_str)
        except BookingWorkflowError as exc:
            return Response({"error": str(exc.detail)}, status=exc.status_code)

    queryset = Equipment.objects.filter(approval_status='Approved').select_related('owner')

    # Check category
    if category and category.casefold() != 'all':
        queryset = queryset.filter(category=canonical_category) if canonical_category else queryset.none()

    # Search filter
    if search:
        queryset = queryset.filter(
            Q(title__icontains=search) |
            Q(description__icontains=search) |
            Q(category__icontains=search) |
            Q(address__icontains=search)
        )

    # Max price filter
    if max_price:
        try:
            max_price_value = float(max_price)
        except (ValueError, TypeError):
            return Response({"error": "max_price must be a valid number."}, status=status.HTTP_400_BAD_REQUEST)
        if not math.isfinite(max_price_value) or max_price_value <= 0:
            return Response({"error": "max_price must be greater than zero and finite."}, status=status.HTTP_400_BAD_REQUEST)
        queryset = queryset.filter(rental_price_per_hour__lte=max_price_value)
    if availability not in {'all', 'available', 'busy'}:
        return Response({"error": "availability must be all, available, or busy."}, status=status.HTTP_400_BAD_REQUEST)
    if sort_by not in {'distance', 'price_low', 'price_high', 'rating'}:
        return Response({"error": "sort_by must be distance, price_low, price_high, or rating."}, status=status.HTTP_400_BAD_REQUEST)

    results = []

    # Operator availability is a real, local signal, not a global count of merely
    # online profiles. Matching below uses stricter schedule/category eligibility.
    online_operators_count = sum(
        1 for operator in OperatorProfile.objects.filter(
            is_online=True, is_available=True,
            current_latitude__isnull=False, current_longitude__isnull=False,
            verification_status='Verified', user__is_active=True, user__role='Operator'
        )
        if (not radius_km or haversine_distance(
            farmer_lat, farmer_lng, operator.current_latitude, operator.current_longitude
        ) <= radius_km)
    )

    season_name = get_farming_season(start_date)
    preview_start = start_date or timezone.now()
    # Without a selected schedule, filters and badges describe the current instant.
    preview_end = end_date or (preview_start + timedelta(seconds=1))

    for eq in queryset:
        dist = haversine_distance(farmer_lat, farmer_lng, eq.location_latitude, eq.location_longitude)
        if radius_km and dist > radius_km:
            continue

        availability_status = schedule_status(eq, preview_start, preview_end)
        effective_available = availability_status == 'Available'
        is_slot_conflicted = not effective_available and eq.is_available

        if availability == 'available' and not effective_available:
            continue
        elif availability == 'busy' and effective_available:
            continue

        # Dynamic pricing preview parameters
        seasonal_factor, seasonal_reason = calculate_seasonal_factor(season_name, eq.category)
        demand_factor, demand_level, demand_reason = calculate_local_demand_factor(
            eq, preview_start, preview_end
        )

        hourly_rate = float(eq.rental_price_per_hour)
        daily_rate = round(hourly_rate * 8.0, 2)

        # Equipment serialization details
        data = EquipmentSerializer(eq).data
        data['distance_km'] = dist
        data['is_slot_conflicted'] = is_slot_conflicted
        data['effective_available'] = effective_available
        data['availability_status'] = availability_status
        data['availability_start'] = preview_start.isoformat()
        data['availability_end'] = preview_end.isoformat()
        data['rental_price_per_day'] = daily_rate
        data['operator_available'] = (online_operators_count > 0)
        data['operator_charge_per_hour'] = 150.0
        data['operator_charge_per_day'] = 1200.0
        data['delivery_charge_estimate'] = round(max(200.0, dist * 20.0), 2)  # ₹20/km transport
        data['pricing_factors'] = {
            'season_name': season_name,
            'seasonal_factor': seasonal_factor,
            'seasonal_reason': seasonal_reason,
            'demand_level': demand_level,
            'demand_factor': demand_factor,
            'demand_reason': demand_reason
        }

        results.append(data)

    # Sorting
    if sort_by == 'price_low':
        results.sort(key=lambda x: float(x.get('rental_price_per_hour', 0)))
    elif sort_by == 'price_high':
        results.sort(key=lambda x: float(x.get('rental_price_per_hour', 0)), reverse=True)
    elif sort_by == 'rating':
        results.sort(key=lambda x: float(x.get('average_rating', 0) or 0), reverse=True)
    else:  # default 'distance'
        results.sort(key=lambda x: x.get('distance_km', 99999))

    return Response({
        "farmer_location": {
            "latitude": farmer_lat,
            "longitude": farmer_lng,
            "radius_km": radius_km
        },
        "total_found": len(results),
        "results": results
    })


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def calculate_price_quote_view(request):
    """Create a persisted, Farmer-owned 15-minute quote snapshot."""
    if request.user.role not in {'Farmer', 'Admin'}:
        return Response({"error": "Only Farmers can request booking quotes."}, status=status.HTTP_403_FORBIDDEN)
    if not hasattr(request.data, 'get'):
        return Response({"error": "Quote request body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        quote, _snapshot = quote_snapshot_for_request(request.user, request.data)
        return Response(quote, status=status.HTTP_200_OK)
    except BookingWorkflowError as exc:
        return Response({"error": str(exc.detail)}, status=exc.status_code)
    except Equipment.DoesNotExist:
        return Response({"error": "Approved equipment listing not found."}, status=status.HTTP_404_NOT_FOUND)
    except (TypeError, ValueError) as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except Exception:
        return Response({"error": "Failed to compute the booking quote."}, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def validate_cart_booking_view(request):
    """Reprice every cart item and issue a new persisted quote for each one."""
    if request.user.role not in {'Farmer', 'Admin'}:
        return Response({"error": "Only Farmers can validate booking carts."}, status=status.HTTP_403_FORBIDDEN)
    if not hasattr(request.data, 'get'):
        return Response({"error": "Cart validation body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    items = request.data.get('items', [])
    if not items and request.data.get('equipment_id'):
        items = [request.data]
    if not isinstance(items, list) or not items:
        return Response({"error": "items must contain at least one booking request."}, status=status.HTTP_400_BAD_REQUEST)
    if len(items) > 10:
        return Response({"error": "A booking cart can contain at most 10 items."}, status=status.HTTP_400_BAD_REQUEST)

    validated_items = []
    total_cart_amount = 0.0
    has_unavailable_items = False
    try:
        for item in items:
            if not isinstance(item, dict):
                raise BookingWorkflowError('Each cart item must be an object.', 400)
            quote_request = dict(request.data)
            quote_request.pop('items', None)
            quote_request.update(item)
            quote, _snapshot = quote_snapshot_for_request(request.user, quote_request)
            breakdown = quote['pricing_breakdown']
            available = bool(quote['is_available'])
            if not available:
                has_unavailable_items = True
            total_cart_amount += float(breakdown['estimated_total'])
            validated_items.append({
                **quote['farmer_location'],
                'farmer_lat': quote['farmer_location']['latitude'],
                'farmer_lng': quote['farmer_location']['longitude'],
                'farm_address': quote_request.get('farm_address') or quote_request.get('farmer_address') or '',
                'quote_id': quote['quote_id'],
                'quote_expires_at': quote['quote_expires_at'],
                'equipment_id': quote['equipment_id'],
                'equipment_title': quote['equipment_title'],
                'equipment_category': quote['equipment_category'],
                'equipment_image': quote['equipment_image'],
                'owner_id': quote['owner_id'],
                'owner_name': quote['owner_name'],
                'distance_km': quote['distance_km'],
                'farming_operation': quote['farming_operation'],
                'acreage': quote['acreage'],
                'start_date': quote['start_date'],
                'end_date': quote['end_date'],
                'rental_type': quote['rental_type'],
                'duration': quote['duration'],
                'hourly_rate': breakdown['unit_base_rate'] if quote['rental_type'] == 'hourly' else round(breakdown['unit_base_rate'] / 8.0, 2),
                'daily_rate': breakdown['unit_base_rate'] if quote['rental_type'] == 'daily' else round(breakdown['unit_base_rate'] * 8.0, 2),
                'rental_base_amount': breakdown['raw_base_rental'],
                'season_name': breakdown['season_name'],
                'seasonal_factor': breakdown['seasonal_factor'],
                'seasonal_reason': breakdown['seasonal_reason'],
                'demand_level': breakdown['demand_level'],
                'demand_factor': breakdown['demand_factor'],
                'demand_reason': breakdown['demand_reason'],
                'adjusted_rental': breakdown['adjusted_rental'],
                'demand_adjustment': breakdown['demand_adjustment'],
                'requires_operator': quote_request.get('requires_operator', False),
                'selected_operator_profile': quote_request.get('selected_operator_profile', quote_request.get('operator_id')),
                'operator_charges': breakdown['operator_charges'],
                'operator_explanation': breakdown['operator_explanation'],
                'delivery_option': quote['pricing_breakdown']['delivery_option'],
                'transport_charges': breakdown['transport_charges'],
                'transport_explanation': breakdown['transport_explanation'],
                'insurance_opt_in': quote_request.get('insurance_opt_in', False),
                'insurance_charges': breakdown['insurance_charges'],
                'micro_rental_shared': quote_request.get('micro_rental_shared', False),
                'duration_discount_amount': breakdown['duration_discount_amount'],
                'duration_discount_reason': breakdown['duration_discount_reason'],
                'shared_coop_discount': breakdown['shared_coop_discount'],
                'total_discounts': breakdown['total_discounts'],
                'gst_tax': breakdown['taxes_amount'],
                'item_total': breakdown['estimated_total'],
                'is_available': available,
                'has_conflict': quote['has_conflict'],
                'next_available_start': quote['next_available_start'],
                'conflict_warning': quote['conflict_message'],
            })
    except BookingWorkflowError as exc:
        return Response({"error": str(exc.detail)}, status=exc.status_code)
    except Equipment.DoesNotExist:
        return Response({"error": "One or more approved equipment listings were not found."}, status=status.HTTP_404_NOT_FOUND)
    except (TypeError, ValueError) as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response({
        "valid": not has_unavailable_items,
        "items": validated_items,
        "total_cart_amount": round(total_cart_amount, 2),
        "currency": "INR",
        "has_conflicts": has_unavailable_items,
    })


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def check_equipment_availability_view(request):
    """Check a future date interval without leaking other Farmers' reservation records."""
    if request.user.role not in {'Farmer', 'Owner', 'Admin'}:
        return Response({"error": "Only Farmers, Owners, or Admins can check equipment availability."}, status=status.HTTP_403_FORBIDDEN)
    if not hasattr(request.data, 'get'):
        return Response({"error": "Availability request body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    equipment_raw = request.data.get('equipment_id') or request.data.get('equipment')
    try:
        equipment_id = int(equipment_raw)
    except (ValueError, TypeError):
        return Response({"error": "equipment_id must be an integer."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        from .booking_services import parse_booking_window
        start_dt, end_dt, _duration = parse_booking_window(
            request.data.get('start_date'), request.data.get('end_date')
        )
    except BookingWorkflowError as exc:
        return Response({"error": str(exc.detail)}, status=exc.status_code)

    try:
        equipment = Equipment.objects.get(pk=equipment_id, approval_status='Approved')
    except Equipment.DoesNotExist:
        return Response({"error": f"Equipment #{equipment_id} not found."}, status=status.HTTP_404_NOT_FOUND)
    if request.user.role == 'Owner' and equipment.owner_id != request.user.id:
        return Response({"error": "Owners may only check availability for their own listings."}, status=status.HTTP_403_FORBIDDEN)

    if not equipment.is_available:
        return Response({
            "available": False,
            "status": "Under Maintenance",
            "next_available_start": None,
            "next_available_end": None,
            "equipment_id": equipment.id,
            "equipment_title": equipment.title,
            "reason": "MAINTENANCE_OR_UNAVAILABLE",
            "message": "This machine is currently marked unavailable by its owner."
        }, status=status.HTTP_200_OK)

    conflicts = conflicting_reservations(equipment, start_dt, end_dt)
    has_conflict = conflicts.exists()
    current_status = schedule_status(equipment, start_dt, end_dt)
    suggestion = next_available(equipment, start_dt, end_dt) if has_conflict else start_dt
    return Response({
        "available": not has_conflict,
        "status": current_status,
        "next_available_start": suggestion.isoformat() if suggestion else None,
        "next_available_end": (suggestion + (end_dt - start_dt)).isoformat() if suggestion else None,
        "transport_buffer_minutes": int(buffer_delta().total_seconds() / 60),
        "equipment_id": equipment.id,
        "equipment_title": equipment.title,
        "start_date": start_dt.isoformat(),
        "end_date": end_dt.isoformat(),
        "has_conflict": has_conflict,
        "conflict_count": conflicts.count(),
        "conflicts": [],
        "message": "Equipment is available for the selected dates." if not has_conflict else "The requested dates conflict with a reservation or a machine not yet returned."
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def equipment_calendar_view(request):
    """Hourly start options for one day; never expose booking identities."""
    if request.user.role not in {'Farmer', 'Owner', 'Admin'}:
        return Response({'error': 'Not authorized.'}, status=403)
    if not hasattr(request.data, 'get'):
        return Response({'error': 'Calendar request body must be a JSON object.'}, status=400)
    try:
        from datetime import datetime
        equipment = Equipment.objects.get(pk=int(request.data.get('equipment_id')), approval_status='Approved')
        day_start = datetime.fromisoformat(str(request.data.get('day_start')).replace('Z', '+00:00'))
        hours = float(request.data.get('duration_hours'))
        if timezone.is_naive(day_start) or not math.isfinite(hours) or not 0 < hours <= 24 * 90:
            raise ValueError()
        if day_start < timezone.now() - timedelta(days=1) or day_start > timezone.now() + timedelta(days=366):
            raise ValueError()
    except (Equipment.DoesNotExist, TypeError, ValueError, OverflowError):
        return Response({'error': 'Provide an approved equipment ID, timezone-aware day_start and valid duration (up to 90 days).'}, status=400)
    if request.user.role == 'Owner' and equipment.owner_id != request.user.id:
        return Response({'error': 'Not authorized.'}, status=403)
    slots = []
    for hour in range(24):
        start = day_start + timedelta(hours=hour)
        end = start + timedelta(hours=hours)
        status_text = schedule_status(equipment, start, end) if start > timezone.now() else 'Past'
        slots.append({'start': start.isoformat(), 'end': end.isoformat(), 'status': status_text,
                      'available': status_text == 'Available'})
    suggested = next_available(equipment, max(day_start, timezone.now() + timedelta(minutes=1)),
                               max(day_start, timezone.now() + timedelta(minutes=1)) + timedelta(hours=hours))
    return Response({'slots': slots, 'next_available_start': suggested.isoformat() if suggested else None,
                     'transport_buffer_minutes': int(buffer_delta().total_seconds() / 60)})
