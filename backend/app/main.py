import asyncio
import logging
import os
import secrets
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import RedirectResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config as cfg
from . import modesync
from .database import (
    init_db, insert_reading, get_history, get_latest_readings,
    insert_govee_reading, get_govee_history, get_latest_govee_readings,
)
from .nest import (
    fetch_all_readings, get_auth_url, exchange_code, is_authenticated, credentials_configured,
    set_house_mode, set_setpoint, ControlError, check_token_expiry, token_expires_at,
)
from .notifications import kestrel_url_refusal, notify
from .govee import fetch_all_readings as govee_fetch, is_configured as govee_configured, list_devices_raw

logging.basicConfig(level=logging.INFO)
# httpx logs full request URLs at INFO, and a webhook URL is itself a credential.
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SECONDS", "300"))

# Google takes a moment to report a change, so re-read shortly after a command.
REFRESH_DELAY = 4

_poll_task: asyncio.Task | None = None
_refresh_task: asyncio.Task | None = None
_control_lock = asyncio.Lock()

# Readings can lag a command, so don't judge the modes until it has settled.
SETTLE_SECONDS = 60
_last_command: float | None = None


async def _sync_modes(readings: list[dict]) -> None:
    global _last_command
    async with _control_lock:
        if _last_command is not None and time.monotonic() - _last_command < SETTLE_SECONDS:
            return
        if await modesync.enforce(readings):
            _last_command = time.monotonic()
            _schedule_refresh()


async def _refresh_after_command() -> None:
    await asyncio.sleep(REFRESH_DELAY)
    try:
        for reading in await fetch_all_readings():
            await insert_reading(reading)
    except Exception:
        logger.exception("Refresh after command failed")


def _schedule_refresh() -> None:
    """Restarting the timer means a burst of changes costs one read, not many."""
    global _refresh_task
    if _refresh_task:
        _refresh_task.cancel()
    _refresh_task = asyncio.create_task(_refresh_after_command())


async def _poll_loop() -> None:
    while True:
        try:
            if await credentials_configured() and await is_authenticated():
                readings = await fetch_all_readings()
                for reading in readings:
                    await insert_reading(reading)
                try:
                    await _sync_modes(readings)
                except Exception:
                    logger.exception("Mode check failed")
                await check_token_expiry()
            else:
                logger.info("Nest config incomplete — skipping Nest poll.")

            if await govee_configured():
                govee_readings = await govee_fetch()
                for reading in govee_readings:
                    await insert_govee_reading(reading)
            else:
                logger.info("Govee not configured — skipping Govee poll.")
        except Exception:
            logger.exception("Poll failed")
        await asyncio.sleep(POLL_INTERVAL)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    global _poll_task
    _poll_task = asyncio.create_task(_poll_loop())
    yield
    if _poll_task:
        _poll_task.cancel()
    if _refresh_task:
        _refresh_task.cancel()


app = FastAPI(title="Climate Dashboard", lifespan=lifespan)


# ── Settings password ─────────────────────────────────────────────────────────
# Settings and the Nest sign-in need a password (user "admin"). Readings and thermostat controls stay open
# to everyone at home. The browser asks for it, and remembers it until it is closed.

_basic = HTTPBasic(auto_error=False)


def settings_login(given: HTTPBasicCredentials | None = Depends(_basic)) -> None:
    password = os.getenv("SETTINGS_PASSWORD", "")
    if not password:
        raise HTTPException(status_code=503, detail="Settings are locked: no settings password has been set up.")
    user_ok = secrets.compare_digest((given.username if given else "").encode(), b"admin")
    password_ok = secrets.compare_digest((given.password if given else "").encode(), password.encode())
    if not (user_ok and password_ok):
        raise HTTPException(
            status_code=401, detail="This needs the settings password.",
            headers={"WWW-Authenticate": 'Basic realm="Climate settings", charset="UTF-8"'},
        )


SettingsLogin = [Depends(settings_login)]


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    return {"status": "ok", "timestamp": datetime.now(timezone.utc).isoformat()}


# ── Config ────────────────────────────────────────────────────────────────────

class ConfigPayload(BaseModel):
    # All fields optional so the client can send only what changed.
    google_client_id: str | None = None
    google_client_secret: str | None = None
    sdm_project_id: str | None = None
    upstairs_device_id: str | None = None
    downstairs_device_id: str | None = None
    govee_api_key: str | None = None
    govee_device_labels: str | None = None    # JSON: {"device_id": "label"}
    govee_selected_devices: str | None = None # JSON: ["device_id", ...]
    discord_webhook_url: str | None = None
    kestrel_webhook_url: str | None = None


@app.get("/api/config/status")
async def config_status():
    """Returns which credential keys are present — never their values."""
    return await cfg.status()


@app.post("/api/config", dependencies=SettingsLogin)
async def save_config(payload: ConfigPayload):
    """Persist credential values to the SQLite config store."""
    updates = payload.model_dump(exclude_none=True)
    if payload.kestrel_webhook_url and (why := kestrel_url_refusal(payload.kestrel_webhook_url)):
        raise HTTPException(status_code=422, detail=why)
    for key, value in updates.items():
        if value:
            await cfg.set(key, value)
    return {"ok": True, "saved": list(updates.keys())}


