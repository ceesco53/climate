import logging
from urllib.parse import urlsplit

import httpx

from . import config

logger = logging.getLogger(__name__)


def kestrel_url_refusal(url: str) -> str | None:
    """Why this is not a Kestrel webhook URL, or None if it is one."""
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or not parts.path.startswith("/api/hooks/whk_"):
        return "Paste the full URL Kestrel shows when you create a webhook (https://…/api/hooks/whk_…)."
    return None


async def _post(name: str, url: str, payload: dict) -> bool:
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(url, json=payload, timeout=10.0)
    except httpx.HTTPError as exc:
        # The URL is itself the credential, so never log it (or an exception that quotes it).
        logger.warning("%s notification failed: %s", name, type(exc).__name__)
        return False
    if not resp.is_success:
        logger.warning("%s notification failed: HTTP %d", name, resp.status_code)
    return resp.is_success


async def notify(title: str, message: str) -> bool:
    """Send through Kestrel, falling back to Discord. True once one of them accepts it."""
    kestrel = await config.get("kestrel_webhook_url")
    if kestrel and await _post("Kestrel", kestrel, {"title": title, "message": message}):
        return True
    discord = await config.get("discord_webhook_url")
    if discord and await _post("Discord", discord, {"content": f"⚠️ **{title}**\n{message}"}):
        return True
    if not kestrel and not discord:
        logger.warning("No webhook configured; notification not sent: %s", title)
    return False
