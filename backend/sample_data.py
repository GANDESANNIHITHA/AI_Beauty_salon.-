"""Sample data for the demo: accounts, seven salons and spas in Springfield, IL,
a week of upcoming bookings and three weeks of history for each.

Demo logins (change them in .env):
  * site admin      ADMIN_EMAIL / ADMIN_PASSWORD   (admin@applettek.com / admin-demo-2026)
  * Bella Salon     OWNER_EMAIL / OWNER_PASSWORD   (owner@bellasalon.com / bella-demo-2026)
  * other owners    owner@<salon>.com / DEMO_OWNER_PASSWORD (salon-demo-2026)
  * customer        sarah@example.com / DEMO_CUSTOMER_PASSWORD (customer-demo-2026)
"""

import os
import random
from datetime import datetime, timedelta, timezone

from backend import database as db
from backend.models import catalog_entry, salon, service, spoken_name, use_salon
from integrations import calendar as cal

H = lambda o, c: {"open": o, "close": c}  # noqa: E731

SALONS = [
    {
        "key": "bella", "owner": ("Isabella Moreno", "OWNER_EMAIL", "owner@bellasalon.com", "OWNER_PASSWORD", "bella-demo-2026"),
        "fields": {
            "name": "Bella Salon", "slug": "bella-salon", "phone": "(555) 010-2030", "whatsapp": "5550102030",
            "email": "hello@bellasalon.com", "address": "214 Maple Avenue", "city": "Springfield", "state": "IL", "zip": "62704",
            "lat": 39.7990, "lng": -89.6440,
            "landmark": "We're next to Maple Avenue Coffee, across the street from the public library.",
            "parking": "Free parking is available in the lot behind the salon; enter from Oak Street. There's also two-hour street parking on Maple Avenue.",
            "description": "A friendly neighborhood hair salon for cuts, color, balayage and special-occasion styling.",
            "image": "/assets/images/ig1.jpeg",
        },
        "hours": {0: None, 1: H("10:00", "18:00"), 2: H("09:00", "19:00"), 3: H("09:00", "19:00"), 4: H("09:00", "19:00"),
                  5: H("09:00", "19:00"), 6: H("09:00", "18:00")},
        "services": ["haircut", "mens", "kids", "blowout", "color", "highlights", "balayage", "updo", "consultation",
                     "keratin", "hair_spa"],
        "stylists": [
            ("maya", "Maya", "Senior Stylist", "#b28a52", [2, 3, 4, 5, 6], ["haircut", "blowout", "color", "highlights", "balayage", "updo", "consultation", "keratin"]),
            ("jordan", "Jordan", "Stylist", "#6f8f7a", [1, 2, 4, 5, 6], ["haircut", "mens", "kids", "blowout", "updo", "hair_spa"]),
            ("priya", "Priya", "Color Specialist", "#8a6fa8", [1, 3, 5, 6], ["color", "highlights", "balayage", "consultation", "blowout", "keratin"]),
            ("alex", "Alex", "Barber & Stylist", "#5f7fa6", [1, 2, 3, 4, 5], ["haircut", "mens", "kids", "hair_spa"]),
        ],
        "status": "approved", "twilio": True,
    },
    {
        "key": "serenity", "owner": ("Grace Holloway", None, "owner@serenityspa.com", None, None),
        "fields": {
            "name": "Serenity Day Spa", "phone": "(555) 010-4411", "whatsapp": "5550104411", "email": "relax@serenityspa.com",
            "address": "1180 Wabash Avenue", "city": "Springfield", "state": "IL", "zip": "62704", "lat": 39.7712, "lng": -89.6812,
            "landmark": "In the Wabash Commons plaza, next to the bookstore.", "parking": "Free parking right outside the spa.",
            "description": "A calm day spa for massages, facials, body treatments and couples' spa days.",
        },
        "hours": {0: H("11:00", "17:00"), 1: None, 2: H("10:00", "20:00"), 3: H("10:00", "20:00"), 4: H("10:00", "20:00"),
                  5: H("10:00", "20:00"), 6: H("09:00", "19:00")},
        "services": ["swedish_massage", "deep_tissue", "hot_stone", "aromatherapy", "couples_massage", "body_scrub",
                     "spa_package", "facial", "hydrafacial", "anti_aging_facial"],
        "stylists": [
            ("ser-lena", "Lena", "Massage Therapist", "#6f8f7a", [0, 2, 3, 4, 6], ["swedish_massage", "deep_tissue", "hot_stone", "aromatherapy", "couples_massage", "spa_package"]),
            ("ser-marco", "Marco", "Massage Therapist", "#5f7fa6", [2, 4, 5, 6], ["swedish_massage", "deep_tissue", "hot_stone", "couples_massage", "body_scrub"]),
            ("ser-ana", "Ana", "Esthetician", "#b28a52", [0, 3, 4, 5, 6], ["facial", "hydrafacial", "anti_aging_facial", "body_scrub", "spa_package"]),
        ],
        "status": "approved",
    },
    {
        "key": "glow", "owner": ("Nadia Rahman", None, "owner@glowstudio.com", None, None),
        "fields": {
            "name": "Glow Skin & Beauty Studio", "phone": "(555) 010-7720", "whatsapp": "5550107720", "email": "hi@glowstudio.com",
            "address": "305 E Adams Street", "city": "Springfield", "state": "IL", "zip": "62701", "lat": 39.8015, "lng": -89.6470,
            "landmark": "Downtown, half a block from the Old State Capitol.", "parking": "Metered street parking and the Adams Street garage.",
            "description": "Facials, peels, lashes, brows, waxing and makeup from licensed estheticians.",
        },
        "hours": {0: None, 1: H("10:00", "18:00"), 2: H("10:00", "19:00"), 3: H("10:00", "19:00"), 4: H("10:00", "20:00"),
                  5: H("10:00", "20:00"), 6: H("09:00", "17:00")},
        "services": ["facial", "hydrafacial", "acne_facial", "anti_aging_facial", "chemical_peel", "makeup", "waxing",
                     "threading", "lash_extensions", "lash_lift"],
        "stylists": [
            ("glow-nadia", "Nadia", "Lead Esthetician", "#8a6fa8", [1, 2, 3, 4, 5], ["facial", "hydrafacial", "acne_facial", "anti_aging_facial", "chemical_peel"]),
            ("glow-kim", "Kim", "Lash & Brow Artist", "#b28a52", [2, 3, 4, 5, 6], ["lash_extensions", "lash_lift", "threading", "waxing"]),
            ("glow-tess", "Tess", "Makeup Artist", "#6f8f7a", [1, 4, 5, 6], ["makeup", "waxing", "threading", "facial"]),
        ],
        "status": "approved",
    },
    {
        "key": "polished", "owner": ("Linh Tran", None, "owner@polishednails.com", None, None),
        "fields": {
            "name": "Polished Nail Lounge", "phone": "(555) 010-3388", "whatsapp": "5550103388", "email": "book@polishednails.com",
            "address": "2900 S 6th Street", "city": "Springfield", "state": "IL", "zip": "62703", "lat": 39.7598, "lng": -89.6505,
            "landmark": "In the Southtown shopping center, beside the pharmacy.", "parking": "Large free lot in front.",
            "description": "Manicures, pedicures, gel and nail art in a bright, relaxing lounge.",
        },
        "hours": {0: H("11:00", "17:00"), 1: H("09:30", "19:30"), 2: H("09:30", "19:30"), 3: H("09:30", "19:30"),
                  4: H("09:30", "19:30"), 5: H("09:30", "19:30"), 6: H("09:00", "18:00")},
        "services": ["manicure", "pedicure", "gel_nails", "nail_art", "waxing"],
        "stylists": [
            ("pol-linh", "Linh", "Nail Technician", "#b28a52", [1, 2, 3, 5, 6], ["manicure", "pedicure", "gel_nails", "nail_art"]),
            ("pol-rosa", "Rosa", "Nail Technician", "#8a6fa8", [0, 2, 3, 4, 6], ["manicure", "pedicure", "gel_nails", "waxing"]),
        ],
        "status": "approved",
    },
    {
        "key": "gents", "owner": ("Marcus Bell", None, "owner@gentsbarber.com", None, None),
        "fields": {
            "name": "The Gentlemen's Barber Co.", "phone": "(555) 010-9090", "whatsapp": "5550109090", "email": "shop@gentsbarber.com",
            "address": "127 N 5th Street", "city": "Springfield", "state": "IL", "zip": "62701", "lat": 39.8030, "lng": -89.6480,
            "landmark": "Downtown, across from the Lincoln Library.", "parking": "Street parking on 5th Street.",
            "description": "Classic cuts, fades, beard trims and hot towel shaves.",
        },
        "hours": {0: None, 1: None, 2: H("09:00", "19:00"), 3: H("09:00", "19:00"), 4: H("09:00", "19:00"),
                  5: H("09:00", "19:00"), 6: H("08:00", "16:00")},
        "services": ["mens", "kids", "beard_trim", "hot_towel_shave"],
        "stylists": [
            ("gen-marcus", "Marcus", "Master Barber", "#5f7fa6", [2, 3, 4, 5, 6], ["mens", "kids", "beard_trim", "hot_towel_shave"]),
            ("gen-dre", "Dre", "Barber", "#6f8f7a", [2, 4, 5, 6], ["mens", "kids", "beard_trim"]),
        ],
        "status": "approved",
    },
    {
        "key": "radiance", "owner": ("Priyanka Shah", None, "owner@radiancebridal.com", None, None),
        "fields": {
            "name": "Radiance Bridal & Events", "phone": "(555) 010-6262", "whatsapp": "5550106262", "email": "events@radiancebridal.com",
            "address": "4200 Wabash Avenue, Suite 6", "city": "Springfield", "state": "IL", "zip": "62711", "lat": 39.7660, "lng": -89.7170,
            "landmark": "West side, in the Parkway Pointe center.", "parking": "Free parking in the center's lot.",
            "description": "Bridal hair and makeup, party glam, henna and on-location event styling.",
        },
        "hours": {0: H("10:00", "16:00"), 1: None, 2: None, 3: H("11:00", "19:00"), 4: H("11:00", "19:00"),
                  5: H("10:00", "20:00"), 6: H("08:00", "18:00")},
        "services": ["bridal_makeup", "event_makeup", "updo", "mehndi", "makeup", "lash_lift"],
        "stylists": [
            ("rad-priyanka", "Priyanka", "Bridal Artist", "#b28a52", [0, 3, 5, 6], ["bridal_makeup", "event_makeup", "updo", "makeup"]),
            ("rad-zara", "Zara", "Henna & Makeup Artist", "#8a6fa8", [0, 4, 5, 6], ["mehndi", "event_makeup", "makeup", "lash_lift"]),
        ],
        "status": "approved",
    },
    {
        "key": "lotus", "owner": ("Dev Patel", None, "owner@lotuswellness.com", None, None),
        "fields": {
            "name": "Lotus Wellness Spa", "phone": "(555) 010-5151", "whatsapp": "5550105151", "email": "care@lotuswellness.com",
            "address": "3100 Chatham Road", "city": "Springfield", "state": "IL", "zip": "62704", "lat": 39.7735, "lng": -89.6990,
            "landmark": "Behind the Chatham Road farmers market.", "parking": "Free parking in front.",
            "description": "Ayurvedic massages, aromatherapy, hair spa and wellness packages.",
        },
        "hours": {0: None, 1: H("10:00", "19:00"), 2: H("10:00", "19:00"), 3: H("10:00", "19:00"), 4: H("10:00", "19:00"),
                  5: H("10:00", "19:00"), 6: H("10:00", "17:00")},
        "services": ["aromatherapy", "swedish_massage", "hair_spa", "body_scrub", "facial"],
        "stylists": [
            ("lot-dev", "Dev", "Ayurvedic Therapist", "#6f8f7a", [1, 2, 3, 4, 5, 6], ["aromatherapy", "swedish_massage", "body_scrub", "hair_spa"]),
        ],
        "status": "pending",  # waiting for the site admin to approve it
    },
]

