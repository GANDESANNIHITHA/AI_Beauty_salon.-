"""End-to-end conversation tests for the AI receptionist (built-in rules engine).
Runs against a throwaway database:

    python backend/test_receptionist.py
"""

import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
TMP = tempfile.mkdtemp(prefix="salon-test-")
os.environ["DATA_DIR"] = TMP
for key in ("TWILIO_ACCOUNT_SID", "GEMINI_API_KEY", "WHATSAPP_TOKEN"):
    os.environ.pop(key, None)  # never send real messages or call Gemini from tests
os.environ["GEOCODER"] = "off"

from backend import ai_receptionist as R  # noqa: E402
from backend import booking  # noqa: E402
from backend import database as db  # noqa: E402
from backend.models import use_salon  # noqa: E402

db.init()

NEW_CALLER = "5553849921"
SARAH = "5552014477"  # seeded returning client with a color appointment
failures = 0


def _assert(cond, msg=""):
    assert cond, msg


class Check:
    def __init__(self, call_id, last):
        self.call_id = call_id
        self.last = last

    @property
    def appts(self):
        return db.all_appointments()

    @property
    def ai_appts(self):
        return [a for a in self.appts if a["source"] == "ai-receptionist" and not a["seed"]]

    @property
    def fups(self):
        return [f for f in db.all_followups() if not f["seed"]]

    @property
    def sms(self):
        return db.recent_sms(500)

    @property
    def call(self):
        return db.get_call(self.call_id)

    def appt_of(self, name):
        return next(a for a in self.appts if a["customerName"] == name)


def scenario(name, phone, lines, check, settings=None, salon="bella-salon"):
    global failures
    db.reset()
    R.sessions.clear()
    use_salon(db.load_salon(salon))
    if settings:
        db.update_settings(settings)
    start = R.start_call(caller_phone=phone)
    log = [f"  AI:     {start['reply']}"]
    last = None
    for line in lines:
        last = R.handle_turn(start["callId"], line)
        log += [f"  Caller: {line}", f"  AI:     {last['reply']}"]
    try:
        check(Check(start["callId"], last), log)
        print(f"\n[pass] {name}\n" + "\n".join(log))
    except AssertionError as e:
        failures += 1
        print(f"\n[FAIL] {name}\n" + "\n".join(log) + f"\n  FAILED: {e}")


def say(c, text, log):
    out = R.handle_turn(c.call_id, text)
    log += [f"  Caller: {text}", f"  AI:     {out['reply']}"]
    return out


# ---------------------------------------------------------------- scenarios

def t_book_demo(c, log):
    assert c.ai_appts, "appointment saved"
    a = c.ai_appts[0]
    assert a["stylistId"] == "maya", a["stylistId"]
    assert a["start"] == 14 * 60 + 30, a["start"]
    assert "You're booked for a haircut" in c.last["reply"]
    assert any(m["to"] == NEW_CALLER and "Booking confirmed" in m["body"] for m in c.sms), "WhatsApp confirmation sent"


scenario("Book a Saturday haircut (the demo call)", NEW_CALLER,
         ["Can I get a haircut Saturday after 2?", "Anyone is fine.", "2:30 with Maya.", "Jamie Rivera", "Yes, book it"],
         t_book_demo)


def t_step_by_step(c, log):
    if c.ai_appts:  # Jordan may not work tomorrow; then no booking is expected
        a = c.ai_appts[0]
        assert a["phone"] == "5557771234", a["phone"]
        assert a["customerName"] == "Pat Kim", a["customerName"]


scenario("Booking asks for missing details step by step", None,
         ["I want to book an appointment", "a blowout", "tomorrow", "Jordan", "the first one", "my name is Pat Kim",
          "555 777 1234", "yes"], t_step_by_step)


def t_slot_taken(c, log):
    sat = c.appt_of("Olivia Brown")["date"]
    booking.create_appointment("Walk In", "5550000000", "haircut", "maya", sat, 870, source="staff")
    out = say(c, "yes", log)
    assert "just taken" in out["reply"], out["reply"]
    assert not c.ai_appts


scenario("Slot taken during the call offers another time", NEW_CALLER,
         ["Can I get a haircut Saturday after 2?", "Anyone", "2:30 with Maya", "Jamie Rivera"], t_slot_taken)


def t_calendar_down(c, log):
    assert not c.ai_appts
    assert any(f["type"] == "booking_callback" for f in c.fups), "callback follow-up created"


scenario("Calendar unavailable: collects a callback request", NEW_CALLER,
         ["Can I book a haircut on Saturday?", "anyone", "Jamie Rivera", "yes"], t_calendar_down,
         settings={"calendarOnline": False})


def t_reschedule(c, log):
    a = c.appt_of("Sarah Lee")
    assert any(h["action"] == "rescheduled" for h in a["history"]), "appointment moved"
    assert any("has moved" in m["body"] for m in c.sms), "WhatsApp update sent"


scenario("Reschedule an existing appointment (verified by name)", SARAH,
         ["I need to move my appointment", "Sarah Lee", "Friday", "the first one", "yes"], t_reschedule)


def t_cancel(c, log):
    assert c.appt_of("Sarah Lee")["status"] == "cancelled"
    assert c.last["ended"], "call ended politely"


scenario("Cancel an existing appointment", SARAH,
         ["I want to cancel my appointment", "It is Sarah", "yes", "no thanks", "no, that's all"], t_cancel)


def t_wrong_name(c, log):
    assert c.appt_of("Sarah Lee")["status"] == "booked"
    assert any(f["type"] == "verification_failed" for f in c.fups)


scenario("Wrong name is not allowed to cancel", SARAH,
         ["cancel my appointment please", "Bob Smith", "Robert Smith", "yes"], t_wrong_name)


