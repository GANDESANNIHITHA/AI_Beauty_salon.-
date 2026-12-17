"""WhatsApp messages through Meta's WhatsApp Cloud API.

With keys in .env, messages are really sent (in the background, so nobody
waits on them); without keys they are recorded as "simulated" and shown on
the dashboards, so the demo works offline.

.env:
  WHATSAPP_TOKEN            permanent or temporary access token (Meta app > WhatsApp > API setup)
  WHATSAPP_PHONE_NUMBER_ID  the sending number's ID (not the phone number itself)
  WHATSAPP_API_VERSION      Graph API version, default v27.0
  WHATSAPP_TEMPLATE         optional: an approved template with ONE body variable {{1}}.
  WHATSAPP_TEMPLATE_LANG    its language code, default en_US

WhatsApp only lets a business start a conversation with an approved message
template. If WHATSAPP_TEMPLATE is set, every message is sent as that template
with the full message text as its variable. If it isn't, messages are sent
as plain text, which WhatsApp delivers only inside the 24 hours after the
customer last messaged the business (fine for testing with your own number).
"""

import os
import threading

import requests

from backend import database as db


def _cfg():
    return {
        "token": os.environ.get("WHATSAPP_TOKEN"),
        "phone_id": os.environ.get("WHATSAPP_PHONE_NUMBER_ID"),
        "version": os.environ.get("WHATSAPP_API_VERSION") or "v27.0",
        "template": os.environ.get("WHATSAPP_TEMPLATE"),
        "lang": os.environ.get("WHATSAPP_TEMPLATE_LANG") or "en_US",
    }


def ready():
    c = _cfg()
    return bool(c["token"] and c["phone_id"])


def wa_number(phone):
    """Digits with country code, no '+' (US numbers get a leading 1)."""
    d = "".join(ch for ch in str(phone) if ch.isdigit())
    return f"1{d}" if len(d) == 10 else d


def payload(to, body):
    c = _cfg()
    if c["template"]:
        # Template variables can't contain new lines or more than four spaces in a row.
        flat = " · ".join(line.strip() for line in body.splitlines() if line.strip())
        return {
            "messaging_product": "whatsapp", "to": wa_number(to), "type": "template",
            "template": {"name": c["template"], "language": {"code": c["lang"]},
                         "components": [{"type": "body", "parameters": [{"type": "text", "text": flat[:1000]}]}]},
        }
    return {"messaging_product": "whatsapp", "recipient_type": "individual", "to": wa_number(to),
            "type": "text", "text": {"preview_url": False, "body": body[:4096]}}


def _deliver(rec_id, to, body):
    c = _cfg()
    try:
        res = requests.post(
            f"https://graph.facebook.com/{c['version']}/{c['phone_id']}/messages",
            headers={"Authorization": f"Bearer {c['token']}"},
            json=payload(to, body),
            timeout=15,
        )
        data = res.json() if res.content else {}
        if res.ok:
            msg = (data.get("messages") or [{}])[0]
            db.update_sms(rec_id, "sent", provider_id=msg.get("id"))
        else:
            err = data.get("error") or {}
            db.update_sms(rec_id, "failed", error=err.get("message") or res.reason)
    except requests.RequestException as e:
        db.update_sms(rec_id, "failed", error=str(e))


def send(to, body, kind="info", appointment_id=None, audience="customer", salon_id=None):
    """Record a WhatsApp message and send it (or simulate it without keys)."""
    if not to or not db.norm_phone(to):
        return None
    live = ready()
    rec = db.add_sms(to, body, kind=kind, status="sending" if live else "simulated",
                     provider="whatsapp-cloud" if live else "simulated", appointment_id=appointment_id,
                     channel="whatsapp", audience=audience, salon_id=salon_id)
    if live:
        threading.Thread(target=_deliver, args=(rec["id"], to, body), daemon=True).start()
    return rec