CUSTOMERS = [
    ("Sarah Lee", "5552014477"), ("Olivia Brown", "5552310044"), ("Emma Wilson", "5552310187"),
    ("Ava Martinez", "5552310922"), ("Liam Johnson", "5552310311"), ("Chloe Davis", "5552310650"),
    ("Grace Lee", "5552310733"), ("Noah Garcia", "5552310819"), ("Mia Thompson", "5552310276"),
    ("Hannah Scott", "5552310508"), ("Ethan Wright", "5552310962"), ("Lucas Hill", "5552310134"),
    ("Isla Adams", "5552310271"), ("Sophia King", "5552310588"), ("Ella Young", "5552310742"),
    ("Jack Allen", "5552310826"), ("Nora Patel", "5552311090"), ("Ruby Evans", "5552311145"),
    ("Leo Brooks", "5552311218"), ("Maya Cohen", "5552311367"), ("Owen Price", "5552311402"),
    ("Aria Nguyen", "5552311556"), ("Caleb Ross", "5552311613"), ("Layla Reed", "5552311789"),
]
MEN = {"Liam Johnson", "Noah Garcia", "Ethan Wright", "Lucas Hill", "Jack Allen", "Leo Brooks", "Owen Price", "Caleb Ross"}
MEN_ONLY = {"mens", "beard_trim", "hot_towel_shave"}
ANYONE = {"haircut", "kids", "hair_spa", "swedish_massage", "deep_tissue", "hot_stone", "aromatherapy", "couples_massage",
          "body_scrub", "spa_package", "facial", "hydrafacial", "acne_facial", "manicure", "pedicure"}

