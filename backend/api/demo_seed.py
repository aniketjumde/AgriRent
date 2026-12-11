"""Fictional, local-only Pune demo catalog. No bookings or payments are created."""
from decimal import Decimal
from django.utils import timezone
from .models import User, Equipment, OperatorProfile


DEMO_OPERATOR_VERIFICATION_NOTE = 'Fictional demo verification; not a real credential.'

PASSWORD = 'PuneDemo!2026'
DEMO_OPERATOR_COUNT = 30
DEMO_ACCOUNT_ROLES = (
    ('Farmer', 'demo_farmer_', 20),
    ('Owner', 'demo_owner_', 15),
    ('Operator', 'demo_operator_', DEMO_OPERATOR_COUNT),
)
# Town-centre coordinates for fictional demo inventory, not live operator GPS.
LOCATIONS = [
 ('Pune',18.5204,73.8567), ('Hinjawadi',18.5912,73.7389), ('Wakad',18.5975,73.7637),
 ('Tathawade',18.6187,73.7413), ('Mulshi',18.5100,73.5100), ('Maval',18.7520,73.4800),
 ('Talegaon Dabhade',18.7350,73.6756), ('Chakan',18.7606,73.8636),
 ('Shirur',18.8276,74.3740), ('Uruli Kanchan',18.4890,74.1350),
 ('Daund',18.4653,74.5838), ('Saswad',18.3410,74.0310),
]
# Photos are explicitly illustrative rather than photographs of these fictional machines.
# Attribution is included in each listing description and the accompanying credits file.
MACHINES = [
 ('Tractor', 'Field tractor', 650, '/images/demo/tractor.jpg', 'Sally V', 'CC BY-SA 4.0', 'https://commons.wikimedia.org/wiki/File:Tractor_plowing_the_field.jpg'),
 ('Harvester', 'Combine harvester', 2400, '/images/demo/harvester.jpg', 'Mick', 'CC BY 2.0', 'https://commons.wikimedia.org/wiki/File:Claas_Tucano_430_combine_harvester.jpg'),
 ('Rotavator', 'Rotary tiller', 450, '/images/demo/tiller.jpg', 'KVDP', 'Public domain', 'https://commons.wikimedia.org/wiki/File:TractorWithMountedRototiller.JPG'),
 ('Seeder', 'Seed drill', 380, '/images/demo/seed-drill.jpg', 'Alan Murray-Rust', 'CC BY-SA 2.0', 'https://commons.wikimedia.org/wiki/File:Seed_drill_-_geograph.org.uk_-_1771557.jpg'),
 ('Sprayer', 'Crop sprayer', 450, '/images/demo/sprayer.jpg', 'Lite-Trac', 'CC BY-SA 3.0', 'https://commons.wikimedia.org/wiki/File:Lite-Trac_Crop_Sprayer.jpg'),
 ('Crop Protection Equipment', 'Crop protection sprayer', 500, '/images/demo/sprayer.jpg', 'Lite-Trac', 'CC BY-SA 3.0', 'https://commons.wikimedia.org/wiki/File:Lite-Trac_Crop_Sprayer.jpg'),
 ('Other Agricultural Machinery', 'Mouldboard plough', 350, '/images/demo/plough.jpg', 'Amanda Slater', 'CC BY-SA 2.0', 'https://commons.wikimedia.org/wiki/File:Valtra_N101_tractor_with_Kverneland_LD_100_plough.jpg'),
 ('Other Agricultural Machinery', 'Mouldboard plough', 400, '/images/demo/plough.jpg', 'Amanda Slater', 'CC BY-SA 2.0', 'https://commons.wikimedia.org/wiki/File:Valtra_N101_tractor_with_Kverneland_LD_100_plough.jpg'),
]


def demo_operator_fixture(number, *, timestamp=None):
    """Return fictional, local-demo dispatch data for one operator account."""
    index = number - 1
    town, latitude, longitude = LOCATIONS[index % len(LOCATIONS)]
    supported_machinery = [
        'Tractor', 'Rotavator', 'Seeder', 'Sprayer', 'Other Agricultural Machinery',
    ]
    # Spread niche equipment skills across every seeded town instead of aligning
    # them with a modulo pattern that leaves whole service areas uncovered.
    if index < len(LOCATIONS):
        supported_machinery.append('Harvester')
    elif index < 2 * len(LOCATIONS):
        supported_machinery.append('Crop Protection Equipment')
    return {
        'supported_machinery': supported_machinery,
        'service_area': f'{town}, Pune district (demo)',
        'service_radius_km': 25 if index % 2 else 35,
        # These are clearly fictional town-centre fixtures, never real GPS.
        'current_latitude': latitude,
        'current_longitude': longitude,
        'location_updated_at': timestamp or timezone.now(),
    }


