"""The booking calendar of the current salon (see models.use_salon): dates, opening hours and availability rules.

Dates are local "YYYY-MM-DD" strings and times are minutes after midnight,
which keeps the calendar math simple. Availability respects opening hours,
each stylist's working days and skills, every service's length and the
cleanup buffer between clients. This is the single source of truth for
"can this exact slot be booked right now?", used by online booking, the
AI receptionist and the owner dashboard alike.

(To connect an external calendar such as Google Calendar later, this is
the module to extend: keep `is_slot_valid` and `find_slots` as the API.)
"""

from datetime import date as _date, datetime, timedelta

from backend.models import salon, service, stylist

WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]


# ---------------------------------------------------------------- dates

def ymd(d):
    return f"{d.year:04d}-{d.month:02d}-{d.day:02d}"


def parse_ymd(s):
    y, m, d = (int(x) for x in s.split("-"))
    return _date(y, m, d)


def add_days(s, n):
    return ymd(parse_ymd(s) + timedelta(days=n))


def dow(s):
    """Day of week with Sunday = 0 (matches salon()['hours'])."""
    return (parse_ymd(s).weekday() + 1) % 7


def now_dow(now):
    return (now.weekday() + 1) % 7


def hhmm_to_min(hhmm):
    h, m = (int(x) for x in hhmm.split(":"))
    return h * 60 + m


def now_minutes(now):
    return now.hour * 60 + now.minute


def fmt_time(minutes):
    """870 -> '2:30 PM'"""
    h, m = divmod(minutes, 60)
    return f"{h % 12 or 12}:{m:02d} {'PM' if h >= 12 else 'AM'}"


def fmt_hour(minutes):
    """540 -> '9 AM', 1110 -> '6:30 PM' (for opening hours)"""
    h, m = divmod(minutes, 60)
    ap = "PM" if h >= 12 else "AM"
    return f"{h % 12 or 12}:{m:02d} {ap}" if m else f"{h % 12 or 12} {ap}"


def fmt_date(s):
    """'Saturday, December 19'"""
    d = parse_ymd(s)
    return f"{WEEKDAYS[dow(s)]}, {MONTHS[d.month - 1]} {d.day}"


def fmt_date_short(s):
    """'Sat, Dec 19'"""
    d = parse_ymd(s)
    return f"{WEEKDAYS[dow(s)][:3]}, {MONTHS[d.month - 1][:3]} {d.day}"


def fmt_day(s, now):
    """'today', 'tomorrow', or 'Saturday, December 19'"""
    today = ymd(now)
    if s == today:
        return "today"
    if s == add_days(today, 1):
        return "tomorrow"
    return fmt_date(s)


def to_datetime(date_str, start_min):
    d = parse_ymd(date_str)
    return datetime(d.year, d.month, d.day) + timedelta(minutes=start_min)


# ---------------------------------------------------------------- availability

def hours_for(date_str):
    h = salon()["hours"].get(dow(date_str))
    return {"open": hhmm_to_min(h["open"]), "close": hhmm_to_min(h["close"])} if h else None


def today_has_time(now):
    """Is there still time to book something today?"""
    h = hours_for(ymd(now))
    return bool(h) and now_minutes(now) + salon()["sameDayLeadMinutes"] + 30 <= h["close"]


def is_open_now(now):
    h = hours_for(ymd(now))
    m = now_minutes(now)
    return bool(h) and h["open"] <= m < h["close"]


def stylists_for(service_id, date_str=None):
    return [st for st in salon()["stylists"]
            if service_id in st["services"] and (not date_str or dow(date_str) in st["days"])]


def overlaps(appointments, stylist_id, date_str, start, duration, exclude_id=None):
    buf = salon()["bufferMinutes"]
    for a in appointments:
        if (a["status"] == "booked" and a["stylistId"] == stylist_id and a["date"] == date_str
                and a["id"] != exclude_id
                and start < a["start"] + a["duration"] + buf
                and a["start"] < start + duration + buf):
            return True
    return False


