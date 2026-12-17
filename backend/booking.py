"""Booking rules shared by online booking, the AI receptionist (chat and phone)
and the owner dashboard: create, move and cancel appointments, find a
customer's bookings, and build the dashboard's customer list.

A booking is only confirmed after it is saved, and every slot is re-checked
at save time in case someone else took it a moment earlier.
"""

from datetime import datetime

from backend import database as db
from backend.models import salon, service, stylist
from integrations import calendar as cal


class BookingError(Exception):
    """code: CALENDAR_DOWN | SLOT_TAKEN | NOT_FOUND | BAD_SERVICE"""

    def __init__(self, code, message=None):
        super().__init__(message or code)
        self.code = code


def enrich(a, s=None):
    """Add display names and times for the website and dashboard (a must belong to salon s,
    or to the current salon)."""
    s = s or salon()
    svc = next((x for x in s["services"] if x["id"] == a["serviceId"]), None)
    st = next((x for x in s["stylists"] if x["id"] == a["stylistId"]), None)
    return {
        **a,
        "salonName": s["name"], "salonSlug": s["slug"], "salonAddress": f"{s['address']}, {s['city']}",
        "salonPhone": s["phone"],
        "serviceName": svc["name"] if svc else a["serviceId"],
        "stylistName": st["name"] if st else a["stylistId"],
        "price": svc["price"] if svc else None,
        "timeText": cal.fmt_time(a["start"]),
        "endText": cal.fmt_time(a["start"] + a["duration"]),
        "dateText": cal.fmt_date(a["date"]),
    }


def availability(service_id, date_str, stylist_id=None, exclude_id=None, now=None):
    """Open times for one service on one day, with the next open day if there are none."""
    now = now or datetime.now()
    appts = db.all_appointments()
    slots = cal.find_slots(appts, service_id, date_str, now, stylist_id=stylist_id, exclude_id=exclude_id)
    nxt = None
    if not slots:
        n = cal.next_available(appts, service_id, date_str, now, stylist_id=stylist_id, exclude_id=exclude_id)
        if n:
            nxt = {"date": n["date"], "dateText": cal.fmt_date(n["date"])}
    return {
        "date": date_str,
        "dateText": cal.fmt_date(date_str),
        "closed": not cal.hours_for(date_str),
        "calendarOnline": db.settings()["calendarOnline"],
        "consultationRequired": bool(service(service_id).get("consultationRequired")),
        "slots": [{**s, "stylistName": stylist(s["stylistId"])["name"], "timeText": cal.fmt_time(s["start"])} for s in slots],
        "next": nxt,
    }


def create_appointment(customer_name, phone, service_id, stylist_id, date_str, start, source="staff",
                       call_id=None, notes="", now=None, customer_id=None, whatsapp=True):
    """Book an appointment at the current salon (see models.use_salon)."""
    now = now or datetime.now()
    if not db.settings()["calendarOnline"]:
        raise BookingError("CALENDAR_DOWN", "Booking calendar is unavailable")
    svc = service(service_id)
    if not svc or not stylist(stylist_id):
        raise BookingError("BAD_SERVICE")
    if not cal.is_slot_valid(db.all_appointments(), service_id, stylist_id, date_str, start, now):
        raise BookingError("SLOT_TAKEN", "That time is no longer available")
    at = db.now_iso()
    appt = {
        "id": db.next_id("A"), "salonId": salon()["id"], "customerId": customer_id, "whatsapp": whatsapp,
        "customerName": customer_name, "phone": db.norm_phone(phone),
        "serviceId": service_id, "stylistId": stylist_id, "date": date_str, "start": start,
        "duration": svc["duration"], "status": "booked", "source": source, "callId": call_id,
        "notes": notes or "", "createdAt": at, "updatedAt": at,
        "history": [{"at": at, "action": "booked", "by": source}],
    }
    db.insert_appointment(appt)
    return db.get_appointment(appt["id"])


def reschedule_appointment(appt_id, date_str, start, stylist_id, by, now=None):
    now = now or datetime.now()
    if not db.settings()["calendarOnline"]:
        raise BookingError("CALENDAR_DOWN")
    a = db.get_appointment(appt_id)
    if not a or a["status"] != "booked" or a["salonId"] != salon()["id"]:
        raise BookingError("NOT_FOUND")
    if not cal.is_slot_valid(db.all_appointments(), a["serviceId"], stylist_id, date_str, start, now, exclude_id=appt_id):
        raise BookingError("SLOT_TAKEN")
    entry = {"at": db.now_iso(), "action": "rescheduled", "by": by,
             "from": {"date": a["date"], "start": a["start"], "stylistId": a["stylistId"]}}
    return db.change_appointment(appt_id, {"date": date_str, "start": start, "stylistId": stylist_id}, entry,
                                 "appointment.rescheduled")


