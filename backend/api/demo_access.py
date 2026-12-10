"""Opt-in local demo credentials; never exposed on real or production databases."""
from pathlib import Path

from django.conf import settings
from django.contrib.auth import authenticate
from django.db import connection
from rest_framework import permissions
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from .demo_seed import DEMO_ACCOUNT_ROLES, PASSWORD
from .models import User


DEMO_ADMIN = ('Admin', 'demo_admin')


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
        identities = [
            (role, f'{prefix}{number:02d}')
            for role, prefix, count in DEMO_ACCOUNT_ROLES
            for number in range(1, count + 1)
        ]
        identities.append(DEMO_ADMIN)

        accounts = []
        for role, username in identities:
            expected_email = f'{username}@example.test'
            user = User.objects.filter(username=username, email=expected_email, role=role, is_active=True).first()
            # Check each account through the configured login backend so stale
            # or modified accounts cannot be advertised as working shortcuts.
            authenticated = authenticate(request=request, email=expected_email, password=PASSWORD) if user else None
            available = bool(user and authenticated and user.pk == authenticated.pk and (role != 'Admin' or user.is_superuser))
            account = {
                'role': role,
                'username': username,
                'display_name': user.get_full_name().strip() or username if user else username,
                'available': available,
                'location': (user.operator_profile.service_area if role == 'Operator' and hasattr(user, 'operator_profile') else 'Pune region (demo)'),
            }
            if available:
                account.update(email=user.email, password=PASSWORD)
            accounts.append(account)
        response = Response({'accounts': accounts})
    response['Cache-Control'] = 'no-store, private'
    return response
