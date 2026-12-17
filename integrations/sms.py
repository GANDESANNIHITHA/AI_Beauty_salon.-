"""Plain text messages (SMS). Booking confirmations and owner alerts go out on
WhatsApp (integrations/whatsapp.py); this is kept for salons that also want SMS. With Twilio keys in .env the message is really sent (in the
background, so callers never wait on it); otherwise it is recorded as
"simulated" and shown on the owner dashboard.

.env:  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER
"""

import os
import threading

import requests

from backend import database as db


def _keys():
    return os.environ.get("TWILIO_ACCOUNT_SID"), os.environ.get("TWILIO_AUTH_TOKEN"), os.environ.get("TWILIO_PHONE_NUMBER")


def twilio_ready():
    return all(_keys())


def e164(phone):
    d = "".join(ch for ch in str(phone) if ch.isdigit())
    return f"+1{d}" if len(d) == 10 else f"+{d}"


def _deliver(rec_id, to, body):
    sid, token, sender = _keys()
    try:
        res = requests.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
            auth=(sid, token),
            data={"To": e164(to), "From": sender, "Body": body},
            timeout=15,
        )
        data = res.json() if res.content else {}
        if res.ok:
            db.update_sms(rec_id, "sent", provider_id=data.get("sid"))
        else:
            db.update_sms(rec_id, "failed", error=data.get("message") or res.reason)
    except requests.RequestException as e:
        db.update_sms(rec_id, "failed", error=str(e))


def send(to, body, kind="info", appointment_id=None):
    if not to:
        return None
    live = twilio_ready()
    rec = db.add_sms(to, body, kind=kind, status="sending" if live else "simulated",
                     provider="twilio" if live else "simulated", appointment_id=appointment_id)
    if live:
        threading.Thread(target=_deliver, args=(rec["id"], to, body), daemon=True).start()
    return rec
