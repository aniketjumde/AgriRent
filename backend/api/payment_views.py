import hashlib
import hmac
import json
import logging
import re
import uuid
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.db import DatabaseError, transaction
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .models import Booking, Notification, PaymentTransaction
from .serializers import BookingSerializer, PaymentTransactionSerializer
from .workflow_service import resolve_booking_escrow_status

try:
    import razorpay
except ImportError:  # pragma: no cover - exercised only in incomplete deployments
    razorpay = None


logger = logging.getLogger(__name__)


class PaymentConfigurationError(Exception):
    """Raised when the Razorpay SDK or credentials are not configured."""


def get_razorpay_client():
    """Return a Razorpay client only when real test/live credentials are configured."""
    key_id = str(getattr(settings, "RAZORPAY_KEY_ID", "") or "").strip()
    key_secret = str(getattr(settings, "RAZORPAY_KEY_SECRET", "") or "").strip()

    if razorpay is None:
        raise PaymentConfigurationError("The Razorpay SDK is not installed.")
    if not key_id or not key_secret:
        raise PaymentConfigurationError("Razorpay credentials are not configured.")
    if not key_id.startswith(("rzp_test_", "rzp_live_")):
        raise PaymentConfigurationError("The Razorpay key ID has an invalid format.")
    if (getattr(settings, 'AGRIRENT_TEST_MODE', False) or getattr(settings, 'AGRIRENT_DEMO_MODE', False)) and key_id.startswith('rzp_live_'):
        raise PaymentConfigurationError("Live Razorpay credentials are disabled in test and isolated demo mode.")

    try:
        return razorpay.Client(auth=(key_id, key_secret))
    except Exception as exc:
        logger.exception("Could not initialize Razorpay client")
        raise PaymentConfigurationError("Razorpay client initialization failed.") from exc


def _configuration_error_response():
    return Response(
        {"error": "Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."},
        status=status.HTTP_503_SERVICE_UNAVAILABLE,
    )


def _to_paise(amount):
    try:
        value = Decimal(str(amount))
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError("Invalid payment amount.")
    if not value.is_finite() or value <= 0:
        raise ValueError("Payment amount must be greater than zero.")
    # Model amounts have two decimal places; avoid float rounding in the gateway payload.
    return int(value * 100)


def _booking_charge_components(booking):
    """Read the server quote's exact charge split and verify it reconciles to the booking total."""
    quote_snapshot = getattr(booking, 'quote_snapshot', None)
    if quote_snapshot is None:
        return {
            'rental_charge': booking.total_cost,
            'operator_charge': Decimal('0.00'),
            'insurance_fee': Decimal('0.00'),
            'delivery_fee': Decimal('0.00'),
            'tax_amount': Decimal('0.00'),
            'discount_amount': Decimal('0.00'),
        }
    breakdown = quote_snapshot.pricing_breakdown or {}

    def money(key):
        value = Decimal(str(breakdown.get(key, 0)))
        if not value.is_finite():
            raise ValueError('The stored quote contains an invalid charge component.')
        return value.quantize(Decimal('0.01'))

    components = {
        'rental_charge': money('adjusted_rental'),
        'operator_charge': money('operator_charges'),
        'insurance_fee': money('insurance_charges'),
        'delivery_fee': money('transport_charges'),
        'tax_amount': money('taxes_amount'),
        'discount_amount': money('total_discounts'),
    }
    reconciled = (
        components['rental_charge'] + components['operator_charge'] + components['insurance_fee']
        + components['delivery_fee'] + components['tax_amount'] - components['discount_amount']
    ).quantize(Decimal('0.01'))
    if reconciled != Decimal(str(booking.total_cost)).quantize(Decimal('0.01')):
        raise ValueError('The stored quote breakdown does not reconcile to the booking total.')
    return components


def _payment_response(
    booking,
    payment,
    *,
    result="success",
    message=None,
    duplicate=False,
    duplicate_type="capture",
    response_status=200,
    request=None,
):
    body = {
        "status": result,
        "message": message or "Payment status recorded.",
        "booking": BookingSerializer(booking, context={"request": request} if request else {}).data,
        "transaction": PaymentTransactionSerializer(
            payment, context={"request": request} if request else {}
        ).data,
    }
    if duplicate:
        body[f"duplicate_{duplicate_type}"] = True
    return Response(body, status=response_status)


def _order_response(booking, payment):
    amount_in_paise = _to_paise(payment.amount)
    return Response(
        {
            "order_id": payment.razorpay_order_id,
            "key_id": str(getattr(settings, "RAZORPAY_KEY_ID", "") or "").strip(),
            "amount": amount_in_paise,
            "amount_in_rupees": float(payment.amount),
            "currency": payment.currency,
            "receipt": payment.receipt_number or f"rcpt_agr_{booking.id}_{payment.id}",
            "booking_id": booking.id,
            "equipment_title": booking.equipment.title,
            "farmer": {
                "name": booking.farmer.get_full_name() or booking.farmer.username,
                "email": booking.farmer.email or "",
                "contact": booking.farmer.phone_number or "",
            },
            "notes": {"booking_id": str(booking.id)},
        },
        status=status.HTTP_200_OK,
    )


