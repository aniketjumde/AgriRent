"""Dedicated worker for persisted dispatch retries and prepaid expiry."""
import logging
import time
from datetime import timedelta
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections
from django.utils import timezone
from api.demo_seed import refresh_demo_operator_location_timestamps
from api.operator_retry import process_operator_dispatch
from api.prepaid_expiry import expire_prepaid_bookings

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = 'Run dispatch and prepaid expiry sweeps periodically in a dedicated supervised process.'

    def add_arguments(self, parser):
        parser.add_argument('--interval', type=int, default=15)
        parser.add_argument('--once', action='store_true')

    def handle(self, *args, **options):
        interval = options['interval']
        if not 5 <= interval <= 3600:
            raise CommandError('--interval must be between 5 and 3600 seconds')
        last_demo_location_refresh = None
        while True:
            # The guarded local demo uses clearly fictional, fixed town-centre
            # coordinates. Keep only unchanged offline/unavailable fixture points fresh
            # so long-running demos can match; never refresh ordinary operators or a
            # demo profile that is online, available, or has changed coordinates.
            if settings.AGRIRENT_DEMO_MODE:
                now = timezone.now()
                if (last_demo_location_refresh is None
                        or now - last_demo_location_refresh >= timedelta(minutes=10)):
                    try:
                        close_old_connections()
                        refreshed = refresh_demo_operator_location_timestamps()
                        self.stdout.write(f'demo operator location fixtures: refreshed {refreshed}')
                        last_demo_location_refresh = timezone.now()
                    except Exception:
                        logger.exception('Demo operator fixture refresh failed; next sweep will retry')
                    finally:
                        close_old_connections()

            # Separate failures so an unavailable payment provider cannot prevent dispatch.
            for name, sweep in (('prepaid expiry', expire_prepaid_bookings), ('operator dispatch', process_operator_dispatch)):
                try:
                    close_old_connections()
                    result = sweep()
                    self.stdout.write(f'{name}: {result}')
                except Exception:
                    logger.exception('Workflow worker %s failed; next sweep will retry', name)
                finally:
                    close_old_connections()
            if options['once']:
                return
            time.sleep(interval)
