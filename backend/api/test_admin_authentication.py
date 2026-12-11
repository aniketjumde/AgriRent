from django.test import Client, TestCase
from rest_framework.test import APIClient

from api.models import User


class ExistingAdminAuthenticationTests(TestCase):
    def setUp(self):
        self.password = 'Existing-Admin-Test-938!'
        self.admin = User.objects.create_user(
            username='admin',
            email='admin@example.test',
            password=self.password,
            role='Admin',
            is_staff=True,
            is_superuser=True,
            is_active=True,
            is_verified=True,
            is_email_verified=True,
        )

    def test_existing_admin_can_login_and_access_both_admin_dashboards(self):
        api_client = APIClient()
        login = api_client.post(
            '/api/auth/login/', {'identifier': self.admin.username, 'password': self.password}, format='json',
        )
        self.assertEqual(login.status_code, 200, login.data)
        self.assertEqual(login.data['user']['role'], 'Admin')
        api_client.credentials(HTTP_AUTHORIZATION=f"Bearer {login.data['token']['access']}")

        dashboard = api_client.get('/api/dashboard/admin/')
        self.assertEqual(dashboard.status_code, 200, dashboard.data)
        self.assertIn('total_farmers', dashboard.data)
        self.assertIn('pending_verifications', dashboard.data)

        django_admin_client = Client()
        self.assertTrue(django_admin_client.login(username=self.admin.username, password=self.password))
        admin_site = django_admin_client.get('/admin/')
        self.assertEqual(admin_site.status_code, 200)
        self.assertContains(admin_site, 'Site administration')