def is_slot_valid(appointments, service_id, stylist_id, date_str, start, now, exclude_id=None):
    svc = service(service_id)
    st = stylist(stylist_id)
    h = hours_for(date_str)
    if not svc or not st or not h:
        return False
    if service_id not in st["services"] or dow(date_str) not in st["days"]:
        return False
    if start < h["open"] or start + svc["duration"] > h["close"]:
        return False
    today = ymd(now)
    if date_str < today:
        return False
    if date_str == today and start < now_minutes(now) + salon()["sameDayLeadMinutes"]:
        return False
    return not overlaps(appointments, stylist_id, date_str, start, svc["duration"], exclude_id)


def find_slots(appointments, service_id, date_str, now, stylist_id=None, after=None, before=None, exclude_id=None):
    """All open slots on one day, earliest first: [{stylistId, date, start}]."""
    svc = service(service_id)
    h = hours_for(date_str)
    if not svc or not h:
        return []
    people = [stylist(stylist_id)] if stylist_id else stylists_for(service_id, date_str)
    out = []
    for st in filter(None, people):
        t = h["open"]
        while t + svc["duration"] <= h["close"]:
            if (after is None or t >= after) and (before is None or t < before):
                if is_slot_valid(appointments, service_id, st["id"], date_str, t, now, exclude_id):
                    out.append({"stylistId": st["id"], "date": date_str, "start": t})
            t += salon()["slotIncrement"]
    order = [s["id"] for s in salon()["stylists"]]
    out.sort(key=lambda s: (s["start"], order.index(s["stylistId"])))
    return out


def pick_offers(slots, at=None, any_stylist=True):
    """At most two options to read out. With no stylist preference, offer two
    different stylists so the caller has a real choice."""
    if not slots:
        return []
    ordered = sorted(slots, key=lambda s: (abs(s["start"] - at), s["start"])) if at is not None else slots
    first = ordered[0]
    second = None
    if any_stylist:
        second = next((s for s in ordered if s["stylistId"] != first["stylistId"] and s["date"] == first["date"]), None)
    if not second:
        second = next((s for s in ordered if s["date"] == first["date"] and abs(s["start"] - first["start"]) >= 60), None)
    if not second:
        second = next((s for s in ordered if s is not first and s["start"] != first["start"]), None)
    return sorted([o for o in (first, second) if o], key=lambda s: (s["date"], s["start"]))


def next_available(appointments, service_id, date_str, now, stylist_id=None, exclude_id=None, days=21):
    """First day after date_str that has any opening (up to `days` ahead)."""
    for i in range(1, days + 1):
        d = add_days(date_str, i)
        slots = find_slots(appointments, service_id, d, now, stylist_id=stylist_id, exclude_id=exclude_id)
        if slots:
            return {"date": d, "slots": slots}
    return None


def weekly_hours_text():
    """'Monday 10 AM to 6 PM, Tuesday through Friday 9 AM to 7 PM, ...'"""
    groups = []
    for d in [1, 2, 3, 4, 5, 6, 0]:
        h = salon()["hours"].get(d)
        key = f"{h['open']}-{h['close']}" if h else "closed"
        if groups and groups[-1]["key"] == key:
            groups[-1]["days"].append(d)
        else:
            groups.append({"key": key, "days": [d], "h": h})
    parts = []
    for g in groups:
        first, last = WEEKDAYS[g["days"][0]], WEEKDAYS[g["days"][-1]]
        n = len(g["days"])
        label = first if n == 1 else f"{first} and {last}" if n == 2 else f"{first} through {last}"
        if not g["h"]:
            parts.append(f"closed on {label}")
        else:
            parts.append(f"{label} {fmt_hour(hhmm_to_min(g['h']['open']))} to {fmt_hour(hhmm_to_min(g['h']['close']))}")
    if len(parts) == 1:
        return parts[0]
    return f"{', '.join(parts[:-1])}, and {parts[-1]}"