FOLLOWUP_CALLS = [
    ("complaint", "Complaint about a color result", "My highlights came out brassier than I wanted.",
     "Caller unhappy with highlights from last week; wants a toner appointment at no charge. Asked for a call back from the owner."),
    ("group_booking", "Bridal party: 5 people", "I need hair for a bridal party of five in June.",
     "Bridal party of 5 on June 6. Services: updos and blowouts. Wants a quote and a trial date."),
    ("price_exception", "Asked for a student discount", "Do you have a student discount on haircuts?",
     "Student asked for a discount on a haircut. No discount is listed; needs an owner decision."),
]


def _iso(local_dt):
    return local_dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _upcoming_weekday(weekday, now):
    """Next date with the given weekday (Sunday = 0) that still has bookable time."""
    diff = (weekday - cal.now_dow(now) + 7) % 7
    if diff == 0 and not cal.today_has_time(now):
        diff = 7
    return cal.add_days(cal.ymd(now), diff)


def _customers_for(service_id):
    if service_id in MEN_ONLY:
        return [c for c in CUSTOMERS if c[0] in MEN]
    if service_id in ANYONE:
        return CUSTOMERS
    return [c for c in CUSTOMERS if c[0] not in MEN]


def _message(svc, st, date_str, start):
    s = salon()
    return (f"✅ Booking confirmed at {s['name']}\n{svc['name']} with {st['name']}\n"
            f"{cal.fmt_date(date_str)} at {cal.fmt_time(start)}\n{s['address']}, {s['city']}")


