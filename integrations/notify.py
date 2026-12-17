"""Who hears about a booking, and how.

Every time an appointment is booked, moved or cancelled (online, by the AI
receptionist, or by the salon):

* the customer gets a WhatsApp message (unless they opted out),
* the salon owner gets a WhatsApp alert on the salon's WhatsApp number
  (for changes made by customers or the AI receptionist, not by the salon itself),
* the owner dashboard shows an alert, live.
"""

from backend import database as db
from backend.models import salon, service, stylist
from integrations import calendar as cal
from integrations import whatsapp

SOURCE_TEXT = {"website": "online", "ai-receptionist": "by the AI receptionist", "staff": "by the salon",
               "customer": "by the customer online"}


def _phone(p):
    d = "".join(ch for ch in str(p or "") if ch.isdigit())
    return f"({d[:3]}) {d[3:6]}-{d[6:]}" if len(d) == 10 else str(p or "")


def _details(a):
    return (f"{service(a['serviceId'])['name']} with {stylist(a['stylistId'])['name']}\n"
            f"{cal.fmt_date(a['date'])} at {cal.fmt_time(a['start'])}")


def customer_text(kind, a):
    s = salon()
    where = f"{s['address']}, {s['city']}"
    if kind == "booked":
        return (f"✅ Booking confirmed at {s['name']}\n{_details(a)}\n📍 {where}\n"
                f"Need to change it? Call {s['phone']}. Please give {s['policies']['noticeHours']} hours' notice. Ref {a['id']}")
    if kind == "rescheduled":
        return f"🔁 Your appointment at {s['name']} has moved.\nNew time: {_details(a)}\n📍 {where}\nQuestions? Call {s['phone']}. Ref {a['id']}"
    if kind == "cancelled":
        return f"❌ Your appointment at {s['name']} is cancelled.\n{_details(a)}\nWe'd love to see you soon. Call {s['phone']} to rebook. Ref {a['id']}"
    if kind == "reminder":
        return f"⏰ Reminder from {s['name']}\n{_details(a)}\n📍 {where}"
    raise ValueError(kind)


def owner_text(kind, a, by):
    verb = {"booked": "New booking", "rescheduled": "Booking moved", "cancelled": "Booking cancelled"}[kind]
    phone = f" · {_phone(a['phone'])}" if a.get("phone") else ""
    return (f"🔔 {verb} {SOURCE_TEXT.get(by, '')}\n{a['customerName']}{phone}\n{_details(a)}\n"
            f"Ref {a['id']} · open your dashboard to manage it.")


def appointment(kind, a, by=None):
    """Send the customer's WhatsApp message and alert the owner. Returns the customer's message record."""
    s = salon()
    by = by or a.get("source") or "staff"
    rec = None
    if a.get("phone") and a.get("whatsapp", True):
        rec = whatsapp.send(a["phone"], customer_text(kind, a), kind=kind, appointment_id=a["id"], salon_id=s["id"])
    if by != "staff":
        title = {"booked": "New booking", "rescheduled": "Booking moved", "cancelled": "Booking cancelled"}[kind]
        db.add_notification(s["id"], kind if kind != "booked" else "booking", f"{title}: {a['customerName']}",
                            f"{service(a['serviceId'])['name']} with {stylist(a['stylistId'])['name']}, "
                            f"{cal.fmt_date_short(a['date'])} at {cal.fmt_time(a['start'])} · {SOURCE_TEXT.get(by, by)}",
                            link=f"#appointments?date={a['date']}&id={a['id']}")
        if s.get("whatsapp"):
            whatsapp.send(s["whatsapp"], owner_text(kind, a, by), kind=f"owner-{kind}", appointment_id=a["id"],
                          audience="owner", salon_id=s["id"])
    return rec


def followup(f):
    """Alert the owner that the AI receptionist passed something to the team."""
    s = salon()
    db.add_notification(s["id"], "followup", f"Needs your attention: {f['title']}", f["summary"], link="#followups")
    if s.get("whatsapp"):
        who = f"{f.get('callerName') or 'A customer'}" + (f" · {_phone(f['phone'])}" if f.get("phone") else "")
        whatsapp.send(s["whatsapp"], f"📌 {f['title']}\n{who}\n{f['summary']}", kind="owner-followup",
                      audience="owner", salon_id=s["id"])