def cancel_appointment(appt_id, by):
    if not db.settings()["calendarOnline"]:
        raise BookingError("CALENDAR_DOWN")
    a = db.get_appointment(appt_id)
    if not a or a["status"] != "booked" or a["salonId"] != salon()["id"]:
        raise BookingError("NOT_FOUND")
    entry = {"at": db.now_iso(), "action": "cancelled", "by": by}
    return db.change_appointment(appt_id, {"status": "cancelled"}, entry, "appointment.cancelled")


def upcoming_by_phone(phone, now=None):
    now = now or datetime.now()
    p = db.norm_phone(phone)
    if not p:
        return []
    out = [a for a in db.all_appointments()
           if a["status"] == "booked" and a["phone"] and a["phone"][-10:] == p[-10:]
           and cal.to_datetime(a["date"], a["start"]) >= now]
    return sorted(out, key=lambda a: (a["date"], a["start"]))


def find_customer_by_phone(phone):
    p = db.norm_phone(phone)
    if not p:
        return None
    for a in reversed(db.all_appointments()):
        if a["phone"] and a["phone"][-10:] == p[-10:]:
            return {"name": a["customerName"], "phone": a["phone"]}
    return None


def build_customers(appointments, calls, followups, today):
    """Everyone who booked, called, chatted or wrote in, grouped by phone number."""
    people = {}

    def get(phone, name):
        key = str(phone)[-10:]
        c = people.setdefault(key, {
            "phone": key, "name": None, "appointments": 0, "visits": 0, "upcoming": 0, "cancelled": 0, "spend": 0,
            "lastVisit": None, "nextVisit": None, "firstSeen": None, "calls": 0, "lastCall": None,
            "openFollowups": 0, "_services": {}, "_stylists": {}, "sources": {},
        })
        if name and not c["name"]:
            c["name"] = name
        return c

    def seen(c, iso):
        if iso and (not c["firstSeen"] or iso < c["firstSeen"]):
            c["firstSeen"] = iso

    for a in sorted(appointments, key=lambda x: x["createdAt"], reverse=True):
        if not a["phone"]:
            continue
        c = get(a["phone"], a["customerName"])
        c["appointments"] += 1
        c["sources"][a["source"]] = c["sources"].get(a["source"], 0) + 1
        seen(c, a["createdAt"])
        if a["status"] == "cancelled":
            c["cancelled"] += 1
            continue
        svc = service(a["serviceId"])
        if a["date"] < today:
            c["visits"] += 1
            c["spend"] += (svc["price"].get("from") or 0) if svc else 0
            if not c["lastVisit"] or a["date"] > c["lastVisit"]:
                c["lastVisit"] = a["date"]
            c["_services"][a["serviceId"]] = c["_services"].get(a["serviceId"], 0) + 1
            c["_stylists"][a["stylistId"]] = c["_stylists"].get(a["stylistId"], 0) + 1
        else:
            c["upcoming"] += 1
            key = (a["date"], a["start"])
            if not c["nextVisit"] or key < c["nextVisit"]["_key"]:
                c["nextVisit"] = {"_key": key, "id": a["id"], "date": a["date"], "timeText": cal.fmt_time(a["start"]),
                                  "serviceName": svc["name"] if svc else a["serviceId"]}
    for call in calls:
        if not call["callerPhone"]:
            continue
        c = get(call["callerPhone"], call["callerName"])
        c["calls"] += 1
        seen(c, call["startedAt"])
        if not c["lastCall"] or call["startedAt"] > c["lastCall"]:
            c["lastCall"] = call["startedAt"]
    for f in followups:
        if not f["phone"]:
            continue
        c = get(f["phone"], f["callerName"])
        seen(c, f["createdAt"])
        if f["status"] == "open":
            c["openFollowups"] += 1

    def top(counts):
        return max(counts, key=counts.get) if counts else None

    out = []
    for c in people.values():
        svc = service(top(c.pop("_services")))
        st = stylist(top(c.pop("_stylists")))
        if c["nextVisit"]:
            c["nextVisit"].pop("_key")
        c["name"] = c["name"] or "Unknown caller"
        c["favoriteService"] = svc["name"] if svc else None
        c["favoriteStylist"] = st["name"] if st else None
        out.append(c)
    out.sort(key=lambda c: c["lastCall"] or c["lastVisit"] or "", reverse=True)
    return out


def policy_for(appt, now):
    """The change/cancel policy sentence for one appointment."""
    n, fee = salon()["policies"]["noticeHours"], salon()["policies"]["lateChangeFee"]
    hours_away = (cal.to_datetime(appt["date"], appt["start"]) - now).total_seconds() / 3600
    if hours_away < n:
        return (f"Just so you know, we ask for {n} hours' notice, and since this appointment is less than "
                f"{n} hours away, a ${fee} late-change fee may apply.")
    return f"Since it's more than {n} hours away, there's no fee to change it."
