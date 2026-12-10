from django.db import models
from django.contrib.auth.models import AbstractUser

class User(AbstractUser):
    ROLE_CHOICES = (
        ('Farmer', 'Farmer'),
        ('Owner', 'Owner'),
        ('Operator', 'Operator'),
        ('Admin', 'Admin'),
    )
    email = models.EmailField(unique=True, max_length=254)
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default='Farmer')
    phone_number = models.CharField(max_length=15, blank=True, null=True)
    otp_code = models.CharField(max_length=6, blank=True, null=True)
    is_verified = models.BooleanField(default=False)
    
    # Secure email verification & password reset fields
    is_email_verified = models.BooleanField(default=False)
    email_verification_token = models.CharField(max_length=128, blank=True, null=True)
    email_verification_sent_at = models.DateTimeField(blank=True, null=True)
    verification_attempts = models.IntegerField(default=0)
    password_reset_token = models.CharField(max_length=128, blank=True, null=True)
    password_reset_sent_at = models.DateTimeField(blank=True, null=True)
    
    # Farmer & Owner & Operator Trust Score fields
    reliability_score = models.FloatField(default=4.8)
    aadhaar_kyc_status = models.CharField(max_length=20, default='Verified') # Verified, Pending, Not Started
    aadhaar_number_masked = models.CharField(max_length=15, default='XXXX-XXXX-1234')

    def __str__(self):
        return f"{self.username} ({self.role})"


class OperatorProfile(models.Model):
    VERIFICATION_CHOICES = (
        ('Pending', 'Pending'),
        ('Verified', 'Verified'),
        ('Rejected', 'Rejected'),
    )
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='operator_profile')
    full_name = models.CharField(max_length=120, blank=True, default='')
    photo_url = models.URLField(max_length=500, blank=True, default='')
    phone = models.CharField(max_length=20, blank=True, default='')
    experience_years = models.PositiveIntegerField(default=3)
    skills = models.JSONField(default=list, blank=True) # list of skills: ['Deep Plowing', 'Paddy Harvesting', 'Laser Leveling']
    supported_machinery = models.JSONField(default=list, blank=True) # ['Tractor', 'Harvester', 'Rotavator']
    service_area = models.CharField(max_length=150, blank=True, default='')
    service_radius_km = models.FloatField(default=25.0)
    # Coordinates are absent until the Operator explicitly reports a browser GPS fix.
    current_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    current_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    working_hours = models.CharField(max_length=100, default='06:00 AM - 08:00 PM')
    is_available = models.BooleanField(default=False)
    is_online = models.BooleanField(default=False)
    last_seen_at = models.DateTimeField(auto_now=True)
    location_updated_at = models.DateTimeField(null=True, blank=True, default=None)
    current_work_status = models.CharField(max_length=50, default='Offline') # Available, On Job, Offline
    verification_status = models.CharField(max_length=20, choices=VERIFICATION_CHOICES, default='Pending')
    verification_notes = models.TextField(blank=True, default='')
    license_number = models.CharField(max_length=50, blank=True, default='')
    document_url = models.TextField(blank=True, default='') # link/base64 to driving license / operator certificate
    hourly_compensation_rate = models.DecimalField(max_digits=8, decimal_places=2, default=250.00)
    total_jobs_completed = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Operator: {self.user.username} [{self.verification_status}]"


