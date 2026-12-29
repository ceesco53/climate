"""
All user-configurable credentials are stored in SQLite, never in env vars.
The only env vars the app reads are non-sensitive deployment parameters:
  APP_HOST, DB_PATH, POLL_INTERVAL_SECONDS.
"""
import os
import time

from .database import get_config as _db_get, set_config as _db_set, delete_config as _db_delete

_cache: dict[str, tuple[str, float]] = {}
_TTL = 60.0

# Non-sensitive deployment params that live in the pod spec, not the database.
_ENV_PARAMS: dict[str, tuple[str, str]] = {
    "app_host": ("APP_HOST", "https://climate.ingress.realmclick.com"),
    "poll_interval_seconds": ("POLL_INTERVAL_SECONDS", "300"),
}

# All credential keys stored in SQLite.
CREDENTIAL_KEYS = [
    "google_client_id",
    "google_client_secret",
    "sdm_project_id",
    "google_refresh_token",
    "upstairs_device_id",
    "downstairs_device_id",
    "govee_api_key",
    "govee_device_labels",    # JSON: {"device_id": "location label"}
    "govee_selected_devices", # JSON: ["device_id", ...]
    "discord_webhook_url",
    "kestrel_webhook_url",
]

# Written by the app itself; not settable through the API or listed in status().
INTERNAL_KEYS = [
    "google_token_expires_at",       # ISO time, or "never"
    "google_token_expiry_reported",  # "1" when Google gave the lifetime, unset when assumed
    "google_token_expiry_alerted",   # "1" once the warning for this token was delivered
    "mode_sync_disabled",            # "1" when automatic correction is switched off
    "mode_sync_last_fix",            # JSON: {"at", "message"} of the last automatic correction
    "mode_sync_announced",           # the mode mismatch already announced
]


async def get(key: str, default: str = "") -> str:
    now = time.monotonic()
    cached = _cache.get(key)
    if cached is not None and cached[1] > now:
        return cached[0]

    val = await _db_get(key)

    if not val:
        if key in _ENV_PARAMS:
            env_key, env_default = _ENV_PARAMS[key]
            val = os.getenv(env_key, env_default)
        else:
            val = default

    result = val or default
    _cache[key] = (result, now + _TTL)
    return result


async def set(key: str, value: str) -> None:
    if key not in CREDENTIAL_KEYS and key not in INTERNAL_KEYS:
        raise ValueError(f"Unknown config key: {key!r}")
    await _db_set(key, value)
    _cache.pop(key, None)


async def delete(key: str) -> None:
    if key not in CREDENTIAL_KEYS and key not in INTERNAL_KEYS:
        raise ValueError(f"Unknown config key: {key!r}")
    await _db_delete(key)
    _cache.pop(key, None)


async def is_set(key: str) -> bool:
    return bool(await get(key))


async def status() -> dict[str, bool]:
    return {key: await is_set(key) for key in CREDENTIAL_KEYS}
