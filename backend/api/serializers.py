import re
from django.contrib.auth.password_validation import validate_password
from django.utils import timezone
from rest_framework import serializers
from .models import (
    User, Equipment, Booking, Review, Message, Notification, SupportTicket,
    PricePrediction, Recommendation, OperatorProfile, OperatorJobAssignment, JobStatusHistory, PaymentTransaction
)

class OperatorProfileSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source='user.username', read_only=True)
    user_id = serializers.IntegerField(source='user.id', read_only=True)
    reliability_score = serializers.FloatField(source='user.reliability_score', read_only=True)
    aadhaar_kyc_status = serializers.CharField(source='user.aadhaar_kyc_status', read_only=True)
    current_work_status = serializers.SerializerMethodField()
    total_jobs_completed = serializers.SerializerMethodField()

    def get_current_work_status(self, obj):
        from .workflow_service import operator_work_status
        return operator_work_status(obj)

    def get_total_jobs_completed(self, obj):
        return obj.job_assignments.filter(status='COMPLETED').count()

    class Meta:
        model = OperatorProfile
        fields = (
            'id', 'user_id', 'username', 'full_name', 'photo_url', 'phone', 'experience_years',
            'skills', 'supported_machinery', 'service_area', 'service_radius_km',
            'current_latitude', 'current_longitude', 'working_hours', 'is_available', 'is_online', 'last_seen_at', 'location_updated_at',
            'current_work_status', 'verification_status', 'verification_notes',
            'license_number', 'document_url', 'hourly_compensation_rate',
            'total_jobs_completed', 'reliability_score', 'aadhaar_kyc_status',
            'created_at', 'updated_at'
        )
        read_only_fields = ('location_updated_at', 'user_id', 'username', 'verification_status', 'reliability_score', 'aadhaar_kyc_status', 'total_jobs_completed')


class UserSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True)
    email = serializers.EmailField(required=True)

    class Meta:
        model = User
        fields = (
            'id', 'username', 'email', 'password', 'role', 'phone_number',
            'is_verified', 'is_email_verified', 'reliability_score',
            'aadhaar_kyc_status', 'aadhaar_number_masked'
        )
        read_only_fields = ('is_verified', 'is_email_verified', 'reliability_score', 'aadhaar_kyc_status', 'aadhaar_number_masked')

    def validate_username(self, value):
        trimmed = value.strip()
        if not trimmed:
            raise serializers.ValidationError("Username cannot be empty.")
        if len(trimmed) < 3 or len(trimmed) > 30:
            raise serializers.ValidationError("Username must be between 3 and 30 characters.")
        # Reject an email as username
        if '@' in trimmed:
            raise serializers.ValidationError("Username cannot be an email address. Choose a distinct username.")
        # Allowed characters: alphanumeric, underscores, hyphens
        if not re.match(r'^[a-zA-Z0-9_\-]+$', trimmed):
            raise serializers.ValidationError("Username can only contain letters, numbers, underscores, and hyphens.")
        if User.objects.filter(username__iexact=trimmed).exists():
            raise serializers.ValidationError("This username is already taken. Please choose another.")
        return trimmed

    def validate_email(self, value):
        normalized = value.strip().lower()
        if not normalized:
            raise serializers.ValidationError("Email address is required.")
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError("An account with this email address already exists.")
        return normalized

    def validate_phone_number(self, value):
        if not value:
            return ""
        raw = value.strip()
        # Normalize spaces and dashes
        cleaned = re.sub(r'[\s\-()]', '', raw)
        # Check standard formats: Indian (+91... or 10 digits starting 6-9) or E.164 (+ followed by 7-15 digits)
        if re.match(r'^(\+91)?[6-9]\d{9}$', cleaned) or re.match(r'^\+[1-9]\d{7,14}$', cleaned):
            # Format cleanly with +91 if 10-digit Indian number
            if len(cleaned) == 10 and cleaned[0] in '6789':
                return f"+91{cleaned}"
            return cleaned
        raise serializers.ValidationError("Invalid phone number format. Enter a valid 10-digit mobile number or standard +country code number.")

    def validate_password(self, value):
        if not value or not value.strip():
            raise serializers.ValidationError("Password cannot be empty or contain only whitespace.")
        if len(value) < 12:
            raise serializers.ValidationError("Password must be at least 12 characters long.")
        validate_password(value)
        return value

    def validate_role(self, value):
        if value == 'Admin':
            raise serializers.ValidationError("Admin accounts cannot be created via public registration.")
        if value not in ['Farmer', 'Owner', 'Operator']:
            raise serializers.ValidationError("Invalid role selected.")
        return value

    def create(self, validated_data):
        role = validated_data.get('role', 'Farmer')
        raw_password = validated_data.pop('password')
        
        user = User.objects.create_user(
            username=validated_data['username'],
            email=validated_data['email'],
            role=role,
            phone_number=validated_data.get('phone_number', ''),
            is_verified=True,
            is_email_verified=True,
            reliability_score=4.8,
            aadhaar_kyc_status='Verified',
            aadhaar_number_masked='XXXX-XXXX-1234'
        )
        user.set_password(raw_password)
        user.save()

        # If registered as Operator, auto-create associated OperatorProfile
        if role == 'Operator':
            OperatorProfile.objects.create(
                user=user,
                full_name=user.username.capitalize(),
                phone=user.phone_number or '',
                skills=['Machinery Operation', 'Field Maintenance'],
                supported_machinery=['Tractor', 'Harvester', 'Rotavator'],
                verification_status='Pending'
            )

        return user


