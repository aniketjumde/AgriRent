from django.core.management.base import BaseCommand
from api.prepaid_expiry import expire_prepaid_bookings


class Command(BaseCommand):
    help = 'Expire unpaid payment holds and timed-out owner reviews; initiate refunds for captured payments.'

    def handle(self, *args, **options):
        expired, attempted = expire_prepaid_bookings()
        self.stdout.write(f'Expired {expired} booking(s); attempted {attempted} refund(s).')