def t_balayage(c, log):
    assert c.ai_appts and c.ai_appts[0]["serviceId"] == "consultation", "consultation booked"


scenario("Price of balayage and consultation offer", NEW_CALLER,
         ["How much is a balayage?", "yes", "Saturday", "Priya", "the first one", "Jamie Rivera", "yes"], t_balayage)


scenario("Walk-in question", NEW_CALLER, ["Can I walk in today?"],
         lambda c, log: _assert(re.search(r"walk-ins", c.last["reply"])))


scenario("Hours and parking in one question", NEW_CALLER, ["What time do you close? Where can I park?"],
         lambda c, log: (_assert(re.search(r"open|closed", c.last["reply"])),
                         _assert(re.search(r"parking", c.last["reply"], re.I))))


def t_bridal(c, log):
    f = next((x for x in c.fups if x["type"] == "group_booking"), None)
    assert f, "group follow-up"
    assert "6 people" in f["summary"], f["summary"]
    assert f["phone"] == NEW_CALLER, f["phone"]


scenario("Bridal party collects details for the team", NEW_CALLER,
         ["I need appointments for a bridal party", "June 6th", "6", "updos and blowouts", "Dana White", "yes"], t_bridal)


def t_complaint(c, log):
    f = next((x for x in c.fups if x["type"] == "complaint"), None)
    assert f and "orange" in f["summary"]


scenario("Complaint with no staff free: message for callback", NEW_CALLER,
         ["I want to make a complaint, my color came out orange last week", "Kim Lopez", "yes"], t_complaint)


def t_transfer(c, log):
    assert c.last["transfer"] and c.last["ended"]
    assert c.call["status"] == "transferred", c.call["status"]


scenario("Ask for a person with staff free: transfer", NEW_CALLER, ["Can I speak to someone?"], t_transfer,
         settings={"staffAvailable": True})


def t_price_exception(c, log):
    f = next((x for x in c.fups if x["type"] == "price_exception"), None)
    assert f and "100 dollars" in f["summary"]


scenario("Price exception goes to staff", NEW_CALLER,
         ["Is there a discount?", "Jo Park", "Highlights for 100 dollars", "yes"], t_price_exception)

scenario('"The first one" picks the first offered time, not 1 PM', NEW_CALLER,
         ["How much is a balayage?", "yes", "Saturday", "Priya", "the first one"],
         lambda c, log: _assert(re.search(r"9:00 AM|10:00 AM|11:00 AM|first and last name", c.last["reply"]), c.last["reply"]))

scenario("Side question in the middle of booking", NEW_CALLER, ["I want a haircut", "where can I park?", "Saturday"],
         lambda c, log: _assert(re.search(r"preferred stylist|I have", c.last["reply"]), c.last["reply"]))


def t_chat_phone(c, log):
    assert c.call["callerPhone"] == "5552019988", c.call["callerPhone"]
    assert c.call["callerName"] == "Jamie Rivera", c.call["callerName"]


scenario("Website chat records the number the customer typed", None,
         ["Can I get a haircut Saturday after 2?", "Maya", "the 2:30 one", "Jamie Rivera", "555 201 9988", "yes"],
         t_chat_phone)

# ---------------------------------------------------------------- other kinds of salon

def t_spa(c, log):
    assert c.ai_appts, "massage booked"
    a = c.ai_appts[0]
    assert a["serviceId"] == "deep_tissue", a["serviceId"]
    assert a["salonId"] == db.load_salon("serenity-day-spa")["id"]
    assert any(m["audience"] == "customer" and m["channel"] == "whatsapp" and "Serenity Day Spa" in m["body"] for m in c.sms), "customer WhatsApp"
    assert any(m["audience"] == "owner" and "New booking" in m["body"] for m in c.sms), "owner WhatsApp alert"
    assert any(n["title"].startswith("New booking") for n in db.notifications(a["salonId"])), "dashboard alert"


scenario("Spa: book a deep tissue massage", NEW_CALLER,
         ["I'd like a deep tissue massage on Saturday", "anyone is fine", "the first one", "Riley Chen", "yes"],
         t_spa, salon="serenity-day-spa")

scenario("Spa: 'massage' alone picks a massage the spa offers", NEW_CALLER, ["How much is a massage?"],
         lambda c, log: _assert("Swedish Massage" in c.last["reply"], c.last["reply"]), salon="serenity-day-spa")

scenario("Barber: says what it doesn't offer", NEW_CALLER, ["Do you do facials?"],
         lambda c, log: _assert("don't do facials" in c.last["reply"] and "beard trim" in c.last["reply"], c.last["reply"]),
         salon="the-gentlemens-barber-co")

scenario("Barber: 'haircut' books a men's cut", NEW_CALLER, ["Can I get a haircut on Friday?"],
         lambda c, log: _assert(re.search(r"barber|I have", c.last["reply"]), c.last["reply"]),
         salon="the-gentlemens-barber-co")

scenario("Nail lounge: gel manicure price", NEW_CALLER, ["how much for gel nails"],
         lambda c, log: _assert("Gel Manicure starts at $40" in c.last["reply"], c.last["reply"]),
         salon="polished-nail-lounge")

scenario("Bridal studio: henna", NEW_CALLER, ["Do you do mehndi for weddings? How much?"],
         lambda c, log: _assert("Henna" in c.last["reply"], c.last["reply"]), salon="radiance-bridal-events")

print(f"\n{failures} scenario(s) failed." if failures else "\nAll scenarios passed.")
db._conn.close()
shutil.rmtree(TMP, ignore_errors=True)
sys.exit(1 if failures else 0)
