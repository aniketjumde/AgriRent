from datetime import timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from api.demo_seed import create_demo_data
from api.models import OperatorProfile
from ai.job_matcher import location_is_fresh


class WorkflowWorkerTests(SimpleTestCase):
    @patch('api.management.commands.run_workflow_worker.process_operator_dispatch', return_value=(1, 2, 3))
    @patch('api.management.commands.run_workflow_worker.expire_prepaid_bookings', side_effect=RuntimeError('gateway down'))
    def test_failure_does_not_block_other_sweep(self, expiry, dispatch):
        with self.assertLogs('api.management.commands.run_workflow_worker', level='ERROR'):
            call_command('run_workflow_worker', once=True)
        expiry.assert_called_once()
        dispatch.assert_called_once()

    def test_invalid_interval(self):
        with self.assertRaises(CommandError):
            call_command('run_workflow_worker', interval=0, once=True)


class WorkflowWorkerDemoFixtureTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        create_demo_data()

    @override_settings(AGRIRENT_DEMO_MODE=True)
    def test_demo_worker_renews_only_unchanged_fictional_location_timestamps(self):
        fixture_profile = OperatorProfile.objects.get(user__username='demo_operator_01')
        fixture_location = (fixture_profile.current_latitude, fixture_profile.current_longitude)
        fixture_profile.location_updated_at = timezone.now() - timedelta(minutes=20)
        fixture_profile.save(update_fields=['location_updated_at'])

        user_reported_profile = OperatorProfile.objects.get(user__username='demo_operator_02')
        user_reported_profile.current_latitude = Decimal('18.500001')
        user_reported_profile.location_updated_at = timezone.now() - timedelta(minutes=20)
        stale_user_reported_timestamp = user_reported_profile.location_updated_at
        user_reported_profile.save(update_fields=['current_latitude', 'location_updated_at'])

        online_profile = OperatorProfile.objects.get(user__username='demo_operator_03')
        online_profile.is_online = True
        online_profile.is_available = True
        online_profile.location_updated_at = timezone.now() - timedelta(minutes=20)
        stale_online_timestamp = online_profile.location_updated_at
        online_profile.save(update_fields=['is_online', 'is_available', 'location_updated_at'])

        unmarked_profile = OperatorProfile.objects.get(user__username='demo_operator_04')
        unmarked_profile.verification_notes = 'Unmarked account'
        unmarked_profile.location_updated_at = timezone.now() - timedelta(minutes=20)
        stale_unmarked_timestamp = unmarked_profile.location_updated_at
        unmarked_profile.save(update_fields=['verification_notes', 'location_updated_at'])

        call_command('run_workflow_worker', once=True)

        fixture_profile.refresh_from_db()
        user_reported_profile.refresh_from_db()
        online_profile.refresh_from_db()
        unmarked_profile.refresh_from_db()
        self.assertTrue(location_is_fresh(fixture_profile))
        self.assertEqual((fixture_profile.current_latitude, fixture_profile.current_longitude), fixture_location)
        self.assertFalse(fixture_profile.is_online)
        self.assertFalse(fixture_profile.is_available)
        self.assertEqual(user_reported_profile.location_updated_at, stale_user_reported_timestamp)
        self.assertFalse(location_is_fresh(user_reported_profile))
        self.assertTrue(online_profile.is_online)
        self.assertTrue(online_profile.is_available)
        self.assertEqual(online_profile.location_updated_at, stale_online_timestamp)
        self.assertFalse(location_is_fresh(online_profile))
        self.assertEqual(unmarked_profile.location_updated_at, stale_unmarked_timestamp)
        self.assertFalse(location_is_fresh(unmarked_profile))

    @override_settings(AGRIRENT_DEMO_MODE=True)
    def test_demo_fixture_timestamp_refresh_runs_at_ten_minute_cadence(self):
        start = timezone.now()
        clock = [start]
        refresh_times = []

        def stop_after_second_refresh_window(interval):
            self.assertEqual(interval, 15)
            clock[0] += timedelta(seconds=interval)
            if clock[0] >= start + timedelta(minutes=10, seconds=15):
                raise RuntimeError('stop simulated worker')

        def refresh_fixtures():
            refresh_times.append(clock[0])
            return 30

        with (
            patch('api.management.commands.run_workflow_worker.timezone.now', side_effect=lambda: clock[0]),
            patch('api.management.commands.run_workflow_worker.refresh_demo_operator_location_timestamps', side_effect=refresh_fixtures),
            patch('api.management.commands.run_workflow_worker.expire_prepaid_bookings') as expiry,
            patch('api.management.commands.run_workflow_worker.process_operator_dispatch') as dispatch,
            patch('api.management.commands.run_workflow_worker.time.sleep', side_effect=stop_after_second_refresh_window),
        ):
            with self.assertRaisesRegex(RuntimeError, 'stop simulated worker'):
                call_command('run_workflow_worker', interval=15, stdout=StringIO())

        self.assertEqual(refresh_times, [start, start + timedelta(minutes=10)])
        expected_sweeps = 10 * 60 // 15 + 1
        self.assertEqual(expiry.call_count, expected_sweeps)
        self.assertEqual(dispatch.call_count, expected_sweeps)

    @override_settings(AGRIRENT_DEMO_MODE=False)
    def test_non_demo_worker_does_not_renew_operator_location_timestamps(self):
        profile = OperatorProfile.objects.get(user__username='demo_operator_01')
        stale_timestamp = timezone.now() - timedelta(minutes=20)
        profile.location_updated_at = stale_timestamp
        profile.save(update_fields=['location_updated_at'])

        call_command('run_workflow_worker', once=True)

        profile.refresh_from_db()
        self.assertEqual(profile.location_updated_at, stale_timestamp)
        self.assertFalse(location_is_fresh(profile))