# ---------------------------------------------------------------- entry point

def seed(now):
    admin_email = os.environ.get("ADMIN_EMAIL") or "admin@applettek.com"
    admin_pw = os.environ.get("ADMIN_PASSWORD") or "admin-demo-2026"
    owner_pw = os.environ.get("DEMO_OWNER_PASSWORD") or "salon-demo-2026"
    customer_pw = os.environ.get("DEMO_CUSTOMER_PASSWORD") or "customer-demo-2026"

    db.create_user("admin", "Site Admin", admin_email, admin_pw)
    sarah = db.create_user("customer", "Sarah Lee", "sarah@example.com", customer_pw, phone="5552014477")

    for i, spec in enumerate(SALONS):
        name, email_env, email_default, pw_env, pw_default = spec["owner"]
        email = (os.environ.get(email_env) if email_env else None) or email_default
        pw = (os.environ.get(pw_env) if pw_env else None) or pw_default or owner_pw
        owner = db.create_user("owner", name, email, pw, phone=spec["fields"]["whatsapp"])
        fields = dict(spec["fields"])
        fields["createdAt"] = _iso(now - timedelta(days=120 - i * 9 if spec["status"] == "approved" else 1))
        if spec.get("twilio"):
            fields["twilioNumber"] = os.environ.get("TWILIO_PHONE_NUMBER") or ""
        s = db.create_salon(
            owner["id"], fields, hours=spec["hours"], status=spec["status"],
            seed_services=[catalog_entry(k) for k in spec["services"]],
            seed_stylists=[{"id": sid, "name": n, "title": t, "color": c, "days": d, "services": sv}
                           for sid, n, t, c, d, sv in spec["stylists"]],
        )
        use_salon(s)
        if spec["status"] != "approved":
            continue
        if spec["key"] == "bella":
            upcoming = _bella_upcoming(now)
            past = _history(now, random.Random(20261213), "", followups=True)
        else:
            rnd = random.Random(1000 + s["id"])
            upcoming = _random_upcoming(now, rnd, f"{s['id']}-")
            past = _history(now, rnd, f"{s['id']}-", followups=False, density=0.45)
        _save(s["id"], upcoming, past)

    db.link_appointments_to_customer(sarah["id"], sarah["phone"])
    use_salon(None)