class UserProfileSerializer(serializers.ModelSerializer):
    operator_profile = OperatorProfileSerializer(read_only=True)

    class Meta:
        model = User
        fields = (
            'id', 'username', 'email', 'role', 'phone_number',
            'is_verified', 'is_email_verified',
            'reliability_score', 'aadhaar_kyc_status', 'aadhaar_number_masked',
            'operator_profile'
        )


class ReviewSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source='author.username', read_only=True)

    class Meta:
        model = Review
        fields = ('id', 'equipment', 'author', 'author_name', 'rating', 'comment', 'created_at')
        read_only_fields = ('author',)


class EquipmentSerializer(serializers.ModelSerializer):
    owner_name = serializers.CharField(source='owner.username', read_only=True)
    owner_reliability = serializers.FloatField(source='owner.reliability_score', read_only=True)
    reviews = ReviewSerializer(many=True, read_only=True)
    average_rating = serializers.SerializerMethodField()
    current_availability_status = serializers.SerializerMethodField()

    class Meta:
        model = Equipment
        fields = (
            'id', 'title', 'category', 'description', 'rental_price_per_hour',
            'location_latitude', 'location_longitude', 'address', 'owner',
            'owner_name', 'owner_reliability',
            'image_url', 'is_available', 'is_verified', 'approval_status', 'rejection_reason',
            'created_at', 'reviews', 'average_rating', 'fuel_efficiency', 'current_availability_status'
        )
        read_only_fields = ('owner', 'is_verified', 'approval_status', 'rejection_reason')

    def get_current_availability_status(self, obj):
        # Current status is separate from a requested future schedule.
        from datetime import timedelta
        from .reservation_rules import availability
        now = timezone.now()
        return availability(obj, now, now + timedelta(seconds=1))

    def validate_location_latitude(self, value):
        if not value.is_finite() or not -90 <= value <= 90:
            raise serializers.ValidationError('Latitude must be between -90 and 90.')
        return value

    def validate_location_longitude(self, value):
        if not value.is_finite() or not -180 <= value <= 180:
            raise serializers.ValidationError('Longitude must be between -180 and 180.')
        return value

    def validate_address(self, value):
        if not value.strip():
            raise serializers.ValidationError('A machinery address is required.')
        return value.strip()

    def validate(self, attrs):
        if ('location_latitude' in attrs) != ('location_longitude' in attrs):
            raise serializers.ValidationError('Supply latitude and longitude together.')
        return attrs

    def get_average_rating(self, obj):
        ratings = obj.reviews.values_list('rating', flat=True)
        if ratings:
            return round(sum(ratings) / len(ratings), 1)
        return 0.0