def _expected_signature(order_id, payment_id, key_secret):
    payload = f"{order_id}|{payment_id}".encode("utf-8")
    return hmac.new(key_secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()


def _valid_checkout_signature(order_id, payment_id, signature, key_secret):
    if not isinstance(signature, str):
        return False
    signature = signature.strip()
    if not re.fullmatch(r"[0-9a-f]{64}", signature):
        return False
    return hmac.compare_digest(_expected_signature(order_id, payment_id, key_secret), signature)


def _is_razorpay_id(value, prefix):
    return isinstance(value, str) and re.fullmatch(rf"{re.escape(prefix)}_[A-Za-z0-9_-]{{1,95}}", value) is not None


def _provider_minor_units(value):
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return None
    if not amount.is_finite() or amount <= 0 or amount != amount.to_integral_value():
        return None
    return int(amount)


def _load_payment_for_order(order_id, payment_id=None, *, for_update=False):
    payments = PaymentTransaction.objects.select_related(
        "booking", "booking__farmer", "booking__equipment", "booking__equipment__owner"
    )
    if for_update:
        payments = payments.select_for_update()

    if payment_id:
        same_payment = payments.filter(
            razorpay_order_id=order_id,
            razorpay_payment_id=payment_id,
        ).order_by("-created_at", "-pk").first()
        if same_payment:
            return same_payment

    active_payment = payments.filter(
        razorpay_order_id=order_id,
        status__in=["Pending", "Authorized", "Failed", "Cancelled"],
    ).order_by("-created_at", "-pk").first()
    if active_payment:
        return active_payment

    return payments.filter(razorpay_order_id=order_id).order_by("-created_at", "-pk").first()


def _provider_payment_matches(payment_data, payment):
    if not isinstance(payment_data, dict):
        return False
    amount = _provider_minor_units(payment_data.get("amount"))
    return (
        amount is not None
        and payment_data.get("order_id") == payment.razorpay_order_id
        and amount == _to_paise(payment.amount)
        and str(payment_data.get("currency", "")).upper() == payment.currency.upper()
    )


def _notify_payment_captured(booking, payment_id):
    Notification.objects.create(
        user=booking.farmer,
        content=f"Payment of ₹{booking.total_cost} captured for Booking #{booking.id}.",
    )
    if booking.equipment.owner_id != booking.farmer_id and (not booking.payment_before_approval or booking.booking_submitted_at):
        Notification.objects.create(
            user=booking.equipment.owner,
            content=f"Payment was captured for Booking #{booking.id} ({booking.equipment.title}).",
        )


def _record_capture(payment, booking, payment_id, signature=None):
    """Persist one provider-confirmed capture idempotently; preserve duplicate captures for review."""
    if payment.purpose != 'FULL':
        raise ValueError('Installment captures require the hybrid reconciliation workflow, which is not yet enabled.')
    existing_capture = PaymentTransaction.objects.filter(
        booking=booking,
        razorpay_payment_id=payment_id,
        status="Captured",
    ).order_by("-created_at", "-pk").first()
    if existing_capture:
        is_duplicate_capture = existing_capture.error_code == "DUPLICATE_CAPTURE"
        return existing_capture, is_duplicate_capture, True
    if payment.status in {"Refund Pending", "Refunded"} and payment.razorpay_payment_id == payment_id:
        # A delayed capture event must not reset an already reserved or completed refund.
        return payment, False, True

    other_capture_exists = PaymentTransaction.objects.filter(
        booking=booking,
        status="Captured",
    ).exclude(pk=payment.pk).exists()
    booking_already_settled = booking.payment_status in {"Captured", "Refund Pending", "Refunded"}
    is_duplicate = other_capture_exists or booking_already_settled

    if (not is_duplicate and booking.payment_before_approval and booking.status == 'Pending'
            and (not booking.payment_hold_expires_at or booking.payment_hold_expires_at <= timezone.now())):
        # The slot is no longer held; preserve the real capture and refund it.
        from .workflow_service import record_booking_status_event
        booking.status = 'Cancelled'
        booking.prepayment_expired = True
        booking.save(update_fields=['status', 'prepayment_expired'])
        record_booking_status_event(booking, 'Pending', 'Cancelled')

    if payment.status in {"Captured", "Refund Pending", "Refunded"} and payment.razorpay_payment_id != payment_id:
        # A second successful payment can exist for one Razorpay order. Keep an audit row
        # rather than replacing the first provider payment ID or its refund state.
        payment = PaymentTransaction.objects.create(
            booking=booking,
            farmer=booking.farmer,
            razorpay_order_id=payment.razorpay_order_id,
            razorpay_payment_id=payment_id,
            razorpay_signature=signature,
            amount=payment.amount,
            currency=payment.currency,
            status="Captured",
            rental_charge=payment.rental_charge,
            operator_charge=payment.operator_charge,
            insurance_fee=payment.insurance_fee,
            delivery_fee=payment.delivery_fee,
            tax_amount=payment.tax_amount,
            discount_amount=payment.discount_amount,
            error_code="DUPLICATE_CAPTURE",
            error_description="A second captured payment was reported for this booking; reconcile it with Razorpay.",
        )
        is_duplicate = True
    else:
        payment.status = "Captured"
        payment.razorpay_payment_id = payment_id
        if signature:
            payment.razorpay_signature = signature
        closed_booking = booking.status in {"Cancelled", "Rejected"}
        payment.error_code = "DUPLICATE_CAPTURE" if is_duplicate else ('CAPTURE_AFTER_BOOKING_CLOSED' if closed_booking else None)
        payment.error_description = (
            "A second captured payment was reported for this booking; reconcile it with Razorpay."
            if is_duplicate else
            ("Razorpay captured this payment after the booking closed; an automatic refund was requested." if closed_booking else None)
        )
        payment.save()

    if is_duplicate:
        return payment, True, False

    PaymentTransaction.objects.filter(booking=booking, status="Pending").exclude(pk=payment.pk).update(
        status="Cancelled",
        error_code="ANOTHER_ORDER_CAPTURED",
        error_description="Another Razorpay order for this booking was captured first.",
        updated_at=timezone.now(),
    )
    booking.payment_status = "Captured"
    booking.razorpay_order_id = payment.razorpay_order_id
    booking.razorpay_payment_id = payment_id
    booking.paid_at = timezone.now()
    booking.escrow_status = resolve_booking_escrow_status(booking)
    if booking.payment_before_approval and not closed_booking and booking.status == 'Pending':
        deadline = timezone.now() + timezone.timedelta(hours=max(1, settings.BOOKING_APPROVAL_TIMEOUT_HOURS))
        booking.owner_approval_deadline = min(deadline, booking.start_date)
        booking.booking_submitted_at = timezone.now()
        booking.save(update_fields=['owner_approval_deadline', 'booking_submitted_at'])
        Notification.objects.create(user=booking.equipment.owner,
            content=f'Paid booking request #{booking.id} is ready for review.')
    # A captured payment does not itself approve or activate the booking.
    booking.save(update_fields=["payment_status", "razorpay_order_id", "razorpay_payment_id", "paid_at", "escrow_status"])
    _notify_payment_captured(booking, payment_id)
    if closed_booking:
        transaction.on_commit(lambda booking_id=booking.id: _auto_refund_closed_booking(booking_id))
    return payment, False, False


def _record_authorization(payment, booking, payment_id, signature=None):
    if payment.purpose != 'FULL':
        raise ValueError('Installment authorizations require the hybrid reconciliation workflow, which is not yet enabled.')
    existing_authorization = PaymentTransaction.objects.filter(
        booking=booking,
        razorpay_payment_id=payment_id,
        status="Authorized",
    ).order_by("-created_at", "-pk").first()
    if existing_authorization:
        duplicate = booking.payment_status in {"Captured", "Refund Pending", "Refunded"}
        return existing_authorization, duplicate, True
    if payment.status in {"Captured", "Refund Pending", "Refunded"} and payment.razorpay_payment_id == payment_id:
        return payment, False, True

    booking_already_settled = booking.payment_status in {"Captured", "Refund Pending", "Refunded"}
    payment_already_settled = payment.status in {"Captured", "Refund Pending", "Refunded"}
    if booking_already_settled or payment_already_settled:
        duplicate_message = "A separate payment authorization was reported for an already settled booking; reconcile it with Razorpay."
        if payment.razorpay_payment_id == payment_id and not payment_already_settled:
            payment.status = "Authorized"
            if signature:
                payment.razorpay_signature = signature
            payment.error_code = "DUPLICATE_AUTHORIZATION"
            payment.error_description = duplicate_message
            payment.save()
            return payment, True, False

        duplicate_payment = PaymentTransaction.objects.create(
            booking=booking,
            farmer=booking.farmer,
            razorpay_order_id=payment.razorpay_order_id,
            razorpay_payment_id=payment_id,
            razorpay_signature=signature,
            amount=payment.amount,
            currency=payment.currency,
            status="Authorized",
            rental_charge=payment.rental_charge,
            operator_charge=payment.operator_charge,
            insurance_fee=payment.insurance_fee,
            delivery_fee=payment.delivery_fee,
            tax_amount=payment.tax_amount,
            discount_amount=payment.discount_amount,
            error_code="DUPLICATE_AUTHORIZATION",
            error_description=duplicate_message,
        )
        return duplicate_payment, True, False

    payment.status = "Authorized"
    payment.razorpay_payment_id = payment_id
    if signature:
        payment.razorpay_signature = signature
    payment.error_code = None
    payment.error_description = None
    payment.save()

    booking.payment_status = "Authorized"
    booking.razorpay_payment_id = payment_id
    booking.escrow_status = "N/A"
    booking.save(update_fields=["payment_status", "razorpay_payment_id", "escrow_status"])
    return payment, False, False


def _record_failure(payment, booking, *, payment_id=None, error_code=None, error_description=None):
    protected_states = {"Captured", "Authorized", "Refund Pending", "Refunded"}
    protected_payment = payment.status in protected_states
    protected_booking = booking.payment_status in protected_states
    normalized_payment_id = str(payment_id).strip()[:100] if payment_id else None

    if protected_payment or protected_booking:
        if not normalized_payment_id or normalized_payment_id == payment.razorpay_payment_id:
            return payment, False

        # A failed attempt can coexist with another captured/authorized payment
        # on one order. Keep it as a separate audit row without downgrading booking state.
        existing_failure = PaymentTransaction.objects.filter(
            booking=booking,
            razorpay_order_id=payment.razorpay_order_id,
            razorpay_payment_id=normalized_payment_id,
        ).order_by("-created_at", "-pk").first()
        if existing_failure and existing_failure.status in protected_states:
            return existing_failure, False
        if existing_failure:
            failure = existing_failure
        else:
            failure = PaymentTransaction.objects.create(
                booking=booking,
                farmer=booking.farmer,
                razorpay_order_id=payment.razorpay_order_id,
                razorpay_payment_id=normalized_payment_id,
                amount=payment.amount,
                currency=payment.currency,
                status="Failed",
                rental_charge=payment.rental_charge,
                operator_charge=payment.operator_charge,
                insurance_fee=payment.insurance_fee,
                delivery_fee=payment.delivery_fee,
                tax_amount=payment.tax_amount,
                discount_amount=payment.discount_amount,
            )
        failure.status = "Failed"
        failure.razorpay_payment_id = normalized_payment_id
        failure.error_code = str(error_code or "PAYMENT_FAILED")[:100]
        failure.error_description = str(error_description or "Payment was not completed.")[:2000]
        failure.save()
        return failure, True

    payment.status = "Failed"
    if normalized_payment_id:
        payment.razorpay_payment_id = normalized_payment_id
    payment.error_code = str(error_code or "PAYMENT_FAILED")[:100]
    payment.error_description = str(error_description or "Payment was not completed.")[:2000]
    payment.save()

    if booking.razorpay_order_id == payment.razorpay_order_id:
        booking.payment_status = "Failed"
        booking.razorpay_payment_id = payment.razorpay_payment_id
        booking.paid_at = None
        booking.escrow_status = "N/A"
        booking.save(update_fields=["payment_status", "razorpay_payment_id", "paid_at", "escrow_status"])
    return payment, True


def _record_authorized_webhook(payment, booking, payment_entity):
    payment_id = payment_entity.get("id")
    if not isinstance(payment_id, str) or not payment_id:
        return payment, False, True
    return _record_authorization(payment, booking, payment_id)


def _record_refund_webhook(refund_entity, event_type):
    payment_id = str(refund_entity.get("payment_id") or "").strip()
    refund_id = str(refund_entity.get("id") or "").strip()
    refund_amount_paise = _provider_minor_units(refund_entity.get("amount"))
    if (
        not _is_razorpay_id(payment_id, "pay")
        or not _is_razorpay_id(refund_id, "rfnd")
        or refund_amount_paise is None
    ):
        return False

    with transaction.atomic():
        payment = PaymentTransaction.objects.select_for_update().select_related("booking").filter(
            razorpay_payment_id=payment_id,
        ).order_by("-created_at", "-pk").first()
        if not payment:
            return False
        booking = Booking.objects.select_for_update().get(pk=payment.booking_id)

        # Do not let a stale event for an earlier refund alter the current attempt.
        if payment.refund_id and payment.refund_id != refund_id:
            return False
        expected_refund_paise = _to_paise(payment.refund_amount if payment.refund_amount > 0 else payment.amount)
        if refund_amount_paise != expected_refund_paise:
            logger.error(
                "Ignoring partial or mismatched Razorpay refund %s for payment %s; manual reconciliation required",
                refund_id,
                payment_id,
            )
            return False

        if event_type == "refund.processed":
            payment.status = "Refunded"
            payment.refund_id = refund_id
            payment.refund_amount = Decimal(refund_amount_paise) / Decimal("100")
            payment.save(update_fields=["status", "refund_id", "refund_amount", "updated_at"])

            remaining_capture = PaymentTransaction.objects.filter(
                booking=booking,
                status="Captured",
            ).exclude(pk=payment.pk).order_by("-created_at", "-pk").first()
            if remaining_capture:
                booking.payment_status = "Captured"
                booking.razorpay_payment_id = remaining_capture.razorpay_payment_id
                if not booking.paid_at:
                    booking.paid_at = remaining_capture.created_at
                booking.escrow_status = resolve_booking_escrow_status(booking)
                booking.save(update_fields=["payment_status", "razorpay_payment_id", "paid_at", "escrow_status"])
            else:
                booking.payment_status = "Refunded"
                booking.escrow_status = resolve_booking_escrow_status(booking)
                booking.save(update_fields=["payment_status", "escrow_status"])
            return True

        if event_type == "refund.failed" and payment.status == "Refund Pending":
            payment.status = "Captured"
            payment.refund_id = refund_id
            payment.refund_amount = Decimal(refund_amount_paise) / Decimal("100")
            payment.error_code = str(refund_entity.get("error_code") or "REFUND_FAILED")[:100]
            payment.error_description = str(refund_entity.get("error_description") or "Razorpay could not process the refund.")[:2000]
            payment.save(update_fields=["status", "refund_id", "refund_amount", "error_code", "error_description", "updated_at"])
            booking.payment_status = "Captured"
            booking.escrow_status = resolve_booking_escrow_status(booking)
            booking.save(update_fields=["payment_status", "escrow_status"])
            return True
    return False


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def razorpay_create_order_view(request):
    if not hasattr(request.data, "get"):
        return Response({"error": "Invalid payment-order request body."}, status=status.HTTP_400_BAD_REQUEST)
    booking_id = request.data.get("booking_id")
    if not booking_id:
        return Response({"error": "booking_id is required."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        with transaction.atomic():
            try:
                booking = Booking.objects.select_for_update().select_related(
                    "equipment", "farmer", "equipment__owner"
                ).get(pk=booking_id)
            except (Booking.DoesNotExist, ValueError, TypeError):
                return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)

            if booking.farmer_id != request.user.id and request.user.role != "Admin":
                return Response({"error": "Unauthorized access to this booking."}, status=status.HTTP_403_FORBIDDEN)
            from .booking_eligibility import payment_reason
            reason = payment_reason(booking)
            if reason:
                return Response({"error": reason, "payment_status": booking.payment_status}, status=status.HTTP_409_CONFLICT)
            try:
                client = get_razorpay_client()
            except PaymentConfigurationError:
                return _configuration_error_response()

            try:
                amount_in_paise = _to_paise(booking.total_cost)
                charge_components = _booking_charge_components(booking)
            except ValueError as exc:
                return Response({"error": str(exc)}, status=status.HTTP_409_CONFLICT)

            payment = PaymentTransaction.objects.select_for_update().filter(
                booking=booking,
                status__in=["Pending", "Failed", "Cancelled"],
            ).order_by("-created_at", "-pk").first()

            if payment and payment.razorpay_order_id.startswith("order_test_"):
                # Pre-fix builds generated local order_test_* IDs and returned a fake success.
                # Never hand those IDs to Razorpay Checkout as if they were provider orders.
                payment.status = "Failed"
                payment.error_code = "LEGACY_SIMULATED_ORDER"
                payment.error_description = "This local test order was not created by Razorpay."
                payment.save(update_fields=["status", "error_code", "error_description", "updated_at"])
                if booking.razorpay_order_id == payment.razorpay_order_id:
                    booking.razorpay_order_id = None
                    booking.payment_status = "Pending"
                    booking.razorpay_payment_id = None
                    booking.paid_at = None
                    booking.escrow_status = "N/A"
                    booking.save(update_fields=["razorpay_order_id", "payment_status", "razorpay_payment_id", "paid_at", "escrow_status"])
                payment = None

            if (
                payment
                and payment.status == "Pending"
                and payment.razorpay_order_id == booking.razorpay_order_id
                and payment.amount == booking.total_cost
                and payment.currency == "INR"
            ):
                # An in-progress Checkout can reuse its exact server-created order.
                return _order_response(booking, payment)

            # Failed or dismissed attempts get a fresh provider order. Keeping the
            # old transaction row lets delayed callbacks reconcile against its order ID.
            PaymentTransaction.objects.filter(booking=booking, status="Pending").update(
                status="Cancelled",
                error_code="ORDER_SUPERSEDED",
                error_description="A new Razorpay order superseded this pending attempt.",
                updated_at=timezone.now(),
            )

            receipt = f"agr_{booking.id}_{uuid.uuid4().hex[:12]}"
            order_data = {
                "amount": amount_in_paise,
                "currency": "INR",
                "receipt": receipt,
                "notes": {"booking_id": str(booking.id)},
                "payment_capture": 1,
            }
            try:
                provider_order = client.order.create(data=order_data)
            except Exception:
                logger.exception("Razorpay order creation failed for booking %s", booking.id)
                return Response(
                    {"error": "Razorpay could not create an order. Check gateway configuration and try again."},
                    status=status.HTTP_502_BAD_GATEWAY,
                )

            if not isinstance(provider_order, dict):
                logger.error("Razorpay returned an invalid order response for booking %s", booking.id)
                return Response({"error": "Razorpay returned an invalid order response."}, status=status.HTTP_502_BAD_GATEWAY)

            provider_order_id = provider_order.get("id")
            provider_amount = _provider_minor_units(provider_order.get("amount"))
            provider_currency = str(provider_order.get("currency", "")).upper()
            if (
                not _is_razorpay_id(provider_order_id, "order")
                or provider_amount != amount_in_paise
                or provider_currency != "INR"
            ):
                logger.error("Razorpay order response did not match expected amount/currency for booking %s", booking.id)
                return Response({"error": "Razorpay returned an order that does not match this booking."}, status=status.HTTP_502_BAD_GATEWAY)

            payment = PaymentTransaction.objects.create(
                booking=booking,
                farmer=booking.farmer,
                razorpay_order_id=str(provider_order_id),
                amount=booking.total_cost,
                currency="INR",
                status="Pending",
                rental_charge=charge_components['rental_charge'],
                operator_charge=charge_components['operator_charge'],
                insurance_fee=charge_components['insurance_fee'],
                delivery_fee=charge_components['delivery_fee'],
                tax_amount=charge_components['tax_amount'],
                discount_amount=charge_components['discount_amount'],
                receipt_number=receipt,
            )
            booking.razorpay_order_id = str(provider_order_id)
            booking.razorpay_payment_id = None
            booking.payment_status = "Pending"
            booking.paid_at = None
            booking.escrow_status = "N/A"
            booking.save(update_fields=["razorpay_order_id", "razorpay_payment_id", "payment_status", "paid_at", "escrow_status"])
            return _order_response(booking, payment)
    except DatabaseError:
        logger.exception("Could not save Razorpay order for booking %s", booking_id)
        return Response({"error": "The payment order could not be saved. Please retry."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
    except Exception:
        logger.exception("Unexpected payment-order error for booking %s", booking_id)
        return Response({"error": "The payment order could not be created."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def razorpay_verify_payment_view(request):
    if not hasattr(request.data, "get"):
        return Response({"error": "Invalid payment-verification request body."}, status=status.HTTP_400_BAD_REQUEST)
    order_id = str(request.data.get("razorpay_order_id") or "").strip()
    payment_id = str(request.data.get("razorpay_payment_id") or "").strip()
    signature = request.data.get("razorpay_signature")
    booking_id = request.data.get("booking_id")

    if not order_id or not payment_id or not signature:
        return Response(
            {"error": "razorpay_order_id, razorpay_payment_id, and razorpay_signature are required."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if not _is_razorpay_id(order_id, "order") or not _is_razorpay_id(payment_id, "pay"):
        return Response({"error": "Invalid Razorpay order or payment ID."}, status=status.HTTP_400_BAD_REQUEST)

    key_secret = str(getattr(settings, "RAZORPAY_KEY_SECRET", "") or "").strip()
    if not key_secret:
        return _configuration_error_response()
    if not _valid_checkout_signature(order_id, payment_id, signature, key_secret):
        return Response({"error": "Invalid Razorpay payment signature."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        client = get_razorpay_client()
    except PaymentConfigurationError:
        return _configuration_error_response()

    try:
        with transaction.atomic():
            payment = _load_payment_for_order(order_id, payment_id, for_update=True)
            if not payment:
                return Response({"error": "No payment order exists for this Razorpay order ID."}, status=status.HTTP_404_NOT_FOUND)
            booking = Booking.objects.select_for_update().select_related(
                "farmer", "equipment", "equipment__owner"
            ).get(pk=payment.booking_id)
            if booking_id is not None and str(booking_id) != str(booking.id):
                return Response({"error": "The Razorpay order does not belong to the supplied booking."}, status=status.HTTP_400_BAD_REQUEST)
            if booking.farmer_id != request.user.id and request.user.role != "Admin":
                return Response({"error": "Unauthorized payment verification."}, status=status.HTTP_403_FORBIDDEN)
            if payment.status in {"Refund Pending", "Refunded"} or booking.payment_status in {"Refund Pending", "Refunded"}:
                return Response({"error": "This payment is already refunded or has a refund in progress."}, status=status.HTTP_409_CONFLICT)
            if payment.status == "Captured" and payment.razorpay_payment_id == payment_id:
                if payment.error_code == "DUPLICATE_CAPTURE":
                    return _payment_response(
                        booking,
                        payment, request=request,
                        result="duplicate_capture",
                        message="This additional capture is already recorded and still requires reconciliation.",
                        duplicate=True,
                    )
                return _payment_response(booking, payment, request=request, message="Payment was already recorded.")
            payment_pk = payment.pk
            expected_order_id = payment.razorpay_order_id
    except DatabaseError:
        logger.exception("Could not load payment order %s for verification", order_id)
        return Response({"error": "Payment verification is temporarily unavailable."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    try:
        provider_payment = client.payment.fetch(payment_id)
    except Exception:
        logger.exception("Razorpay payment lookup failed for order %s", order_id)
        return Response(
            {"error": "Razorpay could not confirm this payment yet. It remains pending; refresh or retry shortly."},
            status=status.HTTP_502_BAD_GATEWAY,
        )

    # Re-load the payment row for comparison; provider data must agree with the server-created order.
    payment_snapshot = PaymentTransaction.objects.filter(pk=payment_pk).first()
    if not payment_snapshot:
        return Response({"error": "The payment order no longer exists."}, status=status.HTTP_404_NOT_FOUND)
    if not isinstance(provider_payment, dict):
        return Response({"error": "Razorpay returned an invalid payment response."}, status=status.HTTP_502_BAD_GATEWAY)
    if expected_order_id != order_id or not _provider_payment_matches(provider_payment, payment_snapshot):
        return Response({"error": "Razorpay payment details do not match the saved order."}, status=status.HTTP_400_BAD_REQUEST)
    if provider_payment.get("id") != payment_id:
        return Response({"error": "Razorpay returned a different or missing payment ID."}, status=status.HTTP_400_BAD_REQUEST)

    provider_state = str(provider_payment.get("status", "")).lower()
    try:
        with transaction.atomic():
            payment = PaymentTransaction.objects.select_for_update().get(pk=payment_pk)
            booking = Booking.objects.select_for_update().select_related(
                "farmer", "equipment", "equipment__owner"
            ).get(pk=payment.booking_id)

            if payment.status in {"Refund Pending", "Refunded"} or booking.payment_status in {"Refund Pending", "Refunded"}:
                return Response({"error": "This payment is already refunded or has a refund in progress."}, status=status.HTTP_409_CONFLICT)

            if provider_state == "captured":
                payment, duplicate, already_recorded = _record_capture(payment, booking, payment_id, signature)
                if duplicate:
                    return _payment_response(
                        booking,
                        payment, request=request,
                        result="duplicate_capture",
                        message="Razorpay confirmed another capture for this booking. It was recorded for reconciliation.",
                        duplicate=True,
                    )
                return _payment_response(
                    booking,
                    payment, request=request,
                    message="Payment captured and recorded." if not already_recorded else "Payment was already recorded.",
                )

            if provider_state == "authorized":
                payment, duplicate, already_recorded = _record_authorization(payment, booking, payment_id, signature)
                if duplicate:
                    return _payment_response(
                        booking,
                        payment, request=request,
                        result="duplicate_authorization",
                        message="A separate Razorpay authorization was recorded for an already settled booking; reconcile it before any further payment action.",
                        duplicate=True,
                        duplicate_type="authorization",
                    )
                return _payment_response(
                    booking,
                    payment, request=request,
                    result="authorized",
                    message="Payment is authorized but not yet captured. Booking remains unpaid until capture is confirmed.",
                    response_status=status.HTTP_202_ACCEPTED,
                )

            if provider_state == "failed":
                payment, changed = _record_failure(
                    payment,
                    booking,
                    payment_id=payment_id,
                    error_code=provider_payment.get("error_code") or "PAYMENT_FAILED",
                    error_description=provider_payment.get("error_description") or "Razorpay reported a failed payment.",
                )
                if payment.status == "Captured":
                    return _payment_response(
                        booking,
                        payment, request=request,
                        message="A delayed failure attempt did not downgrade the payment already captured.",
                    )
                if payment.status == "Authorized":
                    return _payment_response(
                        booking,
                        payment, request=request,
                        result="authorized",
                        message="The payment remains authorized; a failure signal did not downgrade it.",
                        response_status=status.HTTP_202_ACCEPTED,
                    )
                return _payment_response(
                    booking,
                    payment, request=request,
                    result="failed",
                    message="Razorpay confirmed that the payment failed. The booking was not marked paid." if changed else "Payment was already recorded as failed.",
                )

            return _payment_response(
                booking,
                payment, request=request,
                result="pending",
                message="Razorpay has not captured this payment yet. The booking remains unpaid.",
                response_status=status.HTTP_202_ACCEPTED,
            )
    except DatabaseError:
        logger.exception("Could not persist Razorpay verification for order %s", order_id)
        return Response({"error": "Payment confirmation could not be saved. It remains pending for reconciliation."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
    except Exception:
        logger.exception("Unexpected Razorpay verification error for order %s", order_id)
        return Response({"error": "Payment confirmation could not be processed."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def razorpay_payment_failed_view(request):
    """Record a Checkout failure callback; it cannot mark a booking as paid."""
    if not hasattr(request.data, "get"):
        return Response({"error": "Invalid payment-failure request body."}, status=status.HTTP_400_BAD_REQUEST)
    order_id = str(request.data.get("razorpay_order_id") or "").strip()
    if not order_id:
        return Response({"error": "razorpay_order_id is required."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        with transaction.atomic():
            payment = _load_payment_for_order(order_id, for_update=True)
            if not payment:
                return Response({"error": "Payment order not found."}, status=status.HTTP_404_NOT_FOUND)
            booking = Booking.objects.select_for_update().select_related(
                "farmer", "equipment", "equipment__owner"
            ).get(pk=payment.booking_id)
            if booking.farmer_id != request.user.id and request.user.role != "Admin":
                return Response({"error": "Unauthorized payment update."}, status=status.HTTP_403_FORBIDDEN)
            if payment.status == "Authorized" or booking.payment_status == "Authorized":
                return Response({"error": "An authorized payment must be reconciled with Razorpay before it can be marked failed."}, status=status.HTTP_409_CONFLICT)
            payment, changed = _record_failure(
                payment,
                booking,
                payment_id=request.data.get("razorpay_payment_id"),
                error_code=request.data.get("error_code"),
                error_description=request.data.get("error_description"),
            )
            return _payment_response(
                booking,
                payment, request=request,
                result="failed" if payment.status == "Failed" else payment.status.lower().replace(" ", "_"),
                message="Payment failure recorded." if changed else "Payment state was already final; no downgrade was made.",
            )
    except DatabaseError:
        logger.exception("Could not record failed payment for order %s", order_id)
        return Response({"error": "Payment status could not be saved."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def razorpay_cancel_payment_view(request):
    """Record a user-dismissed Checkout attempt without cancelling the booking."""
    if not hasattr(request.data, "get"):
        return Response({"error": "Invalid payment-cancellation request body."}, status=status.HTTP_400_BAD_REQUEST)
    order_id = str(request.data.get("razorpay_order_id") or "").strip()
    if not order_id:
        return Response({"error": "razorpay_order_id is required."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        with transaction.atomic():
            payment = _load_payment_for_order(order_id, for_update=True)
            if not payment:
                return Response({"error": "Payment order not found."}, status=status.HTTP_404_NOT_FOUND)
            booking = Booking.objects.select_for_update().select_related(
                "farmer", "equipment", "equipment__owner"
            ).get(pk=payment.booking_id)
            if booking.farmer_id != request.user.id and request.user.role != "Admin":
                return Response({"error": "Unauthorized payment update."}, status=status.HTTP_403_FORBIDDEN)

            if payment.status in {"Captured", "Authorized", "Refund Pending", "Refunded"}:
                return Response({"error": "A paid or unsettled payment cannot be cancelled from Checkout."}, status=status.HTTP_409_CONFLICT)
            if payment.status == "Pending":
                payment.status = "Cancelled"
                payment.error_code = "CHECKOUT_DISMISSED"
                payment.error_description = "Checkout was dismissed before payment confirmation."
                payment.save(update_fields=["status", "error_code", "error_description", "updated_at"])
                if booking.razorpay_order_id == order_id and booking.payment_status not in {"Captured", "Authorized", "Refund Pending", "Refunded"}:
                    booking.payment_status = "Pending"
                    booking.razorpay_payment_id = None
                    booking.paid_at = None
                    booking.escrow_status = "N/A"
                    booking.save(update_fields=["payment_status", "razorpay_payment_id", "paid_at", "escrow_status"])
            return _payment_response(
                booking,
                payment, request=request,
                result=payment.status.lower().replace(" ", "_"),
                message="Checkout cancellation recorded. The booking remains unchanged and unpaid.",
            )
    except DatabaseError:
        logger.exception("Could not record Checkout cancellation for order %s", order_id)
        return Response({"error": "Payment cancellation could not be saved."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


@api_view(["GET"])
@permission_classes([permissions.IsAuthenticated])
def farmer_payment_history_view(request):
    if request.user.role == "Admin":
        transactions = PaymentTransaction.objects.all().order_by("-created_at")
    elif request.user.role == "Owner":
        transactions = PaymentTransaction.objects.filter(booking__equipment__owner=request.user).order_by("-created_at")
    elif request.user.role == "Operator":
        transactions = PaymentTransaction.objects.filter(booking__operator_assigned=request.user).order_by("-created_at")
    elif request.user.role == "Farmer":
        transactions = PaymentTransaction.objects.filter(farmer=request.user).order_by("-created_at")
    else:
        return Response({"error": "Unsupported account role."}, status=status.HTTP_403_FORBIDDEN)

    return Response(PaymentTransactionSerializer(
        transactions, many=True, context={"request": request}
    ).data)


def _refund_booking(booking_id, actor_user, reason, *, system_initiated=False):
    try:
        client = get_razorpay_client()
    except PaymentConfigurationError:
        return _configuration_error_response()

    reason = str(reason or "Booking cancellation refund.")[:500]
    try:
        # Reserve the refund locally before the external request. If the gateway
        # times out after accepting it, a retry cannot accidentally issue another refund.
        with transaction.atomic():
            payment = PaymentTransaction.objects.select_for_update().filter(
                booking_id=booking_id,
                status="Captured",
                razorpay_payment_id__isnull=False,
            ).order_by("-created_at", "-pk").first()
            try:
                booking = Booking.objects.select_for_update().select_related("farmer", "equipment", "equipment__owner").get(pk=booking_id)
            except (Booking.DoesNotExist, ValueError, TypeError):
                return Response({"error": "Booking not found."}, status=status.HTTP_404_NOT_FOUND)

            if not system_initiated and booking.farmer_id != actor_user.id and booking.equipment.owner_id != actor_user.id and actor_user.role != "Admin":
                return Response({"error": "Unauthorized to refund this booking."}, status=status.HTTP_403_FORBIDDEN)
            if booking.status not in {"Cancelled", "Rejected"}:
                return Response({"error": "A refund can only be requested after the booking is cancelled or rejected."}, status=status.HTTP_409_CONFLICT)
            if booking.payment_status == "Refunded":
                existing_refund = booking.payment_transactions.filter(status="Refunded").order_by("-updated_at").first()
                return Response({
                    "status": "success",
                    "message": "This payment has already been refunded.",
                    "refund_id": existing_refund.refund_id if existing_refund else None,
                    "refund_amount": float(existing_refund.refund_amount) if existing_refund else 0,
                })
            existing_pending_refund = booking.payment_transactions.filter(status="Refund Pending").order_by("-updated_at").first()
            if existing_pending_refund:
                return Response({
                    "status": "pending",
                    "message": "A refund request is already being processed or reconciled. Do not submit another request.",
                    "refund_id": existing_pending_refund.refund_id,
                    "refund_amount": float(existing_pending_refund.refund_amount),
                }, status=status.HTTP_202_ACCEPTED)
            if booking.payment_status != "Captured":
                return Response({"error": "Only captured payments can be refunded."}, status=status.HTTP_400_BAD_REQUEST)
            if not payment:
                return Response({"error": "No captured Razorpay payment is available to refund."}, status=status.HTTP_409_CONFLICT)
            if payment.refund_id:
                return Response({
                    "error": "A prior refund has an unresolved provider reference; reconcile it before retrying."
                }, status=status.HTTP_409_CONFLICT)

            try:
                refund_amount = _to_paise(payment.amount)
            except ValueError as exc:
                return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

            payment.status = "Refund Pending"
            payment.refund_amount = payment.amount
            payment.refund_reason = reason
            payment.error_code = None
            payment.error_description = "Refund request submitted; awaiting Razorpay confirmation."
            payment.save(update_fields=[
                "status", "refund_amount", "refund_reason", "error_code", "error_description", "updated_at"
            ])
            remaining_capture = PaymentTransaction.objects.filter(
                booking=booking,
                status="Captured",
            ).exclude(pk=payment.pk).order_by("-created_at", "-pk").first()
            booking.payment_status = "Captured" if remaining_capture else "Refund Pending"
            booking.escrow_status = resolve_booking_escrow_status(booking)
            booking.save(update_fields=["payment_status", "escrow_status"])
            payment_pk = payment.pk
            razorpay_payment_id = payment.razorpay_payment_id
    except DatabaseError:
        logger.exception("Could not reserve refund request for booking %s", booking_id)
        return Response({"error": "Refund request could not be prepared."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    try:
        provider_refund = client.payment.refund(
            razorpay_payment_id,
            {
                "amount": refund_amount,
                "notes": {"booking_id": str(booking_id), "reason": reason},
            },
        )
    except Exception:
        logger.exception("Razorpay refund outcome could not be confirmed for booking %s", booking_id)
        return Response({
            "status": "pending",
            "message": "Razorpay's refund response could not be confirmed. The request remains pending for webhook or manual reconciliation; do not retry it.",
            "refund_id": None,
            "refund_amount": float(Decimal(refund_amount) / Decimal("100")),
        }, status=status.HTTP_202_ACCEPTED)

    if not isinstance(provider_refund, dict):
        logger.error("Razorpay returned an invalid refund response for booking %s", booking_id)
        return Response({
            "status": "pending",
            "message": "Razorpay returned an invalid refund response. The request remains pending for reconciliation; do not retry it.",
            "refund_id": None,
            "refund_amount": float(Decimal(refund_amount) / Decimal("100")),
        }, status=status.HTTP_202_ACCEPTED)

    provider_refund_id = str(provider_refund.get("id") or "").strip()
    provider_refund_amount = _provider_minor_units(provider_refund.get("amount"))
    provider_refund_status = str(provider_refund.get("status", "pending")).lower()
    if (
        not _is_razorpay_id(provider_refund_id, "rfnd")
        or provider_refund_amount != refund_amount
        or provider_refund_status not in {"pending", "processed", "failed"}
    ):
        logger.error("Razorpay refund response requires reconciliation for booking %s", booking_id)
        return Response({
            "status": "pending",
            "message": "Razorpay's refund response did not match the request. The payment remains reserved for reconciliation; do not retry it.",
            "refund_id": provider_refund_id or None,
            "refund_amount": float(Decimal(refund_amount) / Decimal("100")),
        }, status=status.HTTP_202_ACCEPTED)

    try:
        with transaction.atomic():
            payment = PaymentTransaction.objects.select_for_update().get(pk=payment_pk)
            booking = Booking.objects.select_for_update().select_related("farmer", "equipment").get(pk=payment.booking_id)
            if payment.status == "Refunded":
                # The signed webhook may have arrived before the synchronous response.
                provider_refund_status = "processed"
            elif provider_refund_status == "failed":
                payment.status = "Captured"
                payment.refund_id = provider_refund_id
                payment.error_code = str(provider_refund.get("error_code") or "REFUND_FAILED")[:100]
                payment.error_description = str(
                    provider_refund.get("error_description") or "Razorpay declined the refund."
                )[:2000]
                payment.save(update_fields=["status", "refund_id", "error_code", "error_description", "updated_at"])
                booking.payment_status = "Captured"
                booking.escrow_status = resolve_booking_escrow_status(booking)
                booking.save(update_fields=["payment_status", "escrow_status"])
                return Response({
                    "status": "failed",
                    "message": "Razorpay declined the refund. The original payment remains captured.",
                    "refund_id": provider_refund_id,
                    "refund_amount": float(Decimal(refund_amount) / Decimal("100")),
                }, status=status.HTTP_502_BAD_GATEWAY)
            else:
                payment.refund_id = provider_refund_id
                payment.refund_amount = Decimal(provider_refund_amount) / Decimal("100")
                payment.refund_reason = reason
                payment.error_code = None
                payment.error_description = None
                payment.status = "Refunded" if provider_refund_status == "processed" else "Refund Pending"
                payment.save(update_fields=[
                    "status", "refund_id", "refund_amount", "refund_reason", "error_code", "error_description", "updated_at"
                ])

            remaining_capture = PaymentTransaction.objects.filter(
                booking=booking,
                status="Captured",
            ).order_by("-created_at", "-pk").first()
            if remaining_capture:
                booking.payment_status = "Captured"
                booking.razorpay_payment_id = remaining_capture.razorpay_payment_id
                if not booking.paid_at:
                    booking.paid_at = remaining_capture.created_at
            elif provider_refund_status == "processed":
                booking.payment_status = "Refunded"
            else:
                booking.payment_status = "Refund Pending"
            booking.escrow_status = resolve_booking_escrow_status(booking)
            booking.save(update_fields=["payment_status", "razorpay_payment_id", "paid_at", "escrow_status"])

            Notification.objects.create(
                user=booking.farmer,
                content=f"Razorpay refund request recorded for Booking #{booking.id} ({provider_refund_status}).",
            )
            return Response({
                "status": "success" if provider_refund_status == "processed" else "pending",
                "message": "Razorpay refund processed." if provider_refund_status == "processed" else "Razorpay refund is pending.",
                "refund_id": provider_refund_id,
                "refund_amount": float(Decimal(provider_refund_amount) / Decimal("100")),
            }, status=status.HTTP_200_OK if provider_refund_status == "processed" else status.HTTP_202_ACCEPTED)
    except DatabaseError:
        logger.exception("Could not persist refund response for booking %s", booking_id)
        return Response({"error": "Refund status could not be saved; it remains reserved for reconciliation."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def razorpay_refund_request_view(request, booking_id):
    if not hasattr(request.data, "get"):
        return Response({"error": "Invalid refund request body."}, status=status.HTTP_400_BAD_REQUEST)
    if request.user.role not in {"Farmer", "Owner", "Admin"}:
        return Response({"error": "This account role cannot request booking refunds."}, status=status.HTTP_403_FORBIDDEN)
    reason = str(request.data.get("reason") or "Farmer requested cancellation refund.")[:500]
    return _refund_booking(booking_id, request.user, reason)


def refund_cancelled_booking(booking_id, actor_user, reason="Booking cancelled", *, system_initiated=False):
    """Internal cancellation hook; uses the same idempotent provider refund workflow."""
    return _refund_booking(booking_id, actor_user, reason, system_initiated=system_initiated)


def _auto_refund_closed_booking(booking_id):
    booking = Booking.objects.select_related('farmer').filter(pk=booking_id).first()
    if booking and booking.status in {'Cancelled', 'Rejected'} and booking.payment_status == 'Captured':
        return _refund_booking(booking_id, booking.farmer, 'Late capture after booking cancellation')
    return None


@csrf_exempt
@api_view(["POST"])
@permission_classes([permissions.AllowAny])
def razorpay_webhook_view(request):
    """Verify signed Razorpay events and apply them idempotently to local payment records."""
    webhook_secret = str(getattr(settings, "RAZORPAY_WEBHOOK_SECRET", "") or "").strip()
    signature = request.headers.get("X-Razorpay-Signature", "").strip()
    if not webhook_secret:
        return Response({"error": "Razorpay webhook verification is not configured."}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    if not re.fullmatch(r"[0-9a-f]{64}", signature):
        return Response({"error": "Missing or invalid Razorpay webhook signature."}, status=status.HTTP_400_BAD_REQUEST)

    expected_signature = hmac.new(webhook_secret.encode("utf-8"), request.body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_signature, signature):
        return Response({"error": "Invalid Razorpay webhook signature."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        event_data = json.loads(request.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return Response({"error": "Invalid webhook JSON."}, status=status.HTTP_400_BAD_REQUEST)
    if not isinstance(event_data, dict):
        return Response({"error": "Invalid webhook payload."}, status=status.HTTP_400_BAD_REQUEST)

    event_type = event_data.get("event")
    if not isinstance(event_type, str) or not event_type.strip():
        return Response({"error": "Webhook event type is required."}, status=status.HTTP_400_BAD_REQUEST)
    payload = event_data.get("payload")
    if not isinstance(payload, dict):
        return Response({"error": "Invalid webhook payload."}, status=status.HTTP_400_BAD_REQUEST)

    if event_type in {"payment.captured", "payment.authorized", "payment.failed"}:
        payment_resource = payload.get("payment")
        if not isinstance(payment_resource, dict):
            return Response({"error": "Invalid payment event payload."}, status=status.HTTP_400_BAD_REQUEST)
        payment_entity = payment_resource.get("entity")
        if not isinstance(payment_entity, dict):
            return Response({"error": "Invalid payment event payload."}, status=status.HTTP_400_BAD_REQUEST)
        order_id = str(payment_entity.get("order_id") or "").strip()
        payment_id = str(payment_entity.get("id") or "").strip()
        if not _is_razorpay_id(order_id, "order") or not _is_razorpay_id(payment_id, "pay"):
            return Response({"error": "Payment event is missing a valid Razorpay order or payment ID."}, status=status.HTTP_400_BAD_REQUEST)

        event_payment_state = {
            "payment.captured": "captured",
            "payment.authorized": "authorized",
            "payment.failed": "failed",
        }[event_type]
        if str(payment_entity.get("status", "")).lower() != event_payment_state:
            return Response({"error": "Webhook event and payment status do not match."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            with transaction.atomic():
                payment = _load_payment_for_order(order_id, payment_id, for_update=True)
                if not payment:
                    return Response({"status": "ignored", "event": event_type})
                booking = Booking.objects.select_for_update().select_related(
                    "farmer", "equipment", "equipment__owner"
                ).get(pk=payment.booking_id)

                if not _provider_payment_matches(payment_entity, payment):
                    return Response({"error": "Webhook payment details do not match the saved order."}, status=status.HTTP_400_BAD_REQUEST)

                if event_type == "payment.captured":
                    payment, duplicate, already_recorded = _record_capture(payment, booking, payment_id)
                    if duplicate:
                        logger.error("Duplicate Razorpay capture recorded for booking %s", booking.id)
                        return Response({"status": "duplicate_capture", "event": event_type, "payment_id": payment_id})
                    return Response({"status": "captured", "event": event_type, "already_recorded": already_recorded})

                if event_type == "payment.authorized":
                    payment, duplicate, already_recorded = _record_authorized_webhook(payment, booking, payment_entity)
                    if duplicate:
                        return Response({"status": "duplicate_authorization", "event": event_type, "payment_id": payment_id})
                    return Response({"status": "authorized", "event": event_type, "updated": not already_recorded})

                payment, changed = _record_failure(
                    payment,
                    booking,
                    payment_id=payment_id,
                    error_code=payment_entity.get("error_code") or "PAYMENT_FAILED",
                    error_description=payment_entity.get("error_description") or "Razorpay reported a failed payment.",
                )
                return Response({"status": "failed" if changed else "unchanged", "event": event_type})
        except DatabaseError:
            logger.exception("Could not apply Razorpay webhook event %s", event_type)
            return Response({"error": "Webhook event could not be persisted."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        except Exception:
            logger.exception("Unexpected error applying Razorpay webhook event %s", event_type)
            return Response({"error": "Webhook event could not be processed."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    if event_type in {"refund.processed", "refund.failed"}:
        refund_resource = payload.get("refund")
        if not isinstance(refund_resource, dict):
            return Response({"error": "Invalid refund event payload."}, status=status.HTTP_400_BAD_REQUEST)
        refund_entity = refund_resource.get("entity")
        if not isinstance(refund_entity, dict):
            return Response({"error": "Invalid refund event payload."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            updated = _record_refund_webhook(refund_entity, event_type)
        except DatabaseError:
            logger.exception("Could not apply Razorpay refund webhook event %s", event_type)
            return Response({"error": "Refund webhook event could not be persisted."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        except Exception:
            logger.exception("Unexpected error applying Razorpay refund webhook event %s", event_type)
            return Response({"error": "Refund webhook event could not be processed."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response({"status": "updated" if updated else "ignored", "event": event_type})

    return Response({"status": "ignored", "event": event_type})
