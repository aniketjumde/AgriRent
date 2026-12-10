"""Shared booking validation, quote snapshots and atomic reservation services."""

import math
from datetime import datetime
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import APIException

from .models import Booking, BookingQuote, Equipment, Notification, OperatorProfile


ACTIVE_BOOKING_STATUSES = (
    'Pending', 'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress'
)
QUOTE_TTL_MINUTES = 15


class BookingWorkflowError(APIException):
    status_code = 400
    default_detail = 'Booking request could not be processed.'
    default_code = 'booking_error'

    def __init__(self, detail, status_code=None):
        if status_code is not None:
            self.status_code = status_code
        super().__init__(detail)


class SlotUnavailableError(BookingWorkflowError):
    def __init__(self, equipment, start, end):
        self.equipment = equipment
        self.start = start
        self.end = end
        super().__init__('That time has just been booked. Please choose another time.', 409)

    def response_data(self):
        # This is called after the transaction rolls back. In a batch, earlier
        # tentative reservations must not influence the suggested time.
        from .reservation_rules import next_available
        suggestion = next_available(self.equipment, self.start, self.end)
        return {'error': str(self.detail), 'code': 'slot_unavailable',
                'equipment_id': self.equipment.id,
                'next_available_start': suggestion.isoformat() if suggestion else None}


