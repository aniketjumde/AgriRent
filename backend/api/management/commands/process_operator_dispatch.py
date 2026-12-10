from django.core.management.base import BaseCommand, CommandError
from api.operator_retry import process_operator_dispatch


class Command(BaseCommand):
    help = 'Expire operator offers and retry bookings awaiting a qualified operator. Run periodically.'

    def add_arguments(self, parser):
        parser.add_argument('--limit', type=int, default=100)

    def handle(self, *args, **options):
        if options['limit'] < 1 or options['limit'] > 10000:
            raise CommandError('--limit must be between 1 and 10000')
        expired, attempted, dispatched = process_operator_dispatch(limit=options['limit'])
        self.stdout.write(f'Expired {expired}; retried {attempted}; dispatched {dispatched}.')
