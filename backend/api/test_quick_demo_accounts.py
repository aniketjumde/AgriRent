from io import StringIO
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from api.demo_seed import PASSWORD
from api.management.commands.reset_seed_pune_demo import Command
from api.models import Equipment, OperatorProfile, User


@override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'])
class QuickDemoEnsureTests(TestCase):
    def test_create_missing_idempotently_and_login(self):
        sentinel = User.objects.create_user(username='existing', email='existing@example.test', password='secret')
        command = Command(stdout=StringIO())
        command.ensure_quick_accounts()
        ids = set(User.objects.exclude(pk=sentinel.pk).values_list('pk', flat=True))
        command.ensure_quick_accounts()
        self.assertEqual(ids, set(User.objects.exclude(pk=sentinel.pk).values_list('pk', flat=True)))
        self.assertEqual(len(ids), 15)
        self.assertEqual(OperatorProfile.objects.count(), 5)
        for role in ('Farmer', 'Owner', 'Operator'):
            for number in range(1, 6):
                name = f'demo_{role.lower()}_{number:02d}'
                result = APIClient().post('/api/auth/login/', {'identifier': name, 'password': PASSWORD}, format='json')
                self.assertEqual(result.status_code, 200, (name, result.data))
                self.assertEqual(result.data['user']['role'], role)
        sentinel.refresh_from_db()
        self.assertTrue(sentinel.check_password('secret'))

    def test_empty_database_gets_catalog_without_duplicates(self):
        command = Command(stdout=StringIO())
        command.ensure_quick_accounts()
        self.assertEqual(User.objects.count(), 65)
        self.assertEqual(OperatorProfile.objects.count(), 30)
        self.assertEqual(Equipment.objects.count(), 60)
        ids = set(Equipment.objects.values_list('id', flat=True))
        command.ensure_quick_accounts()
        self.assertEqual(User.objects.count(), 65)
        self.assertEqual(set(Equipment.objects.values_list('id', flat=True)), ids)

    def test_conflicts_are_not_overwritten_and_prevent_partial_creation(self):
        existing = User.objects.create_user(username='demo_farmer_01', email='demo_farmer_01@example.test', password='different', role='Farmer', is_verified=True, is_email_verified=True)
        with self.assertRaises(CommandError):
            Command(stdout=StringIO()).ensure_quick_accounts()
        self.assertEqual(User.objects.count(), 1)
        existing.refresh_from_db()
        self.assertTrue(existing.check_password('different'))

    def test_non_demo_database_refused_even_for_ensure(self):
        with self.assertRaises(CommandError):
            call_command('reset_seed_pune_demo', ensure_quick_accounts=True)
        self.assertFalse(User.objects.exists())
