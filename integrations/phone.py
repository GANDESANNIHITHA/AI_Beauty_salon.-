"""Real phone line through Twilio.

Point your Twilio number's "A call comes in" webhook at
    https://<your-server>/twilio/voice   (HTTP POST)
and set the salon's existing number to forward busy / unanswered /
after-hours calls to that Twilio number. The same AI receptionist handles
the conversation; Twilio does the speech-to-text and text-to-speech.

Optional: set "Call status changes" to https://<your-server>/twilio/status.
Each salon can have its own Twilio number (the "AI phone line" field in its
dashboard settings). A call is answered for the salon whose line was dialed;
calls to an unknown number go to DEFAULT_SALON (a salon slug in .env).
.env:  TWILIO_VOICE (default Polly.Joanna), SALON_STAFF_PHONE (transfers)
"""

import os
import re
from xml.sax.saxutils import escape

from flask import Blueprint, Response, request

from backend import ai_receptionist as receptionist
from backend import database as db
from backend.models import use_salon

phone_bp = Blueprint("phone", __name__, url_prefix="/twilio")
_silence = {}  # CallSid -> consecutive silent turns


def _voice():
    return os.environ.get("TWILIO_VOICE") or "Polly.Joanna"


def _speakable(text):
    # Read "ending in 4477" as digits rather than "four thousand...".
    return re.sub(r"ending in (\d{4})", lambda m: "ending in " + " ".join(m.group(1)), text)


def say(text):
    return f'<Say voice="{escape(_voice(), {chr(34): "&quot;"})}">{escape(_speakable(text))}</Say>'


def gather(text):
    return ('<Gather input="speech" action="/twilio/gather" method="POST" speechTimeout="auto" '
            f'language="en-US" actionOnEmptyResult="true">{say(text)}</Gather>'
            '<Redirect method="POST">/twilio/gather</Redirect>')


def twiml(body):
    return Response(f'<?xml version="1.0" encoding="UTF-8"?><Response>{body}</Response>', mimetype="text/xml")


def salon_for_line(number):
    s = db.salon_by_phone_line(number)
    if not s:
        default = os.environ.get("DEFAULT_SALON") or "bella-salon"
        s = db.load_salon(default) or next(iter(db.list_salons()), None)
    return s


@phone_bp.post("/voice")
def voice():
    s = salon_for_line(request.form.get("To"))
    if not s or s["status"] != "approved":
        return twiml(f"{say('Sorry, this salon is not taking calls right now. Goodbye.')}<Hangup/>")
    use_salon(s)
    out = receptionist.start_call(caller_phone=request.form.get("From"), channel="phone",
                                  external_id=request.form.get("CallSid"))
    return twiml(gather(out["reply"]))


@phone_bp.post("/gather")
def gather_reply():
    sid = request.form.get("CallSid")
    speech = (request.form.get("SpeechResult") or "").strip()
    call = db.find_call_by_external_id(sid) if sid else None
    if not call:
        return twiml(f"{say('Sorry, something went wrong. Please call again.')}<Hangup/>")

    if not speech:
        n = _silence.get(sid, 0) + 1
        _silence[sid] = n
        if n >= 3:
            receptionist.end_call(call["id"])
            _silence.pop(sid, None)
            return twiml(f"{say('I have not heard anything, so I will end the call. Please call back anytime. Goodbye!')}<Hangup/>")
        return twiml(gather("Sorry, I didn't hear anything. How can I help?"))
    _silence.pop(sid, None)

    out = receptionist.handle_turn(call["id"], speech)
    if out.get("transfer") and out.get("transferTo"):
        return twiml(f"{say(out['reply'])}<Dial>{escape(out['transferTo'])}</Dial>")
    if out.get("ended"):
        return twiml(f"{say(out['reply'])}<Hangup/>")
    return twiml(gather(out["reply"]))


@phone_bp.post("/status")
def status():
    sid = request.form.get("CallSid")
    if request.form.get("CallStatus") in ("completed", "busy", "failed", "no-answer", "canceled"):
        call = db.find_call_by_external_id(sid) if sid else None
        if call:
            receptionist.end_call(call["id"])
        _silence.pop(sid, None)
    return "", 204