@app.post("/api/notifications/test", dependencies=SettingsLogin)
async def test_notification():
    if not await notify("Climate: test notification", "Google Nest sign-in warnings will arrive here."):
        raise HTTPException(status_code=502, detail="The test was not accepted. Check the webhook URL.")
    return {"ok": True}


# ── OAuth ─────────────────────────────────────────────────────────────────────

@app.get("/api/auth/start", dependencies=SettingsLogin)
async def auth_start():
    if not await credentials_configured():
        raise HTTPException(status_code=400, detail="Credentials not configured. Save them via the dashboard first.")
    return RedirectResponse(url=await get_auth_url())


@app.get("/api/auth/callback", dependencies=SettingsLogin)
async def auth_callback(code: str = Query(...)):
    try:
        await exchange_code(code)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Auth failed: {exc}")
    return RedirectResponse(url="/")


@app.get("/api/auth/status")
async def auth_status():
    return {
        "credentials_configured": await credentials_configured(),
        "authenticated": await is_authenticated(),
        "token_expires_at": await token_expires_at(),
    }


# ── Devices & History ─────────────────────────────────────────────────────────

@app.get("/api/devices")
async def get_devices():
    try:
        rows = await get_latest_readings()
        return {"devices": rows, "timestamp": datetime.now(timezone.utc).isoformat()}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class SetpointPayload(BaseModel):
    # Nest's 50-90°F range, in Celsius.
    heat_c: float | None = Field(default=None, ge=10, le=32.3)
    cool_c: float | None = Field(default=None, ge=10, le=32.3)


class HouseModePayload(BaseModel):
    mode: Literal["HEAT", "COOL", "OFF"]


async def _control(action) -> dict:
    global _last_command
    async with _control_lock:
        try:
            await action()
        except ControlError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail)
        except Exception:
            logger.exception("Thermostat command failed")
            raise HTTPException(status_code=502, detail="Could not reach the thermostats. Check the connection in Settings.")
        finally:
            _last_command = time.monotonic()
            _schedule_refresh()
    return {"ok": True}


@app.post("/api/devices/{device_id}/setpoint")
async def post_setpoint(device_id: str, payload: SetpointPayload):
    if device_id not in {r["device_id"] for r in await get_latest_readings()}:
        raise HTTPException(status_code=404, detail="Unknown thermostat.")
    return await _control(lambda: set_setpoint(device_id, payload.heat_c, payload.cool_c))


@app.post("/api/house/mode")
async def post_house_mode(payload: HouseModePayload):
    """Mode is set for the whole house so the two floors never oppose each other."""
    setpoints = await modesync.recorded_setpoints(await get_latest_readings(), payload.mode)
    return await _control(lambda: set_house_mode(payload.mode, setpoints=setpoints))


class AutoCorrectPayload(BaseModel):
    enabled: bool


@app.post("/api/house/auto-correct")
async def post_auto_correct(payload: AutoCorrectPayload):
    # Under the lock, so a correction can't start after "off" has been confirmed.
    async with _control_lock:
        await modesync.set_auto_correct(payload.enabled)
    return {"ok": True, "auto_correct": payload.enabled}


@app.get("/api/house/status")
async def house_status():
    """Whether the floors' modes conflict, and what would resolve it."""
    return await modesync.status(await get_latest_readings())


@app.get("/api/history")
async def get_device_history(
    device_id: str = Query(...),
    hours: int = Query(default=24, ge=1, le=720),
):
    rows = await get_history(device_id, hours)
    return {"device_id": device_id, "hours": hours, "readings": rows}


# ── Govee ─────────────────────────────────────────────────────────────────────

@app.get("/api/govee/devices")
async def get_govee_devices():
    import json as _json
    rows = await get_latest_govee_readings()
    selected_raw = await cfg.get("govee_selected_devices", "")
    if selected_raw:
        try:
            selected = set(_json.loads(selected_raw))
            rows = [r for r in rows if r["device_id"] in selected]
        except Exception:
            pass
    return {"devices": rows, "timestamp": datetime.now(timezone.utc).isoformat()}


@app.get("/api/govee/history")
async def get_govee_device_history(
    device_id: str = Query(...),
    hours: int = Query(default=24, ge=1, le=720),
):
    rows = await get_govee_history(device_id, hours)
    return {"device_id": device_id, "hours": hours, "readings": rows}


@app.get("/api/govee/discover")
async def govee_discover():
    """Call Govee API live — used during setup to verify key and list devices."""
    if not await govee_configured():
        return {"devices": []}
    try:
        raw = await list_devices_raw()
        return {
            "devices": [
                {"device_id": d.get("device"), "device_name": d.get("deviceName"), "sku": d.get("sku")}
                for d in raw
            ]
        }
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))


app.mount("/", StaticFiles(directory="static", html=True), name="static")
