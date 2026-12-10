"""Shared booking actions; authorization and final checks remain server-side."""
from django.utils import timezone
from .models import PaymentTransaction

PAYABLE_STATES = {'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived'}
ACCEPTED_STATES = {'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM'}


def verified_capture(booking):
    captures = PaymentTransaction.objects.filter(booking=booking, status='Captured', purpose='FULL').exclude(error_code='DUPLICATE_CAPTURE')
    if booking.payment_before_approval:
        captures = captures.filter(amount=booking.total_cost, razorpay_payment_id__isnull=False).exclude(razorpay_payment_id='').exclude(error_code='CAPTURE_AFTER_BOOKING_CLOSED')
    return captures.exists()


def payment_reason(booking):
    if booking.payment_status in {'Captured', 'Authorized', 'Refund Pending', 'Refunded'} or booking.payment_transactions.filter(status__in=['Captured', 'Authorized', 'Refund Pending', 'Refunded']).exists():
        return 'This booking already has a paid or unsettled payment.'
    if booking.payment_before_approval:
        if booking.status != 'Pending':
            return 'This prepaid booking is no longer awaiting payment.'
        if not booking.payment_hold_expires_at or booking.payment_hold_expires_at <= timezone.now():
            return 'The payment reservation expired. Request a new quote.'
        return ''
    if booking.status not in PAYABLE_STATES:
        return 'Payment is available only after owner approval and before service starts.'
    if booking.requires_operator and (not booking.operator_assigned_id or not booking.operator_assignments.filter(
        operator__user_id=booking.operator_assigned_id, status__in=ACCEPTED_STATES
    ).exists()):
        return 'The requested Operator must accept before payment.'
    return ''


def travel_reason(booking):
    # Grandfather old reservations; new quote-created bookings require capture
    # before machinery or an operator is sent out.
    if booking.requires_return_confirmation and not verified_capture(booking):
        return 'A verified payment is required before travel or dispatch.'
    return ''


def start_reason(booking):
    if booking.equipment_returned_at:
        return 'The machinery has already been returned.'
    if booking.status != 'Arrived':
        return 'Service can start after arrival at the farm.'
    if not verified_capture(booking):
        return 'A verified captured payment is required before service can start.'
    if booking.start_date >= booking.end_date:
        return 'The booking schedule is invalid; contact support.'
    # An operator who has already arrived may perform the work early or late.
    # The scheduled window remains authoritative for equipment-only bookings.
    if not booking.requires_operator and not booking.start_date <= timezone.now() < booking.end_date:
        return 'Service can start only during the booked time window.'
    if booking.requires_operator and (not booking.operator_assigned_id or not booking.operator_assignments.filter(
        operator__user_id=booking.operator_assigned_id, status='ARRIVED_AT_FARM'
    ).exists()):
        return 'The assigned Operator must arrive at the farm before starting service.'
    return ''


def booking_actions(booking, user):
    role = getattr(user, 'role', None)
    farmer = role == 'Farmer' and booking.farmer_id == user.id
    owner = role == 'Owner' and booking.equipment.owner_id == user.id
    operator = role == 'Operator' and booking.operator_assigned_id == user.id
    admin = role == 'Admin'
    pay_error = payment_reason(booking)
    start_error = start_reason(booking)
    travel_error = travel_reason(booking)
    can_start_actor = (operator or admin) if booking.requires_operator else (farmer or owner or admin)
    can_dispatch = bool((owner or admin) and booking.requires_operator and not booking.operator_assigned_id and booking.status in {'Approved', 'Awaiting Dispatch'})
    handover_at_pickup = booking.status == 'Awaiting Dispatch' and booking.operator_assignments.filter(
        status='ARRIVED_AT_PICKUP', owner_handover_confirmed_at__isnull=False
    ).exists()
    return_in_progress = booking.operator_assignments.filter(status__in=['WORK_COMPLETED', 'RETURNING_TO_PICKUP']).exists()
    can_review = bool((owner or admin) and booking.status == 'Pending' and (
        not booking.payment_before_approval or (booking.booking_submitted_at and verified_capture(booking) and booking.owner_approval_deadline and booking.owner_approval_deadline > timezone.now())
    ))
    return {
        'review': {'allowed': can_review},
        'cancel': {'allowed': bool((farmer or owner or admin) and (booking.status in {'Pending', 'Approved'} or (booking.status == 'Awaiting Dispatch' and not booking.operator_assignments.filter(status__in=ACCEPTED_STATES, owner_handover_confirmed_at__isnull=False).exists())))},
        'pay': {'allowed': bool((farmer or admin) and not pay_error), 'reason': pay_error or ('' if farmer or admin else 'Only the booking Farmer can pay.')},
        'travel_to_pickup': {'allowed': bool((operator or admin) and not travel_error), 'reason': travel_error},
        'dispatch_equipment': {'allowed': bool((owner or admin) and not booking.requires_operator and not travel_error), 'reason': travel_error},
        'start': {'allowed': bool(can_start_actor and not start_error), 'reason': start_error or ('' if can_start_actor else 'You cannot start this booking.')},
        'request_operator': {'allowed': can_dispatch},
        'verify_service': {'allowed': bool(farmer and booking.payment_before_approval and booking.status == 'Completed' and not booking.service_verified_at)},
        'confirm_return': {'allowed': bool(owner and (handover_at_pickup or booking.status in {'In Transit', 'Arrived', 'Completed', 'Closed'}) and not booking.equipment_returned_at and not return_in_progress), 'reason': 'Waiting for the operator to arrive at the return location.' if return_in_progress else ''},
        'close': {'allowed': bool((farmer or owner or admin) and booking.status == 'Completed' and (not booking.requires_return_confirmation or (booking.equipment_returned_at and verified_capture(booking) and (not booking.payment_before_approval or booking.service_verified_at))))},
        'payment_verified': verified_capture(booking),
    }