class Equipment(models.Model):
    CATEGORY_CHOICES = (
        ('Tractor', 'Tractor'),
        ('Harvester', 'Harvester'),
        ('Rotavator', 'Rotavator'),
        ('Seeder', 'Seeder'),
        ('Sprayer', 'Sprayer'),
        ('Crop Protection Equipment', 'Crop Protection Equipment'),
        ('Other Agricultural Machinery', 'Other Agricultural Machinery'),
    )
    title = models.CharField(max_length=150)
    category = models.CharField(max_length=50, choices=CATEGORY_CHOICES)
    description = models.TextField()
    rental_price_per_hour = models.DecimalField(max_digits=10, decimal_places=2) # also serves as daily rate if we scale it
    location_latitude = models.DecimalField(max_digits=9, decimal_places=6)
    location_longitude = models.DecimalField(max_digits=9, decimal_places=6)
    address = models.CharField(max_length=255)
    APPROVAL_STATUS_CHOICES = (
        ('Pending', 'Pending'),
        ('Approved', 'Approved'),
        ('Rejected', 'Rejected'),
    )
    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name='equipment_listings')
    image_url = models.TextField(blank=True, null=True) # supports external URLs or base64 images
    is_available = models.BooleanField(default=True)
    # Keep is_verified for compatibility with existing clients; approval_status is canonical.
    is_verified = models.BooleanField(default=False)
    approval_status = models.CharField(max_length=20, choices=APPROVAL_STATUS_CHOICES, default='Pending')
    rejection_reason = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    
    # Machine Health Passport fields
    service_history = models.TextField(default='[]') # JSON String
    maintenance_records = models.TextField(default='[]') # JSON String
    purchase_details = models.TextField(default='{"year": 2024, "warranty": "2 years"}') # JSON String
    fuel_efficiency = models.CharField(max_length=50, default='4.5 Litres/Hour')
    breakdown_history = models.TextField(default='[]') # JSON String
    qr_code_data = models.TextField(blank=True, null=True)
    
    # IoT Predictive Sensor Simulation fields
    sensor_temperature = models.FloatField(default=78.5)
    sensor_vibration = models.CharField(max_length=20, default='Normal')
    sensor_oil_level = models.CharField(max_length=20, default='Optimal')
    last_sensor_update = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.title} - {self.category}"


class Booking(models.Model):
    STATUS_CHOICES = (
        ('Pending', 'Pending'),
        ('Approved', 'Approved'),
        ('Rejected', 'Rejected'),
        ('Awaiting Dispatch', 'Awaiting Dispatch'),
        ('In Transit', 'In Transit'),
        ('Arrived', 'Arrived'),
        ('In Progress', 'In Progress'),
        ('Completed', 'Completed'),
        ('Closed', 'Closed'),
        ('Cancelled', 'Cancelled'),
    )
    equipment = models.ForeignKey(Equipment, on_delete=models.CASCADE, related_name='bookings')
    farmer = models.ForeignKey(User, on_delete=models.CASCADE, related_name='bookings_made')
    start_date = models.DateTimeField()
    end_date = models.DateTimeField()
    # Farmer's requested destination is persisted so pricing, matching and GPS all use
    # the same real location (rather than a synthesized point near the equipment).
    farm_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    farm_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    farm_address = models.CharField(max_length=255, blank=True, default='')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Pending')
    total_cost = models.DecimalField(max_digits=10, decimal_places=2)
    delivery_option = models.CharField(max_length=50, default='Pickup') # Pickup or Delivery
    notes = models.TextField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    
    # Advanced features fields
    # Legacy compatibility field; this application has no escrow/payout integration.
    escrow_status = models.CharField(max_length=30, default='N/A')
    payment_status = models.CharField(max_length=20, default='Pending') # Pending, Authorized, Captured, Failed, Refund Pending, Refunded
    razorpay_order_id = models.CharField(max_length=100, blank=True, null=True)
    razorpay_payment_id = models.CharField(max_length=100, blank=True, null=True)
    paid_at = models.DateTimeField(blank=True, null=True)
    work_started_at = models.DateTimeField(blank=True, null=True)
    work_completed_at = models.DateTimeField(blank=True, null=True)
    equipment_returned_at = models.DateTimeField(blank=True, null=True)
    requires_return_confirmation = models.BooleanField(default=False)
    payment_before_approval = models.BooleanField(default=False)
    payment_hold_expires_at = models.DateTimeField(blank=True, null=True)
    booking_submitted_at = models.DateTimeField(blank=True, null=True)
    owner_approval_deadline = models.DateTimeField(blank=True, null=True)
    prepayment_expired = models.BooleanField(default=False)
    service_verified_at = models.DateTimeField(blank=True, null=True)
    operator_waiting_notified_at = models.DateTimeField(blank=True, null=True)
    operator_last_attempt_at = models.DateTimeField(blank=True, null=True, db_index=True)
    micro_rental_shared = models.BooleanField(default=False)
    insurance_opt_in = models.BooleanField(default=False)
    insurance_claim_status = models.CharField(max_length=30, default='N/A') # N/A, Submitted, Under Review, Paid, Denied
    
    # Operator requirement
    requires_operator = models.BooleanField(default=False)
    operator_assigned = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True, related_name='assigned_bookings'
    )
    # A Farmer's explicit AI-match selection is a preference persisted through owner
    # approval. It is distinct from the operator who has actually accepted the job.
    selected_operator_profile = models.ForeignKey(
        'OperatorProfile', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='selected_for_bookings'
    )
    
    # Damage Detection
    before_rental_image = models.TextField(blank=True, null=True)
    after_rental_image = models.TextField(blank=True, null=True)
    damage_severity = models.CharField(max_length=20, default='N/A') # N/A, None, Light, Medium, Severe
    damage_dispute_report = models.TextField(blank=True, null=True)
    
    # Blockchain Audit hash logs
    blockchain_contract_hash = models.CharField(max_length=66, blank=True, null=True)
    blockchain_ipfs_hash = models.CharField(max_length=46, blank=True, null=True)
    
    # Sustainability metrics
    carbon_saved_kg = models.FloatField(default=0.0)

    def __str__(self):
        return f"Booking #{self.id}: {self.farmer.username} -> {self.equipment.title} ({self.status})"


