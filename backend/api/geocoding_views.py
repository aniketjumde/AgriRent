"""User-initiated Nominatim geocoding; never persist search text or coordinates."""
from datetime import timedelta
import requests
from django.conf import settings
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from .booking_services import BookingWorkflowError, parse_decimal
from .models import GeocodingRateLimit


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def geocode_view(request):
    if request.user.role not in {'Farmer', 'Owner'}:
        return Response({'error': 'Only Farmers and Owners can use location geocoding.'}, status=403)
    if not hasattr(request.data, 'get'):
        return Response({'error': 'Expected a JSON object.'}, status=400)
    kind = request.data.get('action')
    params = {'format': 'jsonv2', 'addressdetails': 1}
    if kind == 'reverse':
        try:
            lat = parse_decimal(request.data.get('latitude'), 'latitude', minimum=-90, maximum=90)
            lng = parse_decimal(request.data.get('longitude'), 'longitude', minimum=-180, maximum=180)
        except BookingWorkflowError as exc:
            return Response({'error': str(exc.detail)}, status=400)
        params.update(lat=str(lat), lon=str(lng), zoom=18)
    elif kind == 'search':
        query = str(request.data.get('query') or '').strip()
        if len(query) < 3 or len(query) > 200:
            return Response({'error': 'Enter an address between 3 and 200 characters.'}, status=400)
        params.update(q=query, limit=5)
    else:
        return Response({'error': 'action must be search or reverse.'}, status=400)

    base = getattr(settings, 'GEOCODING_BASE_URL', '').rstrip('/')
    if not base.startswith('https://'):
        return Response({'error': 'Address lookup is not configured. Enter an address manually.'}, status=503)
    # Atomic conditional update gates the entire application (when all instances
    # share this database), not just an individual browser or worker.
    now = timezone.now()
    GeocodingRateLimit.objects.get_or_create(pk=1, defaults={'next_allowed_at': now})
    reserved = GeocodingRateLimit.objects.filter(pk=1, next_allowed_at__lte=now).update(
        next_allowed_at=now + timedelta(seconds=1.1)
    )
    if not reserved:
        response = Response({'error': 'Address lookup is busy. Please retry in a moment.'}, status=429)
        response['Retry-After'] = '2'
        return response
    try:
        result = requests.get(f'{base}/{kind}', params=params, timeout=8, allow_redirects=False,
            headers={'User-Agent': settings.GEOCODING_USER_AGENT, 'Accept': 'application/json'})
        result.raise_for_status()
        data = result.json()
        if kind == 'reverse':
            address = data.get('display_name') if isinstance(data, dict) else None
            if not isinstance(address, str) or not address.strip():
                return Response({'error': 'No readable address was found for this point.'}, status=404)
            payload = {'address': address.strip()}
        else:
            if not isinstance(data, list):
                raise ValueError('Unexpected provider response')
            items = []
            for item in data[:5]:
                try:
                    lat = float(item['lat']); lng = float(item['lon'])
                    name = item['display_name']
                    if not isinstance(name, str) or not name.strip() or not (-90 <= lat <= 90 and -180 <= lng <= 180):
                        continue
                    items.append({'latitude': lat, 'longitude': lng, 'address': name.strip()})
                except (KeyError, TypeError, ValueError):
                    continue
            payload = {'results': items}
    except (requests.RequestException, ValueError, TypeError):
        return Response({'error': 'Address lookup failed. Keep the coordinates and enter an address manually.'}, status=502)
    response = Response(payload)
    response['Cache-Control'] = 'no-store'
    return response
