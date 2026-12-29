"""
Keeps the two floors from working against each other.

Both thermostats serve one house, so they should share a mode. evaluate() says what
is wrong and what would fix it; enforce() acts on that after each poll. Only modes
that can oppose each other are changed automatically. Off and Eco may be deliberate
(a closed-off floor, an empty house), so those only produce a suggestion.
"""
import json
import logging
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone

from . import config
from .database import get_last_setpoint, get_state_history
from .nest import HOUSE_LOCATIONS, ControlError, set_house_mode
from .notifications import notify

logger = logging.getLogger(__name__)

# Protects the equipment from being flipped back and forth.
MIN_FIX_INTERVAL = timedelta(minutes=30)
# Both floors are read in one request, so changes first seen this close together
# were found by the same read and their order is unknown.
SAME_READ = timedelta(seconds=2)

NAMES = {"HEAT": "Heat", "COOL": "Cool", "HEATCOOL": "Heat·Cool", "OFF": "Off", "ECO": "Eco"}


@dataclass
class Decision:
    kind: str  # ok | fix | suggest | alert
    message: str = ""
    options: list[str] = field(default_factory=list)  # house modes that would resolve it
    key: str = ""  # identifies the situation, so each one is announced once


def effective_mode(reading: dict) -> str | None:
    return "ECO" if reading.get("eco_mode") == "MANUAL_ECO" else reading.get("thermostat_mode")


def _since(rows: list[dict], value_of) -> tuple[datetime, bool] | None:
    """When the current value began, and whether the change itself was seen.

    rows are newest first. If no earlier value is on record, the time is the oldest
    reading: the value began then or before.
    """
    rows = [r for r in rows if value_of(r) is not None]
    if not rows:
        return None
    current, start = value_of(rows[0]), rows[0]["timestamp"]
    for row in rows[1:]:
        if value_of(row) != current:
            return datetime.fromisoformat(start), True
        start = row["timestamp"]
    return datetime.fromisoformat(start), False


def _newest(a, b) -> int | None:
    """0 or 1 for whichever began later, or None if that can't be told."""
    if a is None or b is None:
        return None
    (a_at, a_seen), (b_at, b_seen) = a, b
    if a_seen and a_at - b_at > SAME_READ:
        return 0
    if b_seen and b_at - a_at > SAME_READ:
        return 1
    return None


async def _newest_floor(floors: list[dict], value_of) -> int | None:
    a, b = [_since(await get_state_history(f["device_id"]), value_of) for f in floors]
    return _newest(a, b)


async def evaluate(readings: list[dict]) -> Decision:
    by_location = {r["location"]: r for r in readings}
    if any(loc not in by_location for loc in HOUSE_LOCATIONS):
        return Decision("ok")
    floors = [by_location[loc] for loc in HOUSE_LOCATIONS]
    modes = [effective_mode(f) for f in floors]
    if None in modes:
        return Decision("ok")

    pair = set(modes)
    opposing = {f["hvac_status"] for f in floors} == {"HEATING", "COOLING"}
    if len(pair) == 1 and not (opposing and modes[0] in ("HEATCOOL", "ECO")):
        return Decision("ok")

    if len(pair) == 1:
        state = f"Both floors are in {NAMES[modes[0]]}, but one is heating while the other is cooling."
    else:
        state = f"Upstairs is in {NAMES[modes[0]]} and Downstairs is in {NAMES[modes[1]]}."
    key = "/".join(modes) + (":opposing" if opposing else "")

    offline = [f["location"].capitalize() for f in floors if f.get("online") == 0]
    if offline:
        return Decision("alert", f"{state} {' and '.join(offline)} is offline, so nothing can be changed yet.", [], key + ":offline")

    if pair == {"HEAT", "COOL"}:
        newest = await _newest_floor(floors, effective_mode)
        if newest is None:
            return Decision("alert", f"{state} Climate can't tell which was changed last. Choose one for both.", ["HEAT", "COOL"], key)
        return Decision("fix", f"{state} {floors[newest]['location'].capitalize()} was changed last.", [modes[newest]], key)
    if pair in ({"HEAT", "HEATCOOL"}, {"COOL", "HEATCOOL"}):
        target = (pair - {"HEATCOOL"}).pop()
        return Decision("fix", f"{state} They could work against each other.", [target], key)
    if pair == {"HEATCOOL"}:
        newest = await _newest_floor(floors, lambda r: r["hvac_status"])
        if newest is None:
            return Decision("alert", f"{state} Climate can't tell which started first. Choose one for both.", ["HEAT", "COOL"], key)
        first = floors[1 - newest]
        target = "HEAT" if first["hvac_status"] == "HEATING" else "COOL"
        return Decision("fix", f"{state} {first['location'].capitalize()} started first.", [target], key)
    if pair == {"ECO"}:
        return Decision("alert", f"{state} Choose Heat or Cool for both to end Eco.", ["HEAT", "COOL"], key)

    # One floor is Off or in Eco, possibly on purpose.
    others = pair - {"OFF", "ECO"}
    if others & {"HEAT", "COOL"}:
        target = others.pop()
        return Decision("suggest", f"{state} Set both to {NAMES[target]}?", [target], key)
    options = ["HEAT", "COOL"] if pair == {"HEATCOOL", "ECO"} else ["HEAT", "COOL", "OFF"]
    return Decision("suggest", f"{state} Choose one for both.", options, key)


