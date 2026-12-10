from unittest.mock import patch
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase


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