def parse_bool(value, field_name, *, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {'true', '1', 'yes', 'on'}:
            return True
        if normalized in {'false', '0', 'no', 'off', ''}:
            return False
    raise BookingWorkflowError(f"{field_name} must be a boolean.", 400)


def parse_decimal(value, field_name, *, minimum=None, maximum=None, required=True):
    if value in (None, ''):
        if required:
            raise BookingWorkflowError(f"{field_name} is required.", 400)
        return None
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise BookingWorkflowError(f"{field_name} must be a valid number.", 400)
    if not result.is_finite():
        raise BookingWorkflowError(f"{field_name} must be finite.", 400)
    if minimum is not None and result < Decimal(str(minimum)):
        raise BookingWorkflowError(f"{field_name} must be at least {minimum}.", 400)
    if maximum is not None and result > Decimal(str(maximum)):
        raise BookingWorkflowError(f"{field_name} must be at most {maximum}.", 400)
    return result


def parse_coordinate_pair(data, *, require_address=False):
    lat_value = data.get('farm_latitude', data.get('farmer_lat'))
    lng_value = data.get('farm_longitude', data.get('farmer_lng'))
    latitude = parse_decimal(lat_value, 'farmer_lat', minimum=-90, maximum=90)
    longitude = parse_decimal(lng_value, 'farmer_lng', minimum=-180, maximum=180)
    address = str(data.get('farm_address') or data.get('farmer_address') or '').strip()
    if require_address and not address:
        raise BookingWorkflowError('farm_address is required for delivery or operator bookings.', 400)
    if len(address) > 255:
        raise BookingWorkflowError('farm_address must be 255 characters or fewer.', 400)
    return latitude.quantize(Decimal('0.000001')), longitude.quantize(Decimal('0.000001')), address


def parse_booking_window(start_value, end_value):
    if not start_value or not end_value:
        raise BookingWorkflowError('Both start_date and end_date are required.', 400)
    try:
        start = datetime.fromisoformat(str(start_value).replace('Z', '+00:00'))
        end = datetime.fromisoformat(str(end_value).replace('Z', '+00:00'))
    except (ValueError, TypeError, OverflowError):
        raise BookingWorkflowError('start_date and end_date must be valid ISO-8601 datetimes.', 400)
    if timezone.is_naive(start):
        start = timezone.make_aware(start, timezone.get_current_timezone())
    if timezone.is_naive(end):
        end = timezone.make_aware(end, timezone.get_current_timezone())
    if end <= start:
        raise BookingWorkflowError('end_date must be strictly after start_date.', 400)
    if start <= timezone.now():
        raise BookingWorkflowError('start_date must be in the future.', 400)
    duration_hours = (end - start).total_seconds() / 3600.0
    if duration_hours <= 0 or duration_hours > 24 * 90:
        raise BookingWorkflowError('Booking duration must be between one minute and 90 days.', 400)
    return start, end, duration_hours


def normalize_quote_request(data):
    equipment_id = data.get('equipment_id') or data.get('equipment')
    if not equipment_id:
        raise BookingWorkflowError('equipment_id is required.', 400)
    try:
        equipment_id = int(equipment_id)
    except (ValueError, TypeError):
        raise BookingWorkflowError('equipment_id must be an integer.', 400)

    start, end, hours = parse_booking_window(data.get('start_date'), data.get('end_date'))
    rental_type = str(data.get('rental_type') or 'hourly').strip().lower()
    if rental_type not in {'hourly', 'daily'}:
        raise BookingWorkflowError("rental_type must be either 'hourly' or 'daily'.", 400)
    duration = max(1, math.ceil(hours / 24.0)) if rental_type == 'daily' else round(hours, 2)
    if 'duration' in data and data.get('duration') not in (None, ''):
        requested_duration = parse_decimal(data.get('duration'), 'duration', minimum=0.01, maximum=24 * 90)
        tolerance = Decimal('0.02') if rental_type == 'hourly' else Decimal('0.01')
        if abs(requested_duration - Decimal(str(duration))) > tolerance:
            raise BookingWorkflowError('duration must match the selected start_date/end_date interval.', 400)

    acreage = parse_decimal(data.get('acreage', 2), 'acreage', minimum=0.01, maximum=10000)
    requires_operator = parse_bool(data.get('requires_operator'), 'requires_operator', default=False)
    insurance_opt_in = parse_bool(data.get('insurance_opt_in'), 'insurance_opt_in', default=False)
    micro_rental_shared = parse_bool(data.get('micro_rental_shared'), 'micro_rental_shared', default=False)
    delivery_option = str(data.get('delivery_option') or 'Pickup').strip().title()
    if delivery_option not in {'Pickup', 'Delivery'}:
        raise BookingWorkflowError("delivery_option must be 'Pickup' or 'Delivery'.", 400)
    farm_lat, farm_lng, farm_address = parse_coordinate_pair(
        data, require_address=(delivery_option == 'Delivery' or requires_operator)
    )
    farming_operation = str(data.get('farming_operation') or 'Land Preparation').strip()
    if not farming_operation or len(farming_operation) > 100:
        raise BookingWorkflowError('farming_operation must contain 1 to 100 characters.', 400)

    payload = {
        'equipment_id': equipment_id,
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'rental_type': rental_type,
        'duration': duration,
        'acreage': float(acreage),
        'farming_operation': farming_operation,
        'requires_operator': requires_operator,
        'delivery_option': delivery_option,
        'insurance_opt_in': insurance_opt_in,
        'micro_rental_shared': micro_rental_shared,
        'farmer_lat': float(farm_lat),
        'farmer_lng': float(farm_lng),
        'farm_address': farm_address,
    }
    return payload, start, end


def quote_snapshot_for_request(user, data):
    """Validate a quote request, compute server pricing, and persist a 15-minute snapshot."""
    payload, start, end = normalize_quote_request(data)
    from .pricing_engine import generate_equipment_quote

    quote = generate_equipment_quote(
        equipment_id=payload['equipment_id'],
        farmer_lat=payload['farmer_lat'],
        farmer_lng=payload['farmer_lng'],
        start_date_str=payload['start_date'],
        end_date_str=payload['end_date'],
        rental_type=payload['rental_type'],
        duration=payload['duration'],
        acreage=payload['acreage'],
        farming_operation=payload['farming_operation'],
        requires_operator=payload['requires_operator'],
        delivery_option=payload['delivery_option'],
        insurance_opt_in=payload['insurance_opt_in'],
        micro_rental_shared=payload['micro_rental_shared'],
    )
    # Bind the quoted pickup point so an owner edit cannot leave a stale transport price.
    payload['equipment_location'] = quote['equipment_location']
    equipment = Equipment.objects.get(pk=payload['equipment_id'], approval_status='Approved')
    now = timezone.now()
    # Keep quote snapshots bounded without deleting quotes already attached to a booking.
    BookingQuote.objects.filter(booking__isnull=True, expires_at__lt=now).delete()
    expires_at = now + timezone.timedelta(minutes=QUOTE_TTL_MINUTES)
    quote['quote_expires_at'] = expires_at.isoformat()
    snapshot = BookingQuote.objects.create(
        quote_id=quote['quote_id'],
        farmer=user,
        equipment=equipment,
        start_date=start,
        end_date=end,
        payload=payload,
        pricing_breakdown=quote['pricing_breakdown'],
        total_amount=Decimal(str(quote['pricing_breakdown']['estimated_total'])).quantize(Decimal('0.01')),
        expires_at=expires_at,
    )
    quote['quote_id'] = snapshot.quote_id
    quote['quote_expires_at'] = snapshot.expires_at.isoformat()
    return quote, snapshot


def _field_matches_quote(name, request_data, quote_payload):
    if name not in request_data:
        return True
    value = request_data.get(name)
    expected = quote_payload.get(name)
    if name in {'start_date', 'end_date'}:
        try:
            left = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
            right = datetime.fromisoformat(str(expected).replace('Z', '+00:00'))
            if timezone.is_naive(left):
                left = timezone.make_aware(left, timezone.get_current_timezone())
            if timezone.is_naive(right):
                right = timezone.make_aware(right, timezone.get_current_timezone())
            return left == right
        except (TypeError, ValueError):
            return False
    if name in {'requires_operator', 'insurance_opt_in', 'micro_rental_shared'}:
        try:
            return parse_bool(value, name) == bool(expected)
        except BookingWorkflowError:
            return False
    if name in {'farmer_lat', 'farm_latitude', 'farmer_lng', 'farm_longitude', 'acreage', 'duration'}:
        expected_name = {
            'farm_latitude': 'farmer_lat', 'farmer_lng': 'farmer_lng',
            'farm_longitude': 'farmer_lng'
        }.get(name, name)
        try:
            return Decimal(str(value)) == Decimal(str(quote_payload.get(expected_name)))
        except (InvalidOperation, TypeError, ValueError):
            return False
    expected_name = 'farm_address' if name == 'farmer_address' else name
    return str(value).strip() == str(quote_payload.get(expected_name, '')).strip()


def _validate_selected_operator(user, raw_operator_id, quote_payload, equipment, start, end):
    if not quote_payload['requires_operator']:
        if raw_operator_id not in (None, ''):
            raise BookingWorkflowError('selected_operator_profile is only valid when requires_operator is true.', 400)
        return None
    if raw_operator_id in (None, ''):
        return None  # automatic dispatch is supported
    try:
        operator_id = int(raw_operator_id)
    except (TypeError, ValueError):
        raise BookingWorkflowError('selected_operator_profile must be an integer.', 400)
    operator = OperatorProfile.objects.select_for_update().select_related('user').filter(
        pk=operator_id,
        verification_status='Verified',
        is_online=True,
        is_available=True,
        user__is_active=True,
        user__role='Operator',
    ).first()
    if not operator:
        raise BookingWorkflowError('Selected operator is not currently verified and available.', 409)
    from ai.job_matcher import operator_eligible, schedule_conflicts
    candidate = Booking(equipment=equipment, start_date=start, end_date=end,
                        farm_latitude=quote_payload['farmer_lat'], farm_longitude=quote_payload['farmer_lng'])
    if not operator_eligible(operator, candidate):
        raise BookingWorkflowError('Selected operator is not qualified or outside the permitted service area.', 409)
    if schedule_conflicts(operator, candidate):
        raise BookingWorkflowError('Selected operator is already reserved for an overlapping job.', 409)
    return operator


def _create_booking_for_quote(user, request_data, quote, equipment):
    if quote.farmer_id != user.id:
        raise BookingWorkflowError('This quote belongs to a different Farmer.', 403)
    if quote.booking_id or quote.consumed_at:
        raise BookingWorkflowError('This quote has already been used.', 409)
    if quote.expires_at <= timezone.now():
        raise BookingWorkflowError('This quote has expired. Request a new quote.', 409)
    if not equipment.is_available:
        raise BookingWorkflowError('Equipment is marked unavailable for maintenance.', 409)

    quote_payload = quote.payload
    quoted_location = quote_payload.get('equipment_location') or {}
    try:
        unchanged = (Decimal(str(quoted_location['latitude'])) == equipment.location_latitude
            and Decimal(str(quoted_location['longitude'])) == equipment.location_longitude
            and quoted_location['address'] == equipment.address)
    except (KeyError, ValueError, TypeError, InvalidOperation):
        unchanged = False
    if not unchanged:
        raise BookingWorkflowError('Equipment location has changed. Request a fresh quote.', 409)
    if int(request_data.get('equipment') or request_data.get('equipment_id') or 0) != quote.equipment_id:
        raise BookingWorkflowError('equipment does not match the accepted quote.', 409)
    for name in (
        'start_date', 'end_date', 'rental_type', 'duration', 'acreage', 'farming_operation',
        'requires_operator', 'delivery_option', 'insurance_opt_in', 'micro_rental_shared',
        'farmer_lat', 'farmer_lng', 'farm_latitude', 'farm_longitude', 'farm_address', 'farmer_address',
    ):
        if not _field_matches_quote(name, request_data, quote_payload):
            raise BookingWorkflowError(f'{name} does not match the accepted quote. Request a fresh quote.', 409)

    from .reservation_rules import conflicting_reservations
    overlapping = conflicting_reservations(equipment, quote.start_date, quote.end_date).exists()
    if overlapping:
        raise SlotUnavailableError(equipment, quote.start_date, quote.end_date)

    selected_operator = _validate_selected_operator(
        user,
        request_data.get('selected_operator_profile', request_data.get('operator_id')),
        quote_payload,
        equipment,
        quote.start_date,
        quote.end_date,
    )
    total_hours = max(1.0, (quote.end_date - quote.start_date).total_seconds() / 3600.0)
    carbon_saved = total_hours * (12.4 if quote_payload['micro_rental_shared'] else 8.5)
    notes = str(request_data.get('notes') or '').strip()[:2000]
    breakdown = quote.pricing_breakdown
    contract_id = f"agr-{quote.quote_id}"
    audit_note = (
        f"[Price Lock] Quote: {quote.quote_id} | Total: ₹{quote.total_amount} | "
        f"Base: ₹{breakdown.get('raw_base_rental', 0)} | "
        f"Demand: {breakdown.get('demand_factor', 1)}x | "
        f"Season: {breakdown.get('seasonal_factor', 1)}x | "
        f"Operator: ₹{breakdown.get('operator_charges', 0)} | "
        f"Transport: ₹{breakdown.get('transport_charges', 0)} | "
        f"Task: {quote_payload['farming_operation']} ({quote_payload['acreage']} Acres) | "
        f"Delivery: {quote_payload['delivery_option']}"
        f"{' | ' + notes if notes else ''}"
    )
    booking = Booking.objects.create(
        equipment=equipment,
        farmer=user,
        start_date=quote.start_date,
        end_date=quote.end_date,
        farm_latitude=quote_payload['farmer_lat'],
        farm_longitude=quote_payload['farmer_lng'],
        farm_address=quote_payload['farm_address'],
        total_cost=quote.total_amount,
        delivery_option=quote_payload['delivery_option'],
        notes=audit_note,
        status='Pending',
        escrow_status='N/A',
        payment_status='Pending',
        requires_return_confirmation=True,
        payment_before_approval=True,
        payment_hold_expires_at=timezone.now() + timezone.timedelta(minutes=max(1, settings.BOOKING_PAYMENT_HOLD_MINUTES)),
        micro_rental_shared=quote_payload['micro_rental_shared'],
        insurance_opt_in=quote_payload['insurance_opt_in'],
        insurance_claim_status='N/A' if not quote_payload['insurance_opt_in'] else 'Pending Policy Confirmation',
        requires_operator=quote_payload['requires_operator'],
        selected_operator_profile=selected_operator,
        carbon_saved_kg=round(carbon_saved, 2),
        blockchain_ipfs_hash=None,
        blockchain_contract_hash=contract_id,
    )
    quote.booking = booking
    quote.consumed_at = timezone.now()
    quote.save(update_fields=['booking', 'consumed_at'])
    # The owner is notified only after a verified capture makes the request actionable.
    return booking


def create_booking_from_quote(user, request_data):
    quote_id = str(request_data.get('quote_id') or '').strip()
    if not quote_id:
        raise BookingWorkflowError('quote_id is required. Request and review a server quote before booking.', 400)
    try:
        equipment_id = int(request_data.get('equipment') or request_data.get('equipment_id'))
    except (TypeError, ValueError):
        raise BookingWorkflowError('equipment is required and must be an integer.', 400)

    with transaction.atomic():
        try:
            quote = BookingQuote.objects.select_for_update().get(quote_id=quote_id)
        except BookingQuote.DoesNotExist:
            raise BookingWorkflowError('Quote not found. Request a new quote.', 404)
        if quote.equipment_id != equipment_id:
            raise BookingWorkflowError('equipment does not match the accepted quote.', 409)
        try:
            equipment = Equipment.objects.select_for_update().get(pk=equipment_id, approval_status='Approved')
        except Equipment.DoesNotExist:
            raise BookingWorkflowError('Equipment listing is not approved or no longer exists.', 404)
        return _create_booking_for_quote(user, request_data, quote, equipment)


def create_bookings_from_quotes(user, items):
    if not isinstance(items, list) or not items:
        raise BookingWorkflowError('items must be a non-empty list.', 400)
    if len(items) > 10:
        raise BookingWorkflowError('A booking batch can contain at most 10 items.', 400)
    quote_ids = [str(item.get('quote_id') or '').strip() for item in items if isinstance(item, dict)]
    if len(quote_ids) != len(items) or any(not quote_id for quote_id in quote_ids):
        raise BookingWorkflowError('Each item must contain a valid quote_id.', 400)
    if len(set(quote_ids)) != len(quote_ids):
        raise BookingWorkflowError('The same quote cannot be used more than once in a batch.', 400)

    with transaction.atomic():
        quotes = list(BookingQuote.objects.select_for_update().filter(quote_id__in=quote_ids).order_by('equipment_id', 'pk'))
        if len(quotes) != len(quote_ids):
            raise BookingWorkflowError('One or more quotes were not found. Revalidate the cart.', 404)
        quote_map = {quote.quote_id: quote for quote in quotes}
        equipment_ids = sorted({quote.equipment_id for quote in quotes})
        equipment_map = {
            equipment.pk: equipment
            for equipment in Equipment.objects.select_for_update().filter(pk__in=equipment_ids).order_by('pk')
        }
        created_by_quote = {}
        ordered_items = sorted(items, key=lambda item: (quote_map[item['quote_id']].equipment_id, item['quote_id']))
        for item in ordered_items:
            quote = quote_map[item['quote_id']]
            equipment = equipment_map.get(quote.equipment_id)
            if equipment is None or equipment.approval_status != 'Approved':
                raise BookingWorkflowError('One or more equipment listings are no longer approved.', 409)
            created_by_quote[quote.quote_id] = _create_booking_for_quote(user, item, quote, equipment)
        return [created_by_quote[quote_id] for quote_id in quote_ids]