class BookingStatusEvent(models.Model):
    """Structured audit for newly recorded booking status transitions."""
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name='status_events')
    previous_status = models.CharField(max_length=20)
    new_status = models.CharField(max_length=20)
    actor = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='booking_status_events')
    actor_name = models.CharField(max_length=150, blank=True)
    actor_role = models.CharField(max_length=20)
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['recorded_at', 'id']


class BookingQuote(models.Model):
    """Short-lived, server-authored quote snapshot accepted by one Farmer booking."""
    quote_id = models.CharField(max_length=64, unique=True, db_index=True)
    farmer = models.ForeignKey(User, on_delete=models.CASCADE, related_name='booking_quotes')
    equipment = models.ForeignKey(Equipment, on_delete=models.CASCADE, related_name='booking_quotes')
    start_date = models.DateTimeField()
    end_date = models.DateTimeField()
    payload = models.JSONField(default=dict)
    pricing_breakdown = models.JSONField(default=dict)
    total_amount = models.DecimalField(max_digits=10, decimal_places=2)
    expires_at = models.DateTimeField(db_index=True)
    consumed_at = models.DateTimeField(null=True, blank=True)
    booking = models.OneToOneField(
        Booking, on_delete=models.SET_NULL, null=True, blank=True, related_name='quote_snapshot'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['farmer', 'equipment', 'expires_at']),
        ]

    def __str__(self):
        return f"Quote {self.quote_id} for Booking #{self.booking_id or 'unbooked'}"