class JobStatusHistorySerializer(serializers.ModelSerializer):
    operator_lat = serializers.SerializerMethodField()
    operator_lng = serializers.SerializerMethodField()

    def _location_is_shareable(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not request or not user or not getattr(user, 'is_authenticated', False):
            return False
        assignment = obj.assignment
        is_participant = (
            user.role == 'Admin'
            or (user.role == 'Farmer' and assignment.booking.farmer_id == user.id)
            or (user.role == 'Owner' and assignment.booking.equipment.owner_id == user.id)
            or (user.role == 'Operator' and assignment.operator.user_id == user.id)
        )
        return is_participant and assignment.status in {
            'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
            'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN', 'COMPLETED',
        }

    def get_operator_lat(self, obj):
        return obj.operator_lat if self._location_is_shareable(obj) else None

    def get_operator_lng(self, obj):
        return obj.operator_lng if self._location_is_shareable(obj) else None

    class Meta:
        model = JobStatusHistory
        fields = ('id', 'assignment', 'from_status', 'to_status', 'actor_name', 'actor_role', 'recorded_at', 'operator_lat', 'operator_lng', 'note')


class OperatorJobAssignmentSerializer(serializers.ModelSerializer):
    operator_name = serializers.CharField(source='operator.full_name', read_only=True)
    operator_username = serializers.CharField(source='operator.user.username', read_only=True)
    operator_phone = serializers.SerializerMethodField()
    operator_rating = serializers.FloatField(source='operator.user.reliability_score', read_only=True)
    current_operator_lat = serializers.SerializerMethodField()
    current_operator_lng = serializers.SerializerMethodField()
    destination_latitude = serializers.SerializerMethodField()
    destination_longitude = serializers.SerializerMethodField()
    destination_address = serializers.SerializerMethodField()
    
    # Nested booking and equipment info
    booking_id = serializers.IntegerField(source='booking.id', read_only=True)
    booking_status = serializers.CharField(source='booking.status', read_only=True)
    actions = serializers.SerializerMethodField()
    needs_reconciliation = serializers.SerializerMethodField()
    farmer_name = serializers.CharField(source='booking.farmer.username', read_only=True)
    farmer_phone = serializers.SerializerMethodField()
    owner_name = serializers.CharField(source='booking.equipment.owner.username', read_only=True)
    owner_phone = serializers.SerializerMethodField()
    machine_title = serializers.CharField(source='booking.equipment.title', read_only=True)
    machine_category = serializers.CharField(source='booking.equipment.category', read_only=True)
    machine_image = serializers.CharField(source='booking.equipment.image_url', read_only=True)
    start_date = serializers.DateTimeField(source='booking.start_date', read_only=True)
    end_date = serializers.DateTimeField(source='booking.end_date', read_only=True)
    status_history = JobStatusHistorySerializer(many=True, read_only=True)
    work_duration_seconds = serializers.SerializerMethodField()

    CONTACT_SHARING_STATES = {
        'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
        'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN', 'COMPLETED',
    }

    def get_work_duration_seconds(self, obj):
        if obj.work_started_at is None or obj.completed_at is None:
            return None
        return max(0, int((obj.completed_at - obj.work_started_at).total_seconds()))

    def get_actions(self, obj):
        from .booking_eligibility import booking_actions
        from .operator_views import operator_next_action
        user = getattr(self.context.get('request'), 'user', None)
        return {**booking_actions(obj.booking, user), 'operator_next': operator_next_action(obj, user)}

    def get_needs_reconciliation(self, obj):
        from .workflow_service import ACTIVE_ASSIGNMENT_STATUSES, TERMINAL_BOOKING_STATUSES
        from django.utils import timezone
        if obj.status not in ACTIVE_ASSIGNMENT_STATUSES:
            return False
        if obj.booking.equipment_returned_at or (obj.status in {'ACCEPTED', 'REQUESTED'} and
                (obj.booking.end_date <= timezone.now() or obj.booking.status not in {'Approved', 'Awaiting Dispatch'})):
            return True
        return obj.booking.status in TERMINAL_BOOKING_STATUSES and not (obj.booking.status == 'Completed' and obj.status in {'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'})

    def _request_user_is_participant(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not request or not user or not getattr(user, 'is_authenticated', False):
            return False
        return (
            user.role == 'Admin'
            or (user.role == 'Farmer' and obj.booking.farmer_id == user.id)
            or (user.role == 'Owner' and obj.booking.equipment.owner_id == user.id)
            or (user.role == 'Operator' and obj.operator.user_id == user.id)
        )

    def _location_is_shareable(self, obj):
        return self._request_user_is_participant(obj) and obj.status in self.CONTACT_SHARING_STATES

    def get_operator_phone(self, obj):
        return (obj.operator.phone or obj.operator.user.phone_number) if self._location_is_shareable(obj) else ''

    def get_farmer_phone(self, obj):
        return obj.booking.farmer.phone_number if self._location_is_shareable(obj) else ''

    def get_owner_phone(self, obj):
        return obj.booking.equipment.owner.phone_number if self._location_is_shareable(obj) else ''

    def get_current_operator_lat(self, obj):
        return float(obj.current_operator_lat) if self._location_is_shareable(obj) and obj.current_operator_lat is not None else None

    def get_current_operator_lng(self, obj):
        return float(obj.current_operator_lng) if self._location_is_shareable(obj) and obj.current_operator_lng is not None else None

    def get_destination_latitude(self, obj):
        return float(obj.destination_latitude) if self._location_is_shareable(obj) and obj.destination_latitude is not None else None

    def get_destination_longitude(self, obj):
        return float(obj.destination_longitude) if self._location_is_shareable(obj) and obj.destination_longitude is not None else None

    def get_destination_address(self, obj):
        return obj.destination_address if self._location_is_shareable(obj) else ''

    class Meta:
        model = OperatorJobAssignment
        fields = (
            'id', 'booking', 'booking_id', 'booking_status', 'needs_reconciliation', 'actions', 'operator', 'operator_name', 'operator_username',
            'operator_phone', 'operator_rating', 'status', 'compensation_amount',
            'pickup_latitude', 'pickup_longitude', 'pickup_address',
            'destination_latitude', 'destination_longitude', 'destination_address',
            'current_operator_lat', 'current_operator_lng',
            'estimated_travel_distance_km', 'estimated_arrival_minutes', 'eta_timestamp',
            'farmer_name', 'farmer_phone', 'owner_name', 'owner_phone',
            'machine_title', 'machine_category', 'machine_image',
            'start_date', 'end_date', 'expires_at',
            'requested_at', 'accepted_at', 'pickup_arrival_at', 'owner_handover_confirmed_at', 'machine_collected_at',
            'farm_arrival_at', 'work_started_at', 'completed_at', 'work_duration_seconds', 'rejected_at', 'cancelled_at',
            'rejection_reason', 'status_notes', 'status_history'
        )
        read_only_fields = ('requested_at', 'accepted_at', 'completed_at')


class BookingSerializer(serializers.ModelSerializer):
    work_duration_seconds = serializers.SerializerMethodField()
    operator_matching_status = serializers.SerializerMethodField()
    farmer_name = serializers.CharField(source='farmer.username', read_only=True)
    farmer_reliability = serializers.FloatField(source='farmer.reliability_score', read_only=True)
    equipment_details = EquipmentSerializer(source='equipment', read_only=True)
    operator_assigned_name = serializers.CharField(source='operator_assigned.username', read_only=True, default='')
    latest_assignment = serializers.SerializerMethodField()
    operator_assignment_details = serializers.SerializerMethodField()
    status_events = serializers.SerializerMethodField()
    actions = serializers.SerializerMethodField()
    farm_latitude = serializers.SerializerMethodField()
    farm_longitude = serializers.SerializerMethodField()
    farm_address = serializers.SerializerMethodField()
    quote_id = serializers.SerializerMethodField()
    quote_expires_at = serializers.SerializerMethodField()
    razorpay_order_id = serializers.SerializerMethodField()
    razorpay_payment_id = serializers.SerializerMethodField()

    class Meta:
        model = Booking
        fields = (
            'id', 'equipment', 'equipment_details', 'farmer', 'farmer_name',
            'farmer_reliability', 'start_date', 'end_date', 'farm_latitude', 'farm_longitude', 'farm_address',
            'status', 'total_cost', 'work_started_at', 'work_completed_at', 'work_duration_seconds', 'delivery_option', 'notes', 'created_at', 'quote_id', 'quote_expires_at',
            'escrow_status', 'payment_status', 'razorpay_order_id', 'razorpay_payment_id', 'paid_at', 'equipment_returned_at', 'requires_return_confirmation', 'payment_before_approval', 'payment_hold_expires_at', 'booking_submitted_at', 'owner_approval_deadline', 'service_verified_at', 'micro_rental_shared', 'insurance_opt_in',
            'insurance_claim_status', 'requires_operator', 'selected_operator_profile', 'operator_assigned',
            'operator_assigned_name', 'latest_assignment', 'operator_assignment_details', 'operator_matching_status', 'status_events', 'actions',
            'before_rental_image', 'after_rental_image',
            'damage_severity', 'damage_dispute_report', 'blockchain_contract_hash',
            'blockchain_ipfs_hash', 'carbon_saved_kg'
        )
        read_only_fields = ('farmer', 'total_cost', 'selected_operator_profile', 'equipment_returned_at', 'requires_return_confirmation', 'work_started_at', 'work_completed_at', 'payment_before_approval', 'payment_hold_expires_at', 'booking_submitted_at', 'owner_approval_deadline', 'service_verified_at')

    def get_operator_matching_status(self, obj):
        if not obj.requires_operator or obj.status not in {'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress'}:
            return None
        from .operator_views import OP_ACTIVE_ASSIGNMENT_STATES
        active = obj.operator_assignments.filter(status__in=OP_ACTIVE_ASSIGNMENT_STATES).exclude(status='REQUESTED', expires_at__lte=timezone.now())
        if obj.operator_assigned_id:
            return 'Assigned' if active.filter(operator__user_id=obj.operator_assigned_id).exists() else 'Needs Reconciliation'
        if active.exists():
            return 'Offer Pending'
        return 'Searching for Operator...' if obj.status in {'Approved', 'Awaiting Dispatch'} else 'Needs Reconciliation'

    def get_work_duration_seconds(self, obj):
        if not obj.work_started_at or not obj.work_completed_at:
            return None
        return max(0, int((obj.work_completed_at - obj.work_started_at).total_seconds()))

    def get_status_events(self, obj):
        user = getattr(self.context.get('request'), 'user', None)
        if not user or not getattr(user, 'is_authenticated', False):
            return []
        if not (user.role == 'Admin' or obj.farmer_id == user.id or obj.equipment.owner_id == user.id or obj.operator_assigned_id == user.id):
            return []
        return list(obj.status_events.values('previous_status', 'new_status', 'actor_name', 'actor_role', 'recorded_at'))

    def get_actions(self, obj):
        from .booking_eligibility import booking_actions
        return booking_actions(obj, getattr(self.context.get('request'), 'user', None))

    def _farm_location_is_shareable(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not request or not user or not getattr(user, 'is_authenticated', False):
            return False
        if user.role == 'Admin':
            return True
        if user.role == 'Farmer':
            return obj.farmer_id == user.id
        if user.role == 'Owner':
            return obj.equipment.owner_id == user.id
        if user.role != 'Operator' or not obj.requires_operator:
            return False
        return obj.operator_assignments.filter(
            operator__user=user,
            status__in=OperatorJobAssignmentSerializer.CONTACT_SHARING_STATES,
        ).exists()

    def get_farm_latitude(self, obj):
        return obj.farm_latitude if self._farm_location_is_shareable(obj) else None

    def get_farm_longitude(self, obj):
        return obj.farm_longitude if self._farm_location_is_shareable(obj) else None

    def get_farm_address(self, obj):
        return obj.farm_address if self._farm_location_is_shareable(obj) else ''

    def _can_view_payment_provider_ids(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not request or not user or not getattr(user, 'is_authenticated', False):
            return False
        return user.role == 'Admin' or (user.role == 'Farmer' and obj.farmer_id == user.id)

    def get_razorpay_order_id(self, obj):
        return obj.razorpay_order_id if self._can_view_payment_provider_ids(obj) else None

    def get_razorpay_payment_id(self, obj):
        return obj.razorpay_payment_id if self._can_view_payment_provider_ids(obj) else None

    def get_quote_id(self, obj):
        quote = getattr(obj, 'quote_snapshot', None)
        return quote.quote_id if quote else None

    def get_quote_expires_at(self, obj):
        quote = getattr(obj, 'quote_snapshot', None)
        return quote.expires_at if quote else None

    def get_operator_assignment_details(self, obj):
        user = getattr(self.context.get('request'), 'user', None)
        if not obj.requires_operator or not user or not getattr(user, 'is_authenticated', False):
            return None
        if not (user.role == 'Admin' or (user.role == 'Farmer' and obj.farmer_id == user.id)
                or (user.role == 'Owner' and obj.equipment.owner_id == user.id)):
            return None
        from .operator_views import OP_ACTIVE_ASSIGNMENT_STATES
        assignments = obj.operator_assignments.select_related('operator', 'operator__user')
        # Prefer a currently valid offer/assignment over older rejected offers.
        current = assignments.filter(status__in=OP_ACTIVE_ASSIGNMENT_STATES).exclude(
            status='REQUESTED', expires_at__lte=timezone.now()).order_by('-requested_at', '-id').first()
        if not current:
            if obj.status == 'Pending':
                return {'status': 'Awaiting Owner Approval'}
            if obj.operator_assigned_id and obj.status in {'Approved', 'Awaiting Dispatch'}:
                return {'status': 'Needs Reconciliation'}
            if obj.status in {'Approved', 'Awaiting Dispatch'}:
                return {'status': 'Searching for Operator...'}
        latest = current or assignments.order_by('-requested_at', '-id').first()
        if not latest:
            if obj.status in {'Approved', 'Awaiting Dispatch'}:
                return {'status': 'Searching for Operator...'}
            return {'status': 'No active operator request'}
        if latest.status == 'REQUESTED':
            display_status = 'Expired' if latest.expires_at and latest.expires_at <= timezone.now() else 'Request Sent'
        elif latest.status == 'REJECTED':
            display_status = 'Rejected'
        elif latest.status == 'CANCELLED' and latest.status_notes == 'Operator offer expired before acceptance.':
            display_status = 'Expired'
        elif latest.accepted_at and latest.status in OperatorJobAssignmentSerializer.CONTACT_SHARING_STATES:
            display_status = 'Accepted'
        elif latest.status == 'CANCELLED':
            display_status = 'No active operator request'
        else:
            display_status = 'Searching for Operator...' if obj.status in {'Approved', 'Awaiting Dispatch'} else 'No active operator request'
        profile = latest.operator
        confirmed = display_status == 'Accepted'
        return {
            'id': latest.id, 'status': display_status,
            'operator_name': profile.full_name or profile.user.get_full_name() or profile.user.username,
            'photo_url': profile.photo_url,
            'verification_status': profile.verification_status,
            'supported_machinery': profile.supported_machinery,
            'requested_at': latest.requested_at, 'accepted_at': latest.accepted_at if confirmed else None,
            'phone': (profile.phone or profile.user.phone_number or '') if confirmed else '',
            'email': (profile.user.email or '') if confirmed else '',
        }

    def get_latest_assignment(self, obj):
        latest = obj.operator_assignments.order_by('-requested_at').first()
        if not latest:
            return None
        assignment_serializer = OperatorJobAssignmentSerializer(context=self.context)
        if not assignment_serializer._request_user_is_participant(latest):
            return None
        accepted = assignment_serializer._location_is_shareable(latest)
        return {
            'id': latest.id,
            'status': latest.status,
            'owner_handover_confirmed_at': latest.owner_handover_confirmed_at,
            'operator_name': latest.operator.full_name or latest.operator.user.username,
            'operator_phone': (latest.operator.phone or latest.operator.user.phone_number) if accepted else '',
            'current_operator_lat': float(latest.current_operator_lat) if accepted and latest.current_operator_lat is not None else None,
            'current_operator_lng': float(latest.current_operator_lng) if accepted and latest.current_operator_lng is not None else None,
            'estimated_arrival_minutes': latest.estimated_arrival_minutes,
            'estimated_travel_distance_km': latest.estimated_travel_distance_km,
            'compensation_amount': float(latest.compensation_amount) if accepted else None
        }


class MessageSerializer(serializers.ModelSerializer):
    sender_name = serializers.CharField(source='sender.username', read_only=True)

    class Meta:
        model = Message
        fields = ('id', 'booking', 'sender', 'sender_name', 'content', 'timestamp')
        read_only_fields = ('sender',)


class NotificationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Notification
        fields = ('id', 'user', 'content', 'is_read', 'created_at')


class SupportTicketSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source='user.username', read_only=True)

    class Meta:
        model = SupportTicket
        fields = ('id', 'user', 'username', 'subject', 'message', 'status', 'priority', 'created_at')
        read_only_fields = ('user',)


class PricePredictionSerializer(serializers.ModelSerializer):
    class Meta:
        model = PricePrediction
        fields = '__all__'


class RecommendationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Recommendation
        fields = '__all__'


class PaymentTransactionSerializer(serializers.ModelSerializer):
    farmer_name = serializers.CharField(source='farmer.username', read_only=True)
    equipment_title = serializers.CharField(source='booking.equipment.title', read_only=True)
    razorpay_order_id = serializers.SerializerMethodField()
    razorpay_payment_id = serializers.SerializerMethodField()
    refund_id = serializers.SerializerMethodField()
    refund_reason = serializers.SerializerMethodField()
    error_code = serializers.SerializerMethodField()
    error_description = serializers.SerializerMethodField()

    def _can_view_provider_details(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not request or not user or not getattr(user, 'is_authenticated', False):
            return False
        return user.role == 'Admin' or (user.role == 'Farmer' and obj.farmer_id == user.id)

    def get_razorpay_order_id(self, obj):
        return obj.razorpay_order_id if self._can_view_provider_details(obj) else None

    def get_razorpay_payment_id(self, obj):
        return obj.razorpay_payment_id if self._can_view_provider_details(obj) else None

    def get_refund_id(self, obj):
        return obj.refund_id if self._can_view_provider_details(obj) else None

    def get_refund_reason(self, obj):
        return obj.refund_reason if self._can_view_provider_details(obj) else None

    def get_error_code(self, obj):
        return obj.error_code if self._can_view_provider_details(obj) else None

    def get_error_description(self, obj):
        return obj.error_description if self._can_view_provider_details(obj) else None

    class Meta:
        model = PaymentTransaction
        fields = (
            'id', 'booking', 'farmer', 'farmer_name', 'equipment_title',
            'razorpay_order_id', 'razorpay_payment_id', 'amount', 'currency', 'purpose',
            'status', 'rental_charge', 'operator_charge', 'insurance_fee',
            'delivery_fee', 'tax_amount', 'discount_amount', 'refund_id',
            'refund_amount', 'refund_reason', 'receipt_number', 'error_code',
            'error_description', 'created_at', 'updated_at'
        )
        read_only_fields = ('farmer',)
