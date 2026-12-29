import asyncio
import logging
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx

from . import config
from .notifications import notify

logger = logging.getLogger(__name__)

_SDM_BASE = "https://smartdevicemanagement.googleapis.com/v1/enterprises"
HOUSE_LOCATIONS = ("upstairs", "downstairs")

# Google expires refresh tokens after 7 days while the OAuth consent screen is in
# "Testing". Used only when Google does not state the lifetime itself.
ASSUMED_TOKEN_LIFE = timedelta(days=7)
EXPIRY_WARNING = timedelta(hours=24)


class ControlError(Exception):
    """A thermostat command that could not be carried out."""

    def __init__(self, detail: str, status_code: int = 502, changed: bool = False):
        super().__init__(detail)
        self.changed = changed  # a thermostat accepted a command before the failure
        self.detail = detail
        self.status_code = status_code

# APP_HOST is a non-sensitive deployment param, read from env only.
_APP_HOST = os.getenv("APP_HOST", "https://climate.ingress.realmclick.com")


async def get_auth_url() -> str:
    client_id = await config.get("google_client_id")
    project_id = await config.get("sdm_project_id")
    params = {
        "redirect_uri": f"{_APP_HOST}/api/auth/callback",
        "access_type": "offline",
        "response_type": "code",
        "scope": "https://www.googleapis.com/auth/sdm.service",
        "client_id": client_id,
        "prompt": "consent",
    }
    base = f"https://nestservices.google.com/partnerconnections/{project_id}/auth"
    return f"{base}?{urlencode(params)}"


async def exchange_code(code: str) -> None:
    client_id = await config.get("google_client_id")
    client_secret = await config.get("google_client_secret")
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "code": code,
                "grant_type": "authorization_code",
                "redirect_uri": f"{_APP_HOST}/api/auth/callback",
            },
        )
        resp.raise_for_status()
        tokens = resp.json()
        refresh_token = tokens.get("refresh_token", "")
        if refresh_token:
            await config.set("google_refresh_token", refresh_token)
            await config.delete("google_token_expiry_alerted")
            await _record_token_expiry(tokens, is_new=True)


async def _record_token_expiry(tokens: dict, is_new: bool = False) -> None:
    now = datetime.now(timezone.utc)
    seconds = tokens.get("refresh_token_expires_in")
    if seconds:
        await config.set("google_token_expires_at", (now + timedelta(seconds=int(seconds))).isoformat())
        await config.set("google_token_expiry_reported", "1")
    elif is_new or not await config.is_set("google_token_expires_at"):
        # A token saved before this was tracked counts from now, the first time it is seen.
        await config.set("google_token_expires_at", (now + ASSUMED_TOKEN_LIFE).isoformat())
        await config.delete("google_token_expiry_reported")


async def token_expires_at() -> str | None:
    value = await config.get("google_token_expires_at")
    return value if value and value != "never" else None


async def check_token_expiry() -> None:
    """Warn once, a day ahead. Call only after the token has just been used successfully."""
    value = await token_expires_at()
    if not value:
        return
    remaining = datetime.fromisoformat(value) - datetime.now(timezone.utc)
    if remaining <= -EXPIRY_WARNING and not await config.is_set("google_token_expiry_reported"):
        # Still working well past 7 days, so this project's tokens are not limited to 7.
        await config.set("google_token_expires_at", "never")
        return
    if remaining > EXPIRY_WARNING or await config.is_set("google_token_expiry_alerted"):
        return
    hours = max(0, round(remaining.total_seconds() / 3600))
    when = f"in about {hours} hour{'' if hours == 1 else 's'}" if hours else "within the hour"
    sent = await notify(
        "Climate: Google Nest sign-in is about to expire",
        f"It is expected to expire {when}. Open {_APP_HOST}, then Settings, then Re-authorize Google Nest "
        "to keep thermostat control and data collection running.",
    )
    if sent:
        await config.set("google_token_expiry_alerted", "1")


