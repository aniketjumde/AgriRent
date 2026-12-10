from pathlib import Path
from tempfile import TemporaryDirectory
from django.test import SimpleTestCase
from agrirent.payment_config import payment_settings


class LocalPaymentConfigurationTests(SimpleTestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / '.env'
        self.path.write_text('RAZORPAY_KEY_ID="rzp_test_fake"\nRAZORPAY_KEY_SECRET=local_fake_secret\nRAZORPAY_WEBHOOK_SECRET=local_webhook\nDATABASE_URL=postgres://example.invalid/not-used\n')

    def test_local_file_fallback_does_not_load_database_settings(self):
        values = payment_settings({}, self.path, allow_local_file=True)
        self.assertEqual(values['RAZORPAY_KEY_ID'], 'rzp_test_fake')
        self.assertEqual(values['RAZORPAY_KEY_SECRET'], 'local_fake_secret')
        self.assertNotIn('DATABASE_URL', values)

    def test_environment_wins_even_when_empty(self):
        values = payment_settings({'RAZORPAY_KEY_ID': 'rzp_test_process', 'RAZORPAY_KEY_SECRET': ''}, self.path, allow_local_file=True)
        self.assertEqual(values['RAZORPAY_KEY_ID'], 'rzp_test_process')
        self.assertEqual(values['RAZORPAY_KEY_SECRET'], '')
        self.assertEqual(values['RAZORPAY_WEBHOOK_SECRET'], 'local_webhook')

    def test_no_file_fallback_when_disabled_or_absent(self):
        self.assertEqual(payment_settings({}, self.path, allow_local_file=False)['RAZORPAY_KEY_ID'], '')
        self.assertEqual(payment_settings({}, self.path.parent / 'absent', allow_local_file=True)['RAZORPAY_KEY_SECRET'], '')
