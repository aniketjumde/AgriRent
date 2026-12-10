from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from api.demo_seed import PASSWORD, create_demo_data
from api.models import User


@override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'])
class QuickDemoAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        create_demo_data()
        User.objects.create_superuser(username='demo_admin', email='demo_admin@example.test',
            password=PASSWORD, role='Admin', is_verified=True, is_email_verified=True)

    def setUp(self):
        self.client = APIClient()
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.base = Path(self.directory.name)
        (self.base / 'demo.sqlite3').touch()
        self.connection = Mock(vendor='sqlite', settings_dict={'NAME': self.base / 'demo.sqlite3'})

    def request_enabled(self):
        with override_settings(DEBUG=True, AGRIRENT_DEMO_MODE=True, BASE_DIR=self.base):
            with patch('api.demo_access.connection', self.connection):
                return self.client.get('/api/auth/demo-access/')

    def test_accounts_are_actual_usable_login_credentials(self):
        response = self.request_enabled()
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        accounts = response.data['accounts']
        self.assertEqual(len(accounts), 66)
        self.assertEqual({role: sum(account['role'] == role for account in accounts) for role in ('Farmer', 'Owner', 'Operator', 'Admin')},
                         {'Farmer': 20, 'Owner': 15, 'Operator': 30, 'Admin': 1})
        for account in accounts:
            with self.subTest(username=account['username']):
                self.assertTrue(account['available'])
                self.assertIn('Pune', account['location'])
                login = self.client.post('/api/auth/login/', {'identifier': account['email'], 'password': account['password']}, format='json')
                self.assertEqual(login.status_code, 200, login.data)
                self.assertEqual(login.data['user']['role'], account['role'])
                self.assertEqual(login.data['user']['username'], account['username'])

    def test_missing_changed_inactive_or_misconfigured_accounts_are_not_advertised(self):
        farmer = User.objects.get(username='demo_farmer_01')
        farmer.set_password('Different-password!'); farmer.save()
        User.objects.filter(username='demo_owner_01').update(is_active=False)
        User.objects.filter(username='demo_operator_01').delete()
        User.objects.filter(username='demo_admin').update(is_superuser=False)
        response = self.request_enabled()
        accounts = {account['username']: account for account in response.data['accounts']}
        for username in ('demo_farmer_01', 'demo_owner_01', 'demo_operator_01', 'demo_admin'):
            with self.subTest(username=username):
                account = accounts[username]
                self.assertFalse(account['available'])
                self.assertNotIn('password', account)
                self.assertNotIn('email', account)
        self.assertTrue(accounts['demo_farmer_02']['available'])

    def test_endpoint_refuses_production_and_non_demo_databases(self):
        for debug, mode, db_name, vendor in [
            (False, True, self.base / 'demo.sqlite3', 'sqlite'),
            (True, False, self.base / 'demo.sqlite3', 'sqlite'),
            (True, True, self.base / 'db.sqlite3', 'sqlite'),
            (True, True, self.base / 'demo.sqlite3', 'postgresql'),
        ]:
            with self.subTest(debug=debug, mode=mode, db_name=db_name, vendor=vendor):
                self.connection.vendor = vendor
                self.connection.settings_dict['NAME'] = db_name
                with override_settings(DEBUG=debug, AGRIRENT_DEMO_MODE=mode, BASE_DIR=self.base):
                    with patch('api.demo_access.connection', self.connection):
                        response = self.client.get('/api/auth/demo-access/')
                self.assertEqual(response.status_code, 404)
                self.assertNotIn('PuneDemo', str(response.data))
                self.assertIn('no-store', response['Cache-Control'])

    def test_symlinked_demo_database_is_refused(self):
        target = self.base / 'demo.sqlite3'
        target.unlink()
        other = self.base / 'other.sqlite3'
        other.touch()
        target.symlink_to(other)
        self.assertEqual(self.request_enabled().status_code, 404)