async def _get_access_token() -> str:
    refresh_token = await config.get("google_refresh_token")
    if not refresh_token:
        raise RuntimeError("No refresh token — complete OAuth via /api/auth/start")
    client_id = await config.get("google_client_id")
    client_secret = await config.get("google_client_secret")
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
        if resp.status_code == 400:
            # invalid_grant — token was revoked or expired; clear it so the
            # dashboard redirects to re-auth instead of silently failing.
            await config.delete("google_refresh_token")
            await config.delete("google_token_expires_at")
            await notify(
                "Climate: Google Nest sign-in expired",
                f"Thermostat control and data collection have stopped. Open {_APP_HOST} and choose "
                "Connect Google Nest to restore them.",
            )
        resp.raise_for_status()
        tokens = resp.json()
        await _record_token_expiry(tokens)
        return tokens["access_token"]


async def _parse_device(device: dict) -> dict:
    traits = device.get("traits", {})
    name: str = device["name"]
    device_id = name.split("/")[-1]

    info = traits.get("sdm.devices.traits.Info", {})
    custom_name = info.get("customName", "")
    parent_relations = device.get("parentRelations", [])
    parent_name = parent_relations[0].get("displayName", "") if parent_relations else ""
    display_name = custom_name or parent_name or device_id

    temp = traits.get("sdm.devices.traits.Temperature", {})
    humidity = traits.get("sdm.devices.traits.Humidity", {})
    hvac = traits.get("sdm.devices.traits.ThermostatHvac", {})
    mode = traits.get("sdm.devices.traits.ThermostatMode", {})
    setpoint = traits.get("sdm.devices.traits.ThermostatTemperatureSetpoint", {})

    eco = traits.get("sdm.devices.traits.ThermostatEco", {})
    connectivity = traits.get("sdm.devices.traits.Connectivity", {}).get("status")

    upstairs_id = await config.get("upstairs_device_id")
    downstairs_id = await config.get("downstairs_device_id")
    if device_id == upstairs_id:
        location = "upstairs"
    elif device_id == downstairs_id:
        location = "downstairs"
    else:
        location = None

    return {
        "device_id": device_id,
        "display_name": display_name,
        "location": location,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "ambient_temp_c": temp.get("ambientTemperatureCelsius"),
        "ambient_humidity": humidity.get("ambientHumidityPercent"),
        "hvac_status": hvac.get("status"),
        "thermostat_mode": mode.get("mode"),
        "heat_setpoint_c": setpoint.get("heatCelsius"),
        "cool_setpoint_c": setpoint.get("coolCelsius"),
        "eco_mode": eco.get("mode"),
        "eco_heat_c": eco.get("heatCelsius"),
        "eco_cool_c": eco.get("coolCelsius"),
        "online": None if connectivity is None else int(connectivity == "ONLINE"),
    }


async def fetch_all_readings() -> list[dict]:
    access_token = await _get_access_token()
    project_id = await config.get("sdm_project_id")
    async with httpx.AsyncClient() as client:
        resp = await client.get(
            f"{_SDM_BASE}/{project_id}/devices",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=15.0,
        )
        resp.raise_for_status()
        devices = resp.json().get("devices", [])

    thermostats = [d for d in devices if "THERMOSTAT" in d.get("type", "")]
    readings = [await _parse_device(d) for d in thermostats]
    logger.info("Fetched %d thermostat(s)", len(readings))
    return readings


async def _execute(client: httpx.AsyncClient, token: str, device_id: str, command: str, params: dict) -> None:
    project_id = await config.get("sdm_project_id")
    try:
        resp = await client.post(
            f"{_SDM_BASE}/{project_id}/devices/{device_id}:executeCommand",
            headers={"Authorization": f"Bearer {token}"},
            json={"command": f"sdm.devices.commands.{command}", "params": params},
            timeout=15.0,
        )
    except httpx.HTTPError as exc:
        raise ControlError("Could not reach Google. The change may not have been applied.") from exc
    if resp.is_success:
        return
    if resp.status_code == 429:
        raise ControlError("Google is limiting requests. Wait a minute and try again.", 429)
    try:
        message = resp.json()["error"]["message"]
    except Exception:
        message = f"HTTP {resp.status_code}"
    raise ControlError(f"Google rejected the change: {message}")


