"""Create or update the Admin account, restricted to the local Pune demo DB."""
import hmac
import os
import re
import sys
from getpass import getpass
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction
from django.db.models import Q

from api.models import User


ADMIN_USERNAME = 'admin'
ADMIN_EMAIL = 'admin@example.test'
DEFAULT_PASSWORD_ENV_VAR = 'AGRIRENT_DEMO_ADMIN_PASSWORD'
DATABASE_ENV_VARS = ('DATABASE_URL', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT')
ADMIN_FLAGS = {
    'role': 'Admin',
    'is_superuser': True,
    'is_staff': True,
    'is_active': True,
    'is_verified': True,
    'is_email_verified': True,
}


class Command(BaseCommand):
    help = 'Create or update the local Pune demo Admin account; never targets configured databases.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--password-env-var',
            default=DEFAULT_PASSWORD_ENV_VAR,
            help=f'Read the password from this environment variable (default: {DEFAULT_PASSWORD_ENV_VAR}).',
        )
        parser.add_argument(
            '--update-password',
            action='store_true',
            help='Prompt for a replacement password when the Admin account already exists.',
        )

    def handle(self, *args, **options):
        self._require_isolated_demo_database()

        password_env_var = str(options['password_env_var']).strip()
        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', password_env_var):
            raise CommandError('--password-env-var must be a valid environment variable name.')

        matches = self._matching_accounts()
        self._validate_matches(matches)
        existing = matches[0] if matches else None

        supplied_password = os.environ.get(password_env_var)
        if supplied_password is not None:
            if not supplied_password:
                raise CommandError(f'{password_env_var} is set but empty.')
            password = supplied_password
        elif existing is None or options['update_password']:
            password = self._prompt_for_password(password_env_var)
        else:
            # Routine setup should not reset a previously chosen password.
            password = None

        with transaction.atomic():
            matches = self._matching_accounts(lock=True)
            self._validate_matches(matches)
            if not matches:
                if password is None:
                    raise CommandError('The Admin account changed during setup; rerun this command.')
                user = User.objects.create_superuser(
                    username=ADMIN_USERNAME,
                    email=ADMIN_EMAIL,
                    password=password,
                    **ADMIN_FLAGS,
                )
                created = True
            else:
                user = matches[0]
                changed_fields = []
                for field, value in ADMIN_FLAGS.items():
                    if getattr(user, field) != value:
                        setattr(user, field, value)
                        changed_fields.append(field)
                if password is not None and not user.check_password(password):
                    user.set_password(password)
                    changed_fields.append('password')
                if changed_fields:
                    user.save(update_fields=changed_fields)
                created = False

        action = 'Created' if created else 'Verified/updated'
        self.stdout.write(self.style.SUCCESS(
            f'{action} local demo Admin: username={ADMIN_USERNAME}, email={ADMIN_EMAIL}, '
            'role=Admin, active=True, staff=True, superuser=True.'
        ))
        if not created and password is None:
            self.stdout.write('Existing Admin password was preserved.')

    def _require_isolated_demo_database(self):
        demo_path = Path(settings.BASE_DIR) / 'demo.sqlite3'
        if demo_path.is_symlink():
            raise CommandError('Refusing Admin setup: backend/demo.sqlite3 must not be a symlink.')
        if getattr(settings, 'AGRIRENT_TEST_MODE', False):
            raise CommandError('Refusing Admin setup: Django test mode is active, not local demo mode.')
        if os.environ.get('AGRIRENT_USE_DEMO_DB') != '1':
            raise CommandError('Refusing Admin setup: explicitly select the local demo database first.')
        if not getattr(settings, 'AGRIRENT_DEMO_MODE', False):
            raise CommandError('Refusing Admin setup: Django did not select its isolated demo database.')
        if not settings.DEBUG:
            raise CommandError('Refusing Admin setup: DEBUG must be enabled for the isolated local demo.')
        if any(os.environ.get(name, '').strip() for name in DATABASE_ENV_VARS):
            raise CommandError('Refusing Admin setup: configured database connection variables are present.')
        if connection.vendor != 'sqlite':
            raise CommandError('Refusing Admin setup: the local demo database must use SQLite.')

        configured_name = connection.settings_dict.get('NAME')
        if not configured_name or str(configured_name) == ':memory:':
            raise CommandError('Refusing Admin setup: an on-disk local demo database is required.')
        try:
            selected_path = Path(configured_name).resolve(strict=True)
            expected_path = demo_path.resolve(strict=True)
        except (OSError, RuntimeError) as exc:
            raise CommandError('Refusing Admin setup: backend/demo.sqlite3 must already exist.') from exc
        if not demo_path.is_file() or selected_path != expected_path:
            raise CommandError('Refusing Admin setup: the selected database is not backend/demo.sqlite3.')

    @staticmethod
    def _matching_accounts(*, lock=False):
        accounts = User.objects.filter(
            Q(username__iexact=ADMIN_USERNAME) | Q(email__iexact=ADMIN_EMAIL)
        ).order_by('pk')
        if lock:
            accounts = accounts.select_for_update()
        return list(accounts)

    @staticmethod
    def _validate_matches(matches):
        if len(matches) > 1:
            raise CommandError(
                'Multiple accounts match the requested Admin username/email; resolve them manually.'
            )
        if matches:
            user = matches[0]
            if (user.username != ADMIN_USERNAME or user.email != ADMIN_EMAIL or user.role != 'Admin'):
                raise CommandError(
                    'The requested Admin username/email is already associated with a different account; '
                    'refusing to change or promote it.'
                )

    @staticmethod
    def _prompt_for_password(password_env_var):
        if not sys.stdin.isatty():
            raise CommandError(
                f'No Admin password is configured. Set {password_env_var} locally or run this command interactively.'
            )
        password = getpass('Demo Admin password: ')
        confirmation = getpass('Confirm demo Admin password: ')
        if not password:
            raise CommandError('The demo Admin password cannot be empty.')
        if not hmac.compare_digest(password, confirmation):
            raise CommandError('The demo Admin password entries did not match.')
        return password
