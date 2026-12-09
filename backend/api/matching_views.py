from rest_framework import status, permissions
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from ai.equipment_matcher import find_and_rank_equipment_and_operators
from .booking_services import BookingWorkflowError, parse_bool, parse_decimal, parse_booking_window


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def ai_match_equipment_and_operator_view(request):
    """Return schedule-aware, privacy-safe ranked equipment/operator choices."""
    if request.user.role not in {'Farmer', 'Admin'}:
        return Response({"error": "Only Farmers can request booking matches."}, status=status.HTTP_403_FORBIDDEN)
    if not hasattr(request.data, 'get'):
        return Response({"error": "Matching request body must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
    data = request.data
    try:
        farming_operation = str(data.get('farming_operation', 'Land Preparation')).strip()
        if not farming_operation or len(farming_operation) > 100:
            raise BookingWorkflowError('farming_operation must contain 1 to 100 characters.', 400)
        land_size = float(parse_decimal(data.get('land_size', data.get('land_size_acres', 2.0)), 'land_size', minimum=0.01, maximum=10000))
        requires_operator = parse_bool(data.get('requires_operator'), 'requires_operator', default=True)
        max_budget = float(parse_decimal(data.get('max_budget'), 'max_budget', minimum=0.01, required=False)) if data.get('max_budget') else None
        max_radius_km = float(parse_decimal(data.get('max_radius_km', 100.0), 'max_radius_km', minimum=0.1, maximum=500))
        farmer_lat = float(parse_decimal(data.get('farmer_lat', data.get('latitude')), 'farmer_lat', minimum=-90, maximum=90))
        farmer_lng = float(parse_decimal(data.get('farmer_lng', data.get('longitude')), 'farmer_lng', minimum=-180, maximum=180))
        start_dt, end_dt, duration_hours = parse_booking_window(data.get('start_date'), data.get('end_date'))
    except BookingWorkflowError as exc:
        return Response({"error": str(exc.detail)}, status=exc.status_code)

    try:
        result = find_and_rank_equipment_and_operators(
            farming_operation=farming_operation,
            farmer_lat=farmer_lat,
            farmer_lng=farmer_lng,
            start_date_str=start_dt.isoformat(),
            end_date_str=end_dt.isoformat(),
            crop_type=data.get('crop_type'),
            land_size_acres=land_size,
            duration_hours=duration_hours,
            preferred_category=data.get('preferred_category') or data.get('category'),
            requires_operator=requires_operator,
            max_budget=max_budget,
            max_radius_km=max_radius_km,
        )
        return Response(result, status=status.HTTP_200_OK)
    except (TypeError, ValueError) as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