def refresh_demo_operator_fixtures():
    """Refresh seeded operator skills and fictional GPS only in demo-mode callers."""
    timestamp = timezone.now()
    updated = 0
    for number in range(1, DEMO_OPERATOR_COUNT + 1):
        username = f'demo_operator_{number:02d}'
        user = User.objects.filter(
            username=username, email=f'{username}@example.test', role='Operator', is_active=True,
        ).first()
        if not user:
            continue
        profile = OperatorProfile.objects.filter(
            user=user, verification_notes=DEMO_OPERATOR_VERIFICATION_NOTE,
        ).first()
        if not profile:
            continue
        fixture = demo_operator_fixture(number, timestamp=timestamp)
        for field, value in fixture.items():
            setattr(profile, field, value)
        profile.save(update_fields=[*fixture.keys(), 'updated_at'])
        updated += 1
    return updated


def refresh_demo_operator_location_timestamps():
    """Keep unchanged fictional Pune fixture points fresh for the isolated demo worker."""
    timestamp = timezone.now()
    updated = 0
    for number in range(1, DEMO_OPERATOR_COUNT + 1):
        username = f'demo_operator_{number:02d}'
        user = User.objects.filter(
            username=username, email=f'{username}@example.test', role='Operator', is_active=True,
        ).first()
        if not user:
            continue
        profile = OperatorProfile.objects.filter(
            user=user, verification_notes=DEMO_OPERATOR_VERIFICATION_NOTE,
        ).first()
        if not profile or profile.is_online or profile.is_available:
            continue
        _town, latitude, longitude = LOCATIONS[(number - 1) % len(LOCATIONS)]
        if (profile.current_latitude != Decimal(str(latitude))
                or profile.current_longitude != Decimal(str(longitude))):
            # A user-reported location is no longer the static demo fixture. Do not
            # renew its timestamp or replace it with a fictional town-centre point.
            continue
        profile.location_updated_at = timestamp
        profile.save(update_fields=['location_updated_at', 'updated_at'])
        updated += 1
    return updated


def create_demo_person(role, number):
    """Create one fictional seed identity and its operator profile, if needed."""
    prefix = next(prefix for item_role, prefix, _ in DEMO_ACCOUNT_ROLES if item_role == role)
    username = f'{prefix}{number:02d}'
    user = User.objects.create_user(username=username, email=f'{username}@example.test', password=PASSWORD,
        first_name='Demo', last_name=f'{role} {number:02d}', role=role, is_verified=True, is_email_verified=True,
        aadhaar_kyc_status='Not Started', aadhaar_number_masked='', phone_number='')
    if role == 'Operator':
        i = number - 1
        fixture = demo_operator_fixture(number)
        OperatorProfile.objects.create(user=user, full_name=f'Demo Operator {number:02d}',
            verification_status='Verified', verification_notes=DEMO_OPERATOR_VERIFICATION_NOTE,
            skills=['Fictional demo machinery operation'], **fixture,
            is_online=False, is_available=False, current_work_status='Offline',
            working_hours='06:00 AM - 06:00 PM', license_number='',
            hourly_compensation_rate=Decimal(str(180 + (i % 5)*30)), experience_years=2+i%8)
    return user


def create_demo_data():
    people = {}
    for role, _prefix, count in DEMO_ACCOUNT_ROLES:
        people[role] = [create_demo_person(role, i) for i in range(1, count + 1)]
    for i in range(60):
        town, lat, lng = LOCATIONS[i % len(LOCATIONS)]
        category, title, price, image, author, license_name, source = MACHINES[i % len(MACHINES)]
        Equipment.objects.create(owner=people['Owner'][i % len(people['Owner'])],
            title=f'{title} · {town} #{i+1:02d}', category=category,
            description=(f'Fictional demonstration listing for {title.lower()} hire in {town}. '
                         f'Photo is illustrative, not the listed machine. Photo: {author}, {license_name}; {source}.'),
            rental_price_per_hour=Decimal(str(price + (i % 4)*25)), location_latitude=lat, location_longitude=lng,
            address=f'{town}, Pune district, Maharashtra (demo)', image_url=image, is_available=True,
            approval_status='Approved', is_verified=True, purchase_details='{}', fuel_efficiency='Not supplied')
    return {'farmers':20, 'owners':15, 'operators':30, 'equipment':60}