def _save(salon_id, upcoming, past):
    for a in upcoming + past["appointments"]:
        a["salonId"] = salon_id
        db.insert_appointment(a, emit_event=False)
    with db._lock:
        conn = db._conn
        for c in past["calls"]:
            conn.execute("""INSERT INTO calls(id, salon_id, caller_phone, caller_name, channel, external_id, greeting_mode, status,
                            outcome, summary, actions_json, engine, started_at, ended_at, seed)
                            VALUES (?,?,?,?,?,NULL,?,?,?,?,?,'rules',?,?,1)""",
                         (c["id"], salon_id, c["callerPhone"], c["callerName"], c["channel"], c["greetingMode"], c["status"],
                          c["outcome"], c["summary"], db.json.dumps(c["actions"]), c["startedAt"], c["endedAt"]))
            for t in c["transcript"]:
                conn.execute("INSERT INTO call_turns VALUES (?,?,?,?)", (c["id"], t["from"], t["text"], t["at"]))
        for f in past["followups"]:
            conn.execute("""INSERT INTO followups(id, salon_id, type, title, summary, caller_name, phone, details_json, call_id,
                            status, created_at, resolved_at, seed) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)""",
                         (f["id"], salon_id, f["type"], f["title"], f["summary"], f["callerName"], f["phone"], "{}",
                          f["callId"], f["status"], f["createdAt"], f["resolvedAt"]))
        for m in past["sms"]:
            conn.execute("""INSERT INTO sms(id, salon_id, channel, audience, to_phone, body, kind, status, provider, appointment_id, created_at)
                            VALUES (?,?,'whatsapp','customer',?,?,?,'simulated','simulated',?,?)""",
                         (m["id"], salon_id, m["to"], m["body"], m["kind"], m["appointmentId"], m["createdAt"]))
        for n in past.get("notifications", []):
            conn.execute("INSERT INTO notifications(salon_id, type, title, body, link, created_at, read_at) VALUES (?,?,?,?,?,?,?)",
                         (salon_id, n["type"], n["title"], n["body"], n["link"], n["createdAt"], n["createdAt"]))
        conn.commit()


