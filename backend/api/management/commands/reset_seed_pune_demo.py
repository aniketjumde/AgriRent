"""Destructive operation, restricted to the explicitly selected dedicated demo SQLite DB."""
import os
import sqlite3
from pathlib import Path
from datetime import datetime, timezone as dt_timezone
from contextlib import closing
from django.apps import apps
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction
from api.models import User
from api.demo_seed import create_demo_data, create_demo_person, refresh_demo_operator_fixtures, PASSWORD
from django.contrib.auth import authenticate
from django.db.models import Q


class Command(BaseCommand):
    help = 'Back up and reset only the dedicated local demo.sqlite3, preserving admin users.'

    def add_arguments(self, parser):
        parser.add_argument('--confirm-reset-demo', action='store_true')
        parser.add_argument('--ensure-quick-accounts', action='store_true', help='Verify quick accounts, create missing accounts, and refresh fictional dispatch fixtures in the isolated demo database.')

    def handle(self, *args, **options):
        demo_path = settings.BASE_DIR / 'demo.sqlite3'
        if demo_path.is_symlink():
            raise CommandError('Refusing reset: the demo database must not be a symlink.')
        expected = demo_path.resolve()
        dbname = connection.settings_dict['NAME']
        if (os.environ.get('AGRIRENT_USE_DEMO_DB') != '1' or not settings.DEBUG or
                connection.vendor != 'sqlite' or not dbname or str(dbname) == ':memory:' or
                Path(dbname).resolve() != expected or os.environ.get('DATABASE_URL') or
                any(os.environ.get(k) for k in ('DB_NAME', 'DB_USER', 'DB_HOST', 'DB_PASSWORD', 'DB_PORT'))):
            raise CommandError('Refusing reset: only the explicitly selected isolated demo.sqlite3 is supported.')
        if options['ensure_quick_accounts']:
            if options['confirm_reset_demo']:
                raise CommandError('Choose either non-destructive ensure or reset, not both.')
            if not expected.is_file():
                raise CommandError('Demo database does not exist. Initialize it before adding demo accounts.')
            return self.ensure_quick_accounts()
        if not options['confirm_reset_demo']:
            raise CommandError('Destructive demo reset requires --confirm-reset-demo.')
        if not expected.is_file():
            raise CommandError('Demo database does not exist. Run migrations in demo mode first.')
        backup_dir = settings.BASE_DIR.parent / '.demo_backups'
        backup_dir.mkdir(mode=0o700, exist_ok=True)
        os.chmod(backup_dir, 0o700)
        name = datetime.now(dt_timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        backup_path = backup_dir / f'demo-{name}.sqlite3'
        # SQLite backup API provides a consistent snapshot even when WAL is enabled.
        with closing(sqlite3.connect(str(expected))) as source, closing(sqlite3.connect(str(backup_path))) as dest:
            source.backup(dest)
            if dest.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise CommandError('Backup integrity check failed; database was not reset.')
        os.chmod(backup_path, 0o600)
        with transaction.atomic():
            # Only app data is reset; admin/superuser accounts and Django schema stay intact.
            for model in reversed(list(apps.get_app_config('api').get_models())):
                if model is not User:
                    model.objects.all().delete()
            User.objects.exclude(is_superuser=True).exclude(role='Admin').delete()
            if not User.objects.filter(is_superuser=True, is_active=True).exists():
                if User.objects.filter(username='demo_admin').exists():
                    raise CommandError('demo_admin exists without superuser access; resolve manually.')
                User.objects.create_superuser(username='demo_admin', email='demo_admin@example.test',
                    password=PASSWORD, role='Admin', is_verified=True, is_email_verified=True)
            counts = create_demo_data()
        self.stdout.write(self.style.SUCCESS(f'Backup: {backup_path}; created {counts}.'))
        self.stdout.write('Demo password and usernames are documented in DEMO_PUNE_DATA.md. Never use these credentials outside local demo mode.')

    def ensure_quick_accounts(self):
        identities = [(role, i, f'demo_{role.lower()}_{i:02d}')
                      for role in ('Farmer', 'Owner', 'Operator') for i in range(1, 6)]
        missing, problems = [], []
        with transaction.atomic():
            # Seed the existing fictional catalog only into a completely empty
            # database. Never replenish or overwrite an established dataset.
            if not any(model.objects.exists() for model in apps.get_app_config('api').get_models()):
                create_demo_data()
            for role, number, username in identities:
                email = f'{username}@example.test'
                matches = list(User.objects.filter(Q(username__iexact=username) | Q(email__iexact=email)))
                if not matches:
                    missing.append((role, number))
                    continue
                user = matches[0]
                if (len(matches) != 1 or user.username != username or user.email != email or user.role != role
                        or not user.is_active or not user.is_verified or not user.is_email_verified
                        or (role == 'Operator' and not hasattr(user, 'operator_profile'))):
                    problems.append(username)
                    continue
                verified = authenticate(username=username, password=PASSWORD)
                if verified is None or verified.pk != user.pk:
                    problems.append(username)
            if problems:
                raise CommandError('Existing demo identities have conflicting details or cannot authenticate; no accounts were changed: ' + ', '.join(problems))
            for role, number in missing:
                create_demo_person(role, number)
            refreshed_operator_profiles = refresh_demo_operator_fixtures()
        self.stdout.write(self.style.SUCCESS(
            f'Quick demo accounts verified: 15; created {len(missing)} missing accounts; '
            f'refreshed {refreshed_operator_profiles} fictional operator dispatch profiles.'
        ))
