import logging

import httpx

from . import config

logger = logging.getLogger(__name__)


async def send_discord(message: str) -> None:
    url = await config.get("discord_webhook_url")
    if not url:
        return
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(url, json={"content": message}, timeout=10.0)
            resp.raise_for_status()
    except Exception:
        logger.warning("Discord notification failed", exc_info=True)