async def recorded_setpoints(readings: list[dict], mode: str) -> dict[str, float]:
    """The last setpoint each floor used in this mode, for the floors that have one."""
    found = {}
    if mode in ("HEAT", "COOL"):
        for r in readings:
            value = await get_last_setpoint(r["device_id"], mode)
            if value is not None:
                found[r["device_id"]] = value
    return found


async def auto_correct_enabled() -> bool:
    return not await config.is_set("mode_sync_disabled")


async def set_auto_correct(enabled: bool) -> None:
    if enabled:
        await config.delete("mode_sync_disabled")
    else:
        await config.set("mode_sync_disabled", "1")


async def _last_fix() -> dict | None:
    raw = await config.get("mode_sync_last_fix")
    return json.loads(raw) if raw else None


async def _record_fix(message: str) -> None:
    await config.set("mode_sync_last_fix", json.dumps({"at": datetime.now(timezone.utc).isoformat(), "message": message}))


async def _announce(decision: Decision, message: str | None = None) -> None:
    """Send once per situation; an undelivered message is tried again next time."""
    if await config.get("mode_sync_announced") == decision.key:
        return
    if await notify("Climate: thermostat modes need attention", message or decision.message):
        await config.set("mode_sync_announced", decision.key)


async def _limit(decision: Decision, readings: list[dict]) -> Decision:
    """Turn a fix into an alert when it must not run on its own right now."""
    if decision.kind != "fix":
        return decision
    mode = decision.options[0]
    if not await auto_correct_enabled():
        return Decision(
            "alert", f"{decision.message} Automatic correction is off. Set both to {NAMES[mode]}?",
            decision.options, decision.key + ":off",
        )
    last = await _last_fix()
    if last and datetime.now(timezone.utc) - datetime.fromisoformat(last["at"]) < MIN_FIX_INTERVAL:
        return Decision(
            "alert", f"{decision.message} Climate already changed a mode in the last 30 minutes, so it is waiting. "
            f"Set both to {NAMES[mode]} now?", decision.options, decision.key + ":waiting",
        )
    changing = [r for r in readings if r["location"] in HOUSE_LOCATIONS and effective_mode(r) != mode]
    known = await recorded_setpoints(changing, mode)
    missing = [r["location"].capitalize() for r in changing if r["device_id"] not in known]
    if missing:
        return Decision(
            "alert", f"{decision.message} There is no earlier {NAMES[mode]} temperature on record for "
            f"{' and '.join(missing)}, so choose the mode, then set the temperature.", decision.options, decision.key + ":no-setpoint",
        )
    return decision


async def status(readings: list[dict]) -> dict:
    """What the dashboard shows. Never changes anything."""
    decision = await _limit(await evaluate(readings), readings)
    if decision.kind == "fix":
        decision.message += f" Climate will set both to {NAMES[decision.options[0]]} at its next check."
    last = await _last_fix()
    if last and datetime.now(timezone.utc) - datetime.fromisoformat(last["at"]) > timedelta(hours=24):
        last = None
    return {**asdict(decision), "last_fix": last, "auto_correct": await auto_correct_enabled()}


async def enforce(readings: list[dict]) -> bool:
    """Act on fresh readings. True if any command was sent to a thermostat."""
    decision = await _limit(await evaluate(readings), readings)
    if decision.kind == "ok":
        await config.delete("mode_sync_announced")
        return False
    if decision.kind != "fix":
        await _announce(decision)
        return False

    mode = decision.options[0]
    changing = [r for r in readings if r["location"] in HOUSE_LOCATIONS and effective_mode(r) != mode]
    try:
        warnings = await set_house_mode(mode, readings, await recorded_setpoints(changing, mode))
    except ControlError as exc:
        logger.warning("Automatic mode correction failed: %s", exc.detail)
        if exc.changed:
            # Something moved and was put back, so the equipment gets its rest too.
            await _record_fix(f"Tried to set both floors to {NAMES[mode]}, but it failed. {exc.detail}")
        decision.key += ":failed"
        await _announce(decision, f"{decision.message} Setting both to {NAMES[mode]} failed. {exc.detail}")
        return True

    floors = " and ".join(r["location"].capitalize() for r in changing)
    message = " ".join([f"Climate set {floors} to {NAMES[mode]}.", *warnings, f"Before that: {decision.message}"])
    logger.info("Automatic mode correction: %s", message)
    await _record_fix(message)
    await config.delete("mode_sync_announced")
    await notify("Climate: thermostat mode corrected", message)
    return True
