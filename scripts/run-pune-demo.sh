#!/bin/sh
# Explicitly opt into the isolated local demo; never consume remote DB settings.
set -eu
if [ -n "${DATABASE_URL:-}${DB_NAME:-}${DB_USER:-}${DB_HOST:-}${DB_PASSWORD:-}${DB_PORT:-}" ]; then
  echo 'Refusing demo startup: database connection variables are configured.' >&2
  exit 1
fi
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/backend"
if [ ! -f demo.sqlite3 ] || [ -L demo.sqlite3 ]; then
  echo 'An initialized, non-symlink backend/demo.sqlite3 is required; see DEMO_ACCOUNTS_GUIDE.md.' >&2
  exit 1
fi
# Never let local demo startup inherit payment-provider credentials.
unset RAZORPAY_KEY_ID RAZORPAY_KEY_SECRET RAZORPAY_WEBHOOK_SECRET
export AGRIRENT_USE_DEMO_DB=1 DEBUG=True
exec "${PYTHON:-$ROOT/.venv/bin/python}" manage.py runserver "${AGRIRENT_DEMO_BIND:-0.0.0.0:8000}"