# ---------------------------------------------------------------- upcoming bookings

def _bella_upcoming(now):
    """A realistic week at Bella Salon. The coming Saturday is set up so that
    'a haircut Saturday after 2' offers 2:30 PM with Maya or 4:00 PM with Jordan."""
    sat, wed, thu, fri, tue = (_upcoming_weekday(d, now) for d in (6, 3, 4, 5, 2))
    rows = [
        (sat, "maya", "haircut", "09:00", "Olivia Brown", "5552310044"),
        (sat, "maya", "highlights", "10:00", "Emma Wilson", "5552310187"),
        (sat, "maya", "color", "12:30", "Ava Martinez", "5552310922"),
        (sat, "jordan", "mens", "10:00", "Liam Johnson", "5552310311"),
        (sat, "jordan", "blowout", "11:00", "Chloe Davis", "5552310650"),
        (sat, "jordan", "blowout", "14:00", "Grace Lee", "5552310733"),
        (sat, "jordan", "haircut", "15:00", "Noah Garcia", "5552310819"),
        (sat, "priya", "balayage", "09:30", "Mia Thompson", "5552310276"),
        (sat, "priya", "color", "14:00", "Zoe Clark", "5552310455"),
        (tue, "maya", "color", "10:00", "Hannah Scott", "5552310508"),
        (tue, "jordan", "haircut", "13:00", "Ethan Wright", "5552310962"),
        (tue, "alex", "mens", "09:30", "Lucas Hill", "5552310134"),
        (wed, "priya", "color", "11:00", "Sarah Lee", "5552014477"),  # returning client used in demos
        (wed, "maya", "blowout", "15:00", "Isla Adams", "5552310271"),
        (wed, "alex", "kids", "16:00", "Ben Turner", "5552310399"),
        (thu, "jordan", "updo", "17:00", "Lily Baker", "5552310640"),
        (thu, "maya", "haircut", "12:00", "Sophia King", "5552310588"),
        (fri, "priya", "highlights", "10:00", "Ella Young", "5552310742"),
        (fri, "alex", "haircut", "14:30", "Jack Allen", "5552310826"),
    ]
    out = []
    for i, (d, st, svc, time, name, phone) in enumerate(rows):
        created = _iso(now - timedelta(days=1 + i % 7, hours=i % 5))
        out.append(_appt(f"A{100 + i}", name, phone, svc, st, d, cal.hhmm_to_min(time), "staff", created))
    return out


def _random_upcoming(now, rnd, prefix):
    out, n = [], 0
    for back in range(0, 8):
        d = cal.add_days(cal.ymd(now), back)
        if not cal.hours_for(d):
            continue
        for st in [x for x in salon()["stylists"] if cal.dow(d) in x["days"]]:
            for _ in range(rnd.randrange(1, 4)):
                svc_id = rnd.choice(st["services"])
                slots = [x for x in cal.find_slots(out, svc_id, d, now, stylist_id=st["id"])]
                if not slots:
                    continue
                slot = rnd.choice(slots)
                name, phone = rnd.choice(_customers_for(svc_id))
                created = _iso(now - timedelta(days=1 + rnd.randrange(6), hours=rnd.randrange(8)))
                source = rnd.choice(["website", "website", "ai-receptionist", "staff"])
                n += 1
                out.append(_appt(f"A{prefix}{n:03d}", name, phone, svc_id, st["id"], d, slot["start"], source, created, seed=True))
    return out


def _appt(appt_id, name, phone, svc_id, stylist_id, date_str, start, source, created, status="booked", seed=False):
    return {
        "id": appt_id, "customerName": name, "phone": phone, "serviceId": svc_id, "stylistId": stylist_id,
        "date": date_str, "start": start, "duration": service(svc_id)["duration"], "status": status,
        "source": source, "callId": None, "notes": "", "createdAt": created, "updatedAt": created,
        "history": [{"at": created, "action": "booked", "by": source}], "seed": seed,
    }


