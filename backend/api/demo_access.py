"""Opt-in local demo credentials; never exposed on real or production databases."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import authenticate
from django.db import connection
from rest_framework import permissions
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from .demo_seed import PASSWORD
from .models import User


DEMO_IDENTITIES = (
    ('Farmer', 'demo_farmer_01'),
    ('Owner', 'demo_owner_01'),
    ('Operator', 'demo_operator_01'),
    ('Admin', 'demo_admin'),
)


def demo_access_enabled():
    """Fail closed unless Django is using its explicitly isolated demo SQLite file."""
    if not (settings.DEBUG and getattr(settings, 'AGRIRENT_DEMO_MODE', False)):
        return False
    target = settings.BASE_DIR / 'demo.sqlite3'
    if target.is_symlink() or not target.is_file() or connection.vendor != 'sqlite':
        return False
    return Path(connection.settings_dict['NAME']).resolve() == target.resolve()


@api_view(['GET'])
@authentication_classes([])
@permission_classes([permissions.AllowAny])
def demo_access_view(request):
    if not demo_access_enabled():
        response = Response({'detail': 'Not found.'}, status=404)
    else:
        accounts = []
        for role, username in DEMO_IDENTITIES:
            expected_email = f'{username}@example.test'
            user = User.objects.filter(username=username, email=expected_email, role=role, is_active=True).first()
            # Check the configured authentication backends, not just a username or
            # password hash. A preserved admin may have a different password.
            authenticated = authenticate(request=request, email=expected_email, password=PASSWORD) if user else None
            available = bool(user and authenticated and user.pk == authenticated.pk and (role != 'Admin' or user.is_superuser))
            account = {'role': role, 'available': available}
            if available:
                account.update(email=user.email, password=PASSWORD)
            accounts.append(account)
        response = Response({'accounts': accounts})
    response['Cache-Control'] = 'no-store, private'
    return response