class OperatorJobAssignment(models.Model):
    JOB_STATUS_CHOICES = (
        ('REQUESTED', 'REQUESTED'),
        ('ACCEPTED', 'ACCEPTED'),
        ('TRAVELLING_TO_PICKUP', 'TRAVELLING_TO_PICKUP'),
        ('ARRIVED_AT_PICKUP', 'ARRIVED_AT_PICKUP'),
        ('MACHINE_COLLECTED', 'MACHINE_COLLECTED'),
        ('TRAVELLING_TO_FARM', 'TRAVELLING_TO_FARM'),
        ('ARRIVED_AT_FARM', 'ARRIVED_AT_FARM'),
        ('IN_PROGRESS', 'IN_PROGRESS'),
        ('WORK_COMPLETED', 'WORK_COMPLETED'),
        ('RETURNING_TO_PICKUP', 'RETURNING_TO_PICKUP'),
        ('ARRIVED_AT_RETURN', 'ARRIVED_AT_RETURN'),
        ('COMPLETED', 'COMPLETED'),
        ('REJECTED', 'REJECTED'),
        ('CANCELLED', 'CANCELLED'),
    )

    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name='operator_assignments')
    operator = models.ForeignKey(OperatorProfile, on_delete=models.CASCADE, related_name='job_assignments')
    status = models.CharField(max_length=30, choices=JOB_STATUS_CHOICES, default='REQUESTED')
    
    # Financial compensation
    compensation_amount = models.DecimalField(max_digits=10, decimal_places=2, default=500.00)
    
    # Routing / GPS tracking data
    pickup_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    pickup_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    pickup_address = models.CharField(max_length=255, blank=True, default='')

    destination_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    destination_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    destination_address = models.CharField(max_length=255, blank=True, default='')

    # Last operator-reported position; absent until a location report is received.
    current_operator_lat = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    current_operator_lng = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True, default=None)
    
    estimated_travel_distance_km = models.FloatField(null=True, blank=True, default=None)
    estimated_arrival_minutes = models.IntegerField(null=True, blank=True, default=None)
    eta_timestamp = models.DateTimeField(null=True, blank=True)
    
    # Lifecycle Timestamps
    expires_at = models.DateTimeField(null=True, blank=True)
    requested_at = models.DateTimeField(auto_now_add=True)
    accepted_at = models.DateTimeField(null=True, blank=True)
    pickup_arrival_at = models.DateTimeField(null=True, blank=True)
    owner_handover_confirmed_at = models.DateTimeField(null=True, blank=True)
    machine_collected_at = models.DateTimeField(null=True, blank=True)
    farm_arrival_at = models.DateTimeField(null=True, blank=True)
    work_started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    rejected_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    
    rejection_reason = models.TextField(blank=True, default='')
    status_notes = models.TextField(blank=True, default='')

    class Meta:
        ordering = ['-requested_at']
        constraints = [
            models.UniqueConstraint(
                fields=['booking'],
                condition=models.Q(status__in=[
                    'REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
                    'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS',
                    'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'
                ]),
                name='uniq_active_operator_assignment_booking',
            ),
        ]

    def __str__(self):
        return f"JobAssignment #{self.id} for Booking #{self.booking_id} -> Op:{self.operator.user.username} ({self.status})"


class JobStatusHistory(models.Model):
    actor = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='job_status_events')
    actor_name = models.CharField(max_length=150, blank=True)
    actor_role = models.CharField(max_length=20, blank=True)
    assignment = models.ForeignKey(OperatorJobAssignment, on_delete=models.CASCADE, related_name='status_history')
    from_status = models.CharField(max_length=30, blank=True, default='')
    to_status = models.CharField(max_length=30)
    recorded_at = models.DateTimeField(auto_now_add=True)
    operator_lat = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    operator_lng = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    note = models.TextField(blank=True, default='')

    def __str__(self):
        return f"StatusHistory #{self.assignment_id}: {self.from_status} -> {self.to_status}"


class Review(models.Model):
    equipment = models.ForeignKey(Equipment, on_delete=models.CASCADE, related_name='reviews')
    author = models.ForeignKey(User, on_delete=models.CASCADE, related_name='reviews_written')
    rating = models.IntegerField(default=5) # 1 to 5 stars
    comment = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Review by {self.author.username} on {self.equipment.title} ({self.rating} stars)"