# ---------------------------------------------------------------- the last three weeks

def _info_calls():
    s = salon()
    first = next((x for x in s["services"] if not x["price"].get("free")), s["services"][0])
    from backend.models import price_text
    return [
        ("What time do you close tonight?", f"Our hours are {cal.weekly_hours_text()}. Is there anything else I can help with?",
         "Answered questions about hours"),
        ("Where can I park?", s["parking"] or "There's parking nearby.", "Answered questions about parking"),
        (f"How much is a {spoken_name(first)}?", f"A {spoken_name(first)} {price_text(first)}.", "Answered questions about prices"),
        ("Do you take walk-ins?", s["policies"]["walkIn"], "Answered questions about walk-ins"),
    ]


def _history(now, rnd, prefix, followups=False, density=0.62):
    """Visits, calls and chats from the last three weeks, so each dashboard's
    history, customers and analytics have something to show."""
    s = salon()
    today = cal.ymd(now)
    appointments, calls, follow, sms, notes = [], [], [], [], []
    counter = {"a": 1, "c": 1}
    info_calls = _info_calls()

    def local(date_str, minutes):
        return cal.to_datetime(date_str, minutes)

    def next_call_id():
        cid = f"C{prefix}0{counter['c']:03d}" if prefix else f"C0{counter['c']:03d}"
        counter["c"] += 1
        return cid

    greeting = f"Thanks for calling {s['name']}. How can I help?"
    for back in range(21, 0, -1):
        d = cal.add_days(today, -back)
        h = cal.hours_for(d)
        if not h:
            continue
        for st in [x for x in s["stylists"] if cal.dow(d) in x["days"]]:
            t = h["open"] + 30 * rnd.randrange(3)
            while True:
                svc = service(rnd.choice([x for x in st["services"] if x != "consultation"]))
                if t + svc["duration"] > h["close"]:
                    break
                if rnd.random() < density:
                    name, phone = rnd.choice(_customers_for(svc["id"]))
                    r = rnd.random()
                    source = "ai-receptionist" if r < 0.42 else "website" if r < 0.62 else "staff"
                    booked_local = local(cal.add_days(d, -1 - rnd.randrange(5)), 9 * 60 + rnd.randrange(600))
                    booked_at = _iso(booked_local)
                    cancelled = rnd.random() < 0.08
                    appt_id = f"A{prefix}0{counter['a']:03d}" if prefix else f"A0{counter['a']:03d}"
                    counter["a"] += 1
                    when_short = f"{cal.fmt_date_short(d)} {cal.fmt_time(t)}"
                    call_id = None
                    if source == "ai-receptionist":
                        call_id = next_call_id()
                        when = f"{cal.fmt_date(d)} at {cal.fmt_time(t)}"
                        text = f"Booked {name}: {svc['name']} with {st['name']}, {when_short}"
                        calls.append({
                            "id": call_id, "callerPhone": phone, "callerName": name,
                            "channel": "phone" if rnd.random() < 0.7 else "chat",
                            "greetingMode": "busy" if rnd.random() < 0.5 else "after_hours", "status": "completed",
                            "outcome": "booked", "summary": text,
                            "actions": [{"type": "booked", "text": text, "at": booked_at, "appointmentId": appt_id}],
                            "transcript": [
                                {"from": "ai", "text": greeting, "at": booked_at},
                                {"from": "caller", "text": f"Can I book a {spoken_name(svc)} with {st['name']}?", "at": booked_at},
                                {"from": "ai", "text": f"I have {when} with {st['name']}. Would you like that?", "at": booked_at},
                                {"from": "caller", "text": "Yes please.", "at": booked_at},
                                {"from": "ai", "text": f"You're booked for {spoken_name(svc)} on {when} with {st['name']}. I'll send the confirmation to you on WhatsApp.", "at": booked_at},
                            ],
                            "startedAt": booked_at,
                            "endedAt": _iso(booked_local + timedelta(seconds=90 + rnd.randrange(150))),
                        })
                    history = [{"at": booked_at, "action": "booked", "by": source}]
                    if cancelled:
                        history.append({"at": _iso(local(cal.add_days(d, -1), 11 * 60)), "action": "cancelled",
                                        "by": "ai-receptionist" if rnd.random() < 0.5 else "staff"})
                    appointments.append({
                        "id": appt_id, "customerName": name, "phone": phone, "serviceId": svc["id"],
                        "stylistId": st["id"], "date": d, "start": t, "duration": svc["duration"],
                        "status": "cancelled" if cancelled else "booked", "source": source, "callId": call_id,
                        "notes": "", "createdAt": booked_at, "updatedAt": history[-1]["at"], "history": history, "seed": True,
                    })
                    if source != "staff":
                        sms.append({"id": f"S{prefix}0{len(sms) + 1:03d}", "to": phone, "kind": "booked", "appointmentId": appt_id,
                                    "createdAt": booked_at, "body": _message(svc, st, d, t)})
                        notes.append({"type": "booking", "title": f"New booking: {name}",
                                      "body": f"{svc['name']} with {st['name']}, {when_short}",
                                      "link": f"#appointments?date={d}", "createdAt": booked_at})
                t += svc["duration"] + s["bufferMinutes"] + 30 * rnd.randrange(3)

        for _ in range(rnd.randrange(3)):
            question, answer, summary = rnd.choice(info_calls)
            started_local = local(d, 8 * 60 + rnd.randrange(720))
            started = _iso(started_local)
            known = rnd.choice(CUSTOMERS) if rnd.random() < 0.5 else None
            calls.append({
                "id": next_call_id(), "callerPhone": known[1] if known else f"55539{10000 + rnd.randrange(89999)}",
                "callerName": known[0] if known else None, "channel": "phone" if rnd.random() < 0.75 else "chat",
                "greetingMode": "busy", "status": "completed", "outcome": "answered questions", "summary": summary,
                "actions": [],
                "transcript": [
                    {"from": "ai", "text": greeting, "at": started},
                    {"from": "caller", "text": question, "at": started},
                    {"from": "ai", "text": answer, "at": started},
                    {"from": "caller", "text": "That's all, thanks.", "at": started},
                ],
                "startedAt": started, "endedAt": _iso(started_local + timedelta(seconds=70)),
            })

    if followups:
        for i, (ftype, title, said, summary) in enumerate(FOLLOWUP_CALLS):
            name, phone = CUSTOMERS[16 + i]
            started_local = local(cal.add_days(today, -(1 + i * 2)), 13 * 60 + i * 47)
            started = _iso(started_local)
            call_id = next_call_id()
            calls.append({
                "id": call_id, "callerPhone": phone, "callerName": name, "channel": "phone", "greetingMode": "busy",
                "status": "completed", "outcome": "followup", "summary": f"Passed to the team: {summary}",
                "actions": [{"type": "followup", "text": f"Passed to the team: {summary}", "at": started}],
                "transcript": [
                    {"from": "ai", "text": greeting, "at": started},
                    {"from": "caller", "text": said, "at": started},
                    {"from": "ai", "text": "I'll pass this to the team with a summary, and someone will call you back as soon as they're free.", "at": started},
                ],
                "startedAt": started, "endedAt": _iso(started_local + timedelta(seconds=150)),
            })
            done = i == 2
            follow.append({
                "id": f"F0{i + 1:03d}", "type": ftype, "title": title, "summary": summary, "callerName": name,
                "phone": phone, "callId": call_id, "status": "done" if done else "open", "createdAt": started,
                "resolvedAt": _iso(started_local + timedelta(hours=3)) if done else None,
            })

    calls.sort(key=lambda c: c["startedAt"])
    notes.sort(key=lambda n: n["createdAt"])
    return {"appointments": appointments, "calls": calls, "followups": follow, "sms": sms, "notifications": notes[-25:]}
