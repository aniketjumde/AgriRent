from django.db import migrations
from django.db.models import Exists, OuterRef, Q


def invalidate_local_payment_simulations(apps, schema_editor):
    Booking = apps.get_model("api", "Booking")
    PaymentTransaction = apps.get_model("api", "PaymentTransaction")
    database = schema_editor.connection.alias

    simulated = PaymentTransaction.objects.using(database).filter(
        Q(razorpay_order_id__startswith="order_test_")
        | Q(razorpay_payment_id__startswith="pay_test_")
        | Q(razorpay_signature="test_verified_signature")
    )
    affected_booking_ids = set()
    for payment in simulated.iterator():
        affected_booking_ids.add(payment.booking_id)
        payment.status = "Failed"
        payment.razorpay_signature = None
        payment.error_code = "LEGACY_SIMULATED_PAYMENT"
        payment.error_description = "This local simulation was not verified by Razorpay."
        payment.save(
            using=database,
            update_fields=[
                "status",
                "razorpay_signature",
                "error_code",
                "error_description",
                "updated_at",
            ],
        )

    for booking_id in affected_booking_ids:
        booking = Booking.objects.using(database).filter(pk=booking_id).first()
        if not booking:
            continue

        transactions = PaymentTransaction.objects.using(database).filter(booking_id=booking_id)
        captured = transactions.filter(status="Captured").order_by("created_at", "pk").first()
        refund_pending = transactions.filter(status="Refund Pending").order_by("-updated_at", "-pk").first()
        authorized = transactions.filter(status="Authorized").order_by("-updated_at", "-pk").first()
        refunded = transactions.filter(status="Refunded").order_by("-updated_at", "-pk").first()

        if captured:
            booking.payment_status = "Captured"
            booking.razorpay_order_id = captured.razorpay_order_id
            booking.razorpay_payment_id = captured.razorpay_payment_id
            booking.paid_at = captured.updated_at or captured.created_at
            booking.escrow_status = "Held"
        elif refund_pending:
            booking.payment_status = "Refund Pending"
            booking.razorpay_order_id = refund_pending.razorpay_order_id
            booking.razorpay_payment_id = refund_pending.razorpay_payment_id
            booking.escrow_status = "Held"
        elif authorized:
            booking.payment_status = "Authorized"
            booking.razorpay_order_id = authorized.razorpay_order_id
            booking.razorpay_payment_id = authorized.razorpay_payment_id
            booking.escrow_status = "N/A"
        elif refunded:
            booking.payment_status = "Refunded"
            booking.razorpay_order_id = refunded.razorpay_order_id
            booking.razorpay_payment_id = refunded.razorpay_payment_id
            booking.escrow_status = "Refunded"
        else:
            latest = transactions.exclude(razorpay_order_id__startswith="order_test_").order_by(
                "-created_at", "-pk"
            ).first()
            if latest:
                booking.payment_status = "Failed" if latest.status == "Failed" else "Pending"
                booking.razorpay_order_id = latest.razorpay_order_id
            else:
                booking.payment_status = "Pending"
                booking.razorpay_order_id = None
            # A failed/unverified attempt is not a booking payment ID.
            booking.razorpay_payment_id = None
            booking.paid_at = None
            booking.escrow_status = "N/A"

        booking.save(
            using=database,
            update_fields=[
                "payment_status",
                "razorpay_order_id",
                "razorpay_payment_id",
                "paid_at",
                "escrow_status",
            ],
        )

    # Older booking creation set escrow to Held before any payment existed. Preserve
    # escrow for any booking that has a persisted captured/refund transaction.
    settled_transactions = PaymentTransaction.objects.using(database).filter(
        booking_id=OuterRef("pk"),
        status__in=["Captured", "Refund Pending", "Refunded"],
    )
    Booking.objects.using(database).filter(payment_status__in=["Pending", "Failed"]).annotate(
        _has_settled_transaction=Exists(settled_transactions)
    ).filter(_has_settled_transaction=False).exclude(escrow_status="N/A").update(escrow_status="N/A")


def noop_reverse(apps, schema_editor):
    # A simulated capture cannot be safely restored as a genuine payment.
    pass


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0011_payment_refund_pending"),
    ]

    operations = [
        migrations.RunPython(invalidate_local_payment_simulations, noop_reverse),
    ]
