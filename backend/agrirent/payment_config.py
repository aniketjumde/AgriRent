"""Load only local payment settings, without overriding the process environment."""
from dotenv import dotenv_values

PAYMENT_KEYS = ('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET')


def payment_settings(environ, local_env_path, *, allow_local_file=False):
    # Do not load other .env settings here: in particular, never change which
    # database Django connects to. Test/demo/production can disable this fallback.
    local = dotenv_values(local_env_path, interpolate=False) if allow_local_file and local_env_path.is_file() else {}
    return {key: str(environ[key] if key in environ else (local.get(key) or '')).strip() for key in PAYMENT_KEYS}