class Message(models.Model):
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name='chat_messages')
    sender = models.ForeignKey(User, on_delete=models.CASCADE, related_name='sent_messages')
    content = models.TextField()
    timestamp = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Message from {self.sender.username} at {self.timestamp}"


class Notification(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='notifications')
    content = models.TextField()
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Notification for {self.user.username}: {self.content[:30]}..."


class SupportTicket(models.Model):
    STATUS_CHOICES = (
        ('Open', 'Open'),
        ('In Progress', 'In Progress'),
        ('Closed', 'Closed'),
    )
    PRIORITY_CHOICES = (
        ('Low', 'Low'),
        ('Medium', 'Medium'),
        ('High', 'High'),
    )
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='support_tickets')
    subject = models.CharField(max_length=150)
    message = models.TextField()
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Open')
    priority = models.CharField(max_length=20, choices=PRIORITY_CHOICES, default='Medium')
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Ticket #{self.id}: {self.subject} ({self.status})"


class PricePrediction(models.Model):
    equipment_type = models.CharField(max_length=50)
    demand = models.CharField(max_length=20)
    season = models.CharField(max_length=20)
    location = models.CharField(max_length=150)
    min_price = models.DecimalField(max_digits=10, decimal_places=2)
    rec_price = models.DecimalField(max_digits=10, decimal_places=2)
    max_price = models.DecimalField(max_digits=10, decimal_places=2)
    predicted_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Price Prediction for {self.equipment_type} ({self.predicted_at.date()})"


class Recommendation(models.Model):
    crop_type = models.CharField(max_length=50)
    land_size = models.DecimalField(max_digits=5, decimal_places=2)
    task_type = models.CharField(max_length=50)
    recommended_equipment = models.TextField() # comma-separated or JSON string list
    confidence_score = models.DecimalField(max_digits=3, decimal_places=2)
    estimated_cost = models.DecimalField(max_digits=10, decimal_places=2)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Recommendation: {self.crop_type} -> {self.recommended_equipment}"


class PaymentTransaction(models.Model):
    STATUS_CHOICES = (
        ('Pending', 'Pending'),
        ('Authorized', 'Authorized'),
        ('Captured', 'Captured'),
        ('Failed', 'Failed'),
        ('Cancelled', 'Cancelled'),
        ('Refund Pending', 'Refund Pending'),
        ('Refunded', 'Refunded'),
    )
    # FULL explicitly preserves existing one-payment records. Installment
    # purposes cannot be used by the gateway until its reconciliation is upgraded.
    purpose = models.CharField(max_length=10, choices=(('FULL', 'Full (legacy)'), ('ADVANCE', 'Advance'), ('BALANCE', 'Balance')), default='FULL')
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name='payment_transactions')
    farmer = models.ForeignKey(User, on_delete=models.CASCADE, related_name='farmer_payments')
    razorpay_order_id = models.CharField(max_length=100, db_index=True)
    razorpay_payment_id = models.CharField(max_length=100, blank=True, null=True, db_index=True)
    razorpay_signature = models.CharField(max_length=255, blank=True, null=True)
    amount = models.DecimalField(max_digits=10, decimal_places=2) # In INR
    currency = models.CharField(max_length=10, default='INR')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Pending')
    rental_charge = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    operator_charge = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    insurance_fee = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    delivery_fee = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    tax_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    discount_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    refund_id = models.CharField(max_length=100, blank=True, null=True)
    refund_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    refund_reason = models.TextField(blank=True, null=True)
    receipt_number = models.CharField(max_length=100, blank=True, null=True)
    error_code = models.CharField(max_length=100, blank=True, null=True)
    error_description = models.TextField(blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Payment #{self.id}: Booking #{self.booking_id} - ₹{self.amount} ({self.status})"


class GeocodingRateLimit(models.Model):
    """Shared provider request gate; contains no location or personal data."""
    next_allowed_at = models.DateTimeField()