async def set_setpoint(device_id: str, heat_c: float | None, cool_c: float | None) -> None:
    """Send the setpoint command that matches the supplied values.

    Google rejects it if the thermostat has since moved to another mode or to Eco.
    """
    if heat_c is not None and cool_c is not None:
        if heat_c >= cool_c:
            raise ControlError("The heat setpoint must be below the cool setpoint.", 422)
        command, params = "SetRange", {"heatCelsius": heat_c, "coolCelsius": cool_c}
    elif heat_c is not None:
        command, params = "SetHeat", {"heatCelsius": heat_c}
    elif cool_c is not None:
        command, params = "SetCool", {"coolCelsius": cool_c}
    else:
        raise ControlError("No setpoint given.", 422)
    token = await _get_access_token()
    async with httpx.AsyncClient() as client:
        await _execute(client, token, device_id, f"ThermostatTemperatureSetpoint.{command}", params)


async def _restore_setpoint(client: httpx.AsyncClient, token: str, reading: dict, mode: str, celsius: float) -> str | None:
    """Returns a warning instead of failing: matching modes matter more than the temperature."""
    command, params = {
        "HEAT": ("SetHeat", {"heatCelsius": celsius}),
        "COOL": ("SetCool", {"coolCelsius": celsius}),
    }[mode]
    for attempt in range(2):
        try:
            await _execute(client, token, reading["device_id"], f"ThermostatTemperatureSetpoint.{command}", params)
            return None
        except ControlError as exc:
            logger.warning("Setpoint after mode change failed on %s: %s", reading["location"], exc.detail)
            if attempt == 0:
                await asyncio.sleep(2)  # the thermostat may still be switching modes
    return f"{reading['location'].capitalize()}'s temperature could not be set, so check it."


async def set_house_mode(
    mode: str, current: list[dict] | None = None, setpoints: dict[str, float] | None = None,
) -> list[str]:
    """Put both floors in the same mode, undoing the change if either one fails.

    setpoints gives a temperature by device ID for floors that change mode. Returns warnings.
    """
    if current is None:
        current = await fetch_all_readings()
    readings = {r["location"]: r for r in current if r["location"]}
    missing = [loc for loc in HOUSE_LOCATIONS if loc not in readings]
    if missing:
        raise ControlError(f"No thermostat found for {' and '.join(missing)}. Check Thermostat Labels in Settings.", 409)
    floors = [readings[loc] for loc in HOUSE_LOCATIONS]
    offline = [r["location"] for r in floors if r["online"] == 0]
    if offline:
        raise ControlError(f"Nothing was changed: {' and '.join(offline)} is offline.", 409)

    token = await _get_access_token()
    touched: list[dict] = []
    accepted = False
    async with httpx.AsyncClient() as client:
        try:
            for r in floors:
                in_eco = r["eco_mode"] == "MANUAL_ECO"
                if r["thermostat_mode"] == mode and not in_eco:
                    continue
                touched.append(r)
                if in_eco:
                    await _execute(client, token, r["device_id"], "ThermostatEco.SetMode", {"mode": "OFF"})
                    accepted = True
                await _execute(client, token, r["device_id"], "ThermostatMode.SetMode", {"mode": mode})
                accepted = True
        except ControlError as exc:
            failed = touched[-1]["location"]
            stuck = []
            for r in touched:
                try:
                    if r["thermostat_mode"]:
                        await _execute(client, token, r["device_id"], "ThermostatMode.SetMode", {"mode": r["thermostat_mode"]})
                    if r["eco_mode"] == "MANUAL_ECO":
                        await _execute(client, token, r["device_id"], "ThermostatEco.SetMode", {"mode": "MANUAL_ECO"})
                except ControlError:
                    logger.exception("Could not restore %s", r["location"])
                    stuck.append(r["location"])
            outcome = (
                f"Could not confirm the previous mode was restored on {' and '.join(stuck)}; check the thermostats."
                if stuck else "Both floors were put back to their previous modes."
            )
            raise ControlError(f"{failed.capitalize()} did not change. {exc.detail} {outcome}", exc.status_code, accepted) from exc

        warnings = [
            await _restore_setpoint(client, token, r, mode, setpoints[r["device_id"]])
            for r in touched if setpoints and r["device_id"] in setpoints
        ]
    return [w for w in warnings if w]


async def is_authenticated() -> bool:
    return await config.is_set("google_refresh_token")


async def credentials_configured() -> bool:
    return (
        await config.is_set("google_client_id")
        and await config.is_set("google_client_secret")
        and await config.is_set("sdm_project_id")
    )
