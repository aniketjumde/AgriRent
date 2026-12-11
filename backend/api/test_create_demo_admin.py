import os
from io import StringIO
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client, TestCase
from rest_framework.test import APIClient

from api.management.commands.create_demo_admin import DEFAULT_PASSWORD_ENV_VAR
from api.models import User


class CreateDemoAdminCommandTests(TestCase):
    def call_demo_admin_command(self, *, password=None, **options):
        output = StringIO()
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop(DEFAULT_PASSWORD_ENV_VAR, None)
            if password is not None:
                os.environ[DEFAULT_PASSWORD_ENV_VAR] = password
            call_command('create_demo_admin', stdout=output, **options)
        return output.getvalue()

    @patch('api.management.commands.create_demo_admin.Command._require_isolated_demo_database')
    def test_create_is_idempotent_and_updates_requested_admin_flags(self, _database_guard):
        password = 'DemoOnly-Test-Pass-938!'
        self.call_demo_admin_command(password=password)

        admin = User.objects.get(username='admin')
        self.assertEqual(admin.email, 'admin@example.test')
        self.assertEqual(admin.role, 'Admin')
        self.assertTrue(admin.is_superuser)
        self.assertTrue(admin.is_staff)
        self.assertTrue(admin.is_active)
        self.assertTrue(admin.is_verified)
        self.assertTrue(admin.is_email_verified)
        self.assertTrue(admin.check_password(password))

        admin.is_superuser = False
        admin.is_staff = False
        admin.is_active = False
        admin.is_verified = False
        admin.is_email_verified = False
        admin.save(update_fields=(
            'is_superuser', 'is_staff', 'is_active', 'is_verified', 'is_email_verified',
        ))
        output = self.call_demo_admin_command()

        admin.refresh_from_db()
        self.assertTrue(admin.is_superuser)
        self.assertTrue(admin.is_staff)
        self.assertTrue(admin.is_active)
        self.assertTrue(admin.is_verified)
        self.assertTrue(admin.is_email_verified)
        self.assertTrue(admin.check_password(password))
        self.assertIn('password was preserved', output.lower())
        self.assertEqual(User.objects.filter(username__iexact='admin').count(), 1)

    @patch('api.management.commands.create_demo_admin.Command._require_isolated_demo_database')
    def test_new_account_uses_confirmed_hidden_interactive_password(self, _database_guard):
        password = 'Interactive-Demo-Only-938!'
        with patch('api.management.commands.create_demo_admin.sys.stdin') as stdin, \
                patch('api.management.commands.create_demo_admin.getpass', side_effect=[password, password]) as prompt:
            stdin.isatty.return_value = True
            output = self.call_demo_admin_command()

        admin = User.objects.get(username='admin')
        self.assertTrue(admin.check_password(password))
        self.assertEqual(prompt.call_count, 2)
        self.assertNotIn(password, output)

    @patch('api.management.commands.create_demo_admin.Command._require_isolated_demo_database')
    def test_env_password_replaces_existing_password_without_echoing_it(self, _database_guard):
        old_password = 'Existing-Demo-Only-938!'
        new_password = 'Rotated-Demo-Only-472!'
        User.objects.create_user(
            username='admin', email='admin@example.test', password=old_password, role='Admin',
        )

        output = self.call_demo_admin_command(password=new_password)
        admin = User.objects.get(username='admin')
        self.assertTrue(admin.check_password(new_password))
        self.assertFalse(admin.check_password(old_password))
        self.assertNotIn(new_password, output)

    @patch('api.management.commands.create_demo_admin.Command._require_isolated_demo_database')
    def test_conflicting_identity_is_not_promoted_or_overwritten(self, _database_guard):
        old_password = 'Unchanged-Demo-Only-938!'
        User.objects.create_user(
            username='admin', email='different@example.test', password=old_password, role='Farmer',
        )

        with self.assertRaisesRegex(CommandError, 'already associated with a different account'):
            self.call_demo_admin_command(password='Requested-Demo-Only-472!')

        existing = User.objects.get(username='admin')
        self.assertEqual(existing.role, 'Farmer')
        self.assertFalse(existing.is_superuser)
        self.assertTrue(existing.check_password(old_password))
        self.assertFalse(User.objects.filter(email='admin@example.test').exists())

    def test_refuses_test_or_non_demo_database(self):
        with patch.dict(os.environ, {'AGRIRENT_USE_DEMO_DB': '1'}, clear=False):
            with self.assertRaisesRegex(CommandError, 'explicitly select the local demo database'):
                call_command('create_demo_admin', stdout=StringIO())
        self.assertFalse(User.objects.filter(username='admin').exists())

    @patch('api.management.commands.create_demo_admin.Command._require_isolated_demo_database')
    def test_admin_can_login_and_access_admin_dashboard(self, _database_guard):
        password = 'Dashboard-Demo-Only-938!'
        self.call_demo_admin_command(password=password)
        client = APIClient()

        login = client.post(
            '/api/auth/login/', {'identifier': 'admin', 'password': password}, format='json',
        )
        self.assertEqual(login.status_code, 200, login.data)
        self.assertEqual(login.data['user']['role'], 'Admin')
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {login.data['token']['access']}")

        dashboard = client.get('/api/dashboard/admin/')
        self.assertEqual(dashboard.status_code, 200, dashboard.data)
        self.assertIn('total_farmers', dashboard.data)
        self.assertIn('pending_verifications', dashboard.data)

        django_admin_client = Client()
        self.assertTrue(django_admin_client.login(username='admin', password=password))
        admin_site = django_admin_client.get('/admin/')
        self.assertEqual(admin_site.status_code, 200)
        self.assertContains(admin_site, 'Site administration')
