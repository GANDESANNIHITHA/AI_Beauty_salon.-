"""Data models for the salon booking platform.

* PLATFORM / CATEGORIES / CATALOG: the platform's name and the menu of
  services salons can offer (hair, facials, spa and massage, nails, makeup,
  bridal and events, barbering). A salon picks services from the catalog and
  sets its own prices; it can also add its own custom services.
* The "current salon": every booking, availability check and receptionist
  conversation runs for one salon. `use_salon()` sets it and `salon()` reads
  it, so the booking rules and the AI receptionist don't need a salon
  argument threaded through every function.
* The database schema and the converters from rows to API records
  (camelCase, matching the JSON the frontend uses).
"""

import contextvars
import json

PLATFORM = {
    "name": "Applettek Beauty",
    "tagline": "Salons, spas and beauty pros near you. Book online, chat or call, any time.",
    "currency": "$",
}

CATEGORIES = [
    {"id": "hair", "name": "Hair", "icon": "✂"},
    {"id": "skin", "name": "Facials & Skin", "icon": "✿"},
    {"id": "spa", "name": "Spa & Massage", "icon": "♨"},
    {"id": "nails", "name": "Nails", "icon": "✦"},
    {"id": "beauty", "name": "Makeup & Beauty", "icon": "◈"},
    {"id": "events", "name": "Bridal & Events", "icon": "❀"},
    {"id": "barber", "name": "Barber & Grooming", "icon": "✧"},
]
CATEGORY_NAMES = {c["id"]: c["name"] for c in CATEGORIES}

# key: name, category, minutes, price {from, to?, free?}, description, extras
CATALOG = {
    # hair
    "haircut": ("Haircut", "hair", 45, {"from": 45}, "A tailored cut with consultation, wash and style."),
    "kids": ("Kids' Cut", "hair", 30, {"from": 25}, "A quick, friendly cut for younger clients.", {"note": "for ages 12 and under"}),
    "blowout": ("Blowout", "hair", 45, {"from": 40}, "Wash and a smooth, bouncy blow-dry that lasts for days."),
    "color": ("Single-Process Color", "hair", 90, {"from": 85}, "All-over color or root touch-up, including gray coverage.", {"short": "color"}),
    "highlights": ("Highlights", "hair", 120, {"from": 120}, "Foil highlights or lowlights for brightness and dimension."),
    "balayage": ("Balayage", "hair", 180, {"from": 180, "to": 300}, "Hand-painted, natural-looking color that grows out softly.",
                 {"note": "depending on hair length and thickness", "consultationRequired": True}),
    "keratin": ("Keratin Smoothing Treatment", "hair", 150, {"from": 200}, "Smooths frizz and cuts styling time for up to three months.", {"short": "keratin treatment"}),
    "hair_spa": ("Hair Spa Treatment", "hair", 60, {"from": 55}, "Deep-conditioning mask, scalp massage and steam for healthy hair.", {"short": "hair spa"}),
    "consultation": ("Color Consultation", "hair", 15, {"free": True}, "A free 15-minute chat to plan your color and get an exact quote.", {"short": "consultation"}),
    # skin
    "facial": ("Classic Facial", "skin", 60, {"from": 75}, "Cleanse, exfoliate, extractions, mask and massage for glowing skin.", {"short": "facial"}),
    "hydrafacial": ("HydraFacial", "skin", 60, {"from": 150}, "Deep cleanse and hydration with instant, no-downtime results."),
    "anti_aging_facial": ("Anti-Aging Facial", "skin", 75, {"from": 120}, "Firming and brightening treatment for fine lines and dull skin.", {"short": "anti-aging facial"}),
    "acne_facial": ("Acne Clarifying Facial", "skin", 60, {"from": 90}, "Calms breakouts and clears congested pores.", {"short": "acne facial"}),
    "chemical_peel": ("Chemical Peel", "skin", 45, {"from": 110}, "Resurfaces skin to fade marks and even out tone.", {"short": "chemical peel"}),
    # spa & massage
    "swedish_massage": ("Swedish Massage", "spa", 60, {"from": 90}, "Long, flowing strokes to relax the whole body.", {"short": "Swedish massage"}),
    "deep_tissue": ("Deep Tissue Massage", "spa", 60, {"from": 105}, "Firm pressure that works out knots and muscle tension.", {"short": "deep tissue massage"}),
    "hot_stone": ("Hot Stone Massage", "spa", 75, {"from": 125}, "Warm basalt stones melt away tension.", {"short": "hot stone massage"}),
    "aromatherapy": ("Aromatherapy Massage", "spa", 60, {"from": 95}, "Relaxing massage with essential oils chosen for you.", {"short": "aromatherapy massage"}),
    "couples_massage": ("Couples Massage", "spa", 60, {"from": 190}, "Side-by-side massages for two in a private room.", {"short": "couples massage"}),
    "body_scrub": ("Body Scrub & Wrap", "spa", 60, {"from": 95}, "Exfoliating scrub and hydrating wrap for soft, smooth skin.", {"short": "body scrub"}),
    "spa_package": ("Half-Day Spa Package", "spa", 180, {"from": 260}, "Massage, facial and body scrub with time to relax in between.", {"short": "spa package"}),
    # nails
    "manicure": ("Manicure", "nails", 30, {"from": 25}, "Shape, cuticle care, hand massage and polish."),
    "pedicure": ("Pedicure", "nails", 45, {"from": 40}, "Soak, scrub, nail care, massage and polish."),
    "gel_nails": ("Gel Manicure", "nails", 45, {"from": 40}, "Chip-free shine that lasts two to three weeks.", {"short": "gel manicure"}),
    "nail_art": ("Nail Extensions & Art", "nails", 75, {"from": 60}, "Acrylic or gel extensions with custom designs.", {"short": "nail extensions"}),
    # makeup & beauty
    "makeup": ("Makeup Application", "beauty", 45, {"from": 65}, "Polished makeup for a night out, photos or an interview.", {"short": "makeup"}),
    "waxing": ("Waxing", "beauty", 30, {"from": 20, "to": 80}, "Brows, face, arms, legs or bikini.", {"note": "depending on the area"}),
    "threading": ("Eyebrow Threading", "beauty", 15, {"from": 15}, "Precise brow shaping with thread.", {"short": "threading"}),
    "lash_extensions": ("Lash Extensions", "beauty", 120, {"from": 150}, "Classic or volume lashes, applied one by one.", {"short": "lash extensions"}),
    "lash_lift": ("Lash Lift & Tint", "beauty", 60, {"from": 75}, "Curled, darker natural lashes for six to eight weeks.", {"short": "lash lift"}),
    # bridal & events
    "bridal_makeup": ("Bridal Makeup & Hair", "events", 150, {"from": 250}, "Your wedding-day look, including a trial on request.", {"short": "bridal makeup"}),
    "event_makeup": ("Party & Event Makeup", "events", 60, {"from": 85}, "Glam for parties, galas, proms and photoshoots.", {"short": "event makeup"}),
    "updo": ("Updo / Special Occasion Style", "events", 60, {"from": 75}, "Elegant styling for weddings, proms and events.", {"short": "updo"}),
    "mehndi": ("Henna / Mehndi", "events", 60, {"from": 50, "to": 250}, "Traditional henna designs for hands and feet.", {"note": "depending on the design", "short": "henna"}),
    # barber
    "mens": ("Men's Cut", "barber", 30, {"from": 30}, "Clipper or scissor cut, finished with a neat style."),
    "beard_trim": ("Beard Trim & Shape", "barber", 20, {"from": 18}, "Clean lines and a shaped beard.", {"short": "beard trim"}),
    "hot_towel_shave": ("Hot Towel Shave", "barber", 30, {"from": 35}, "Classic straight-razor shave with hot towels.", {"short": "hot towel shave"}),
}


def catalog_entry(key):
    c = CATALOG.get(key)
    if not c:
        return None
    name, category, duration, price, description = c[:5]
    extra = c[5] if len(c) > 5 else {}
    return {"id": key, "name": name, "category": category, "duration": duration, "price": dict(price),
            "description": description, **extra}


def catalog():
    return [catalog_entry(k) for k in CATALOG]


# ---------------------------------------------------------------- the current salon

_current = contextvars.ContextVar("current_salon", default=None)


def use_salon(s):
    """Make `s` (a salon dict from database.load_salon) the salon everything works for."""
    _current.set(s)
    return s


def salon():
    s = _current.get()
    if s is None:
        raise RuntimeError("No salon selected")
    return s


def has_salon():
    return _current.get() is not None


def service(service_id):
    return next((s for s in salon()["services"] if s["id"] == service_id), None)


def stylist(stylist_id):
    return next((s for s in salon()["stylists"] if s["id"] == stylist_id), None)


def price_text(svc):
    """'starts at $45', 'runs $180 to $300', 'is free'"""
    p, cur = svc["price"], PLATFORM["currency"]
    if p.get("free"):
        return "is free"
    if p.get("to"):
        return f"runs {cur}{p['from']} to {cur}{p['to']}"
    return f"starts at {cur}{p['from']}"


def spoken_name(svc):
    """Lower-case name used mid-sentence ('a haircut', 'a facial')."""
    # "short" names are already written for mid-sentence use (e.g. "Swedish massage").
    return svc["short"] if svc.get("short") else svc["name"].lower()


def public_salon(s, distance=None):
    """What the website shows about a salon."""
    from integrations import calendar as cal  # avoid an import cycle
    use_salon(s)
    hours = []
    for d in (1, 2, 3, 4, 5, 6, 0):
        h = s["hours"].get(d)
        hours.append({"day": cal.WEEKDAYS[d], "open": cal.fmt_hour(cal.hhmm_to_min(h["open"])) if h else None,
                      "close": cal.fmt_hour(cal.hhmm_to_min(h["close"])) if h else None})
    from datetime import datetime
    out = {k: s[k] for k in ("id", "slug", "name", "phone", "whatsapp", "email", "address", "city", "state", "zip",
                             "lat", "lng", "landmark", "parking", "description", "image", "status", "policies")}
    out.update(
        hours=hours, hoursText=cal.weekly_hours_text(), openNow=cal.is_open_now(datetime.now()),
        services=[{**x, "priceText": price_text(x), "categoryName": CATEGORY_NAMES.get(x["category"], "Other")} for x in s["services"]],
        stylists=[{k: st[k] for k in ("id", "name", "title", "color", "days", "services")} for st in s["stylists"]],
        categories=sorted({x["category"] for x in s["services"]}, key=lambda c: [k["id"] for k in CATEGORIES].index(c) if c in CATEGORY_NAMES else 99),
        priceFrom=min([x["price"].get("from", 0) for x in s["services"] if not x["price"].get("free")] or [0]),
        distance=distance,
    )
    return out


# Receptionist settings the owner can change on the dashboard.
DEFAULT_SETTINGS = {
    "greetingMode": "auto",  # auto | busy | after_hours
    "staffAvailable": False,  # can the AI transfer callers to a person right now?
    "calendarOnline": True,  # simulate the booking system being unreachable
}
DEFAULT_POLICIES = {
    "noticeHours": 24,
    "lateChangeFee": 25,
    "cancellation": ("We ask for 24 hours' notice to change or cancel. Changes made less than 24 hours "
                     "before the appointment may have a $25 late-change fee."),
    "walkIn": "We welcome walk-ins whenever someone is free, but booking ahead guarantees your spot.",
    "sameDayBookings": True,
}
DEFAULT_HOURS = {0: None, 1: {"open": "10:00", "close": "18:00"}, 2: {"open": "09:00", "close": "19:00"},
                 3: {"open": "09:00", "close": "19:00"}, 4: {"open": "09:00", "close": "19:00"},
                 5: {"open": "09:00", "close": "19:00"}, 6: {"open": "09:00", "close": "18:00"}}

# ---------------------------------------------------------------- database schema

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    role          TEXT NOT NULL,          -- customer | owner | admin
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    phone         TEXT,
    password_hash TEXT NOT NULL,
    whatsapp_opt_in INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    expires    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS salons (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id      INTEGER REFERENCES users(id),
    slug          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    phone         TEXT,
    whatsapp      TEXT,                   -- where new-booking alerts go
    email         TEXT,
    address       TEXT NOT NULL,
    city          TEXT,
    state         TEXT,
    zip           TEXT,
    lat           REAL,
    lng           REAL,
    landmark      TEXT NOT NULL DEFAULT '',
    parking       TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    image         TEXT,
    hours_json    TEXT NOT NULL,
    policies_json TEXT NOT NULL,
    settings_json TEXT NOT NULL,
    twilio_number TEXT,                   -- this salon's AI phone line, if any
    status        TEXT NOT NULL,          -- pending | approved | rejected | suspended
    status_note   TEXT,
    created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS services (
    salon_id      INTEGER NOT NULL REFERENCES salons(id),
    id            TEXT NOT NULL,          -- catalog key (e.g. "facial") or custom-N
    name          TEXT NOT NULL,
    category      TEXT NOT NULL,
    duration      INTEGER NOT NULL,
    price_json    TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    extra_json    TEXT NOT NULL DEFAULT '{}',
    sort          INTEGER NOT NULL DEFAULT 0,
    active        INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (salon_id, id)
);
CREATE TABLE IF NOT EXISTS stylists (
    id            TEXT PRIMARY KEY,
    salon_id      INTEGER NOT NULL REFERENCES salons(id),
    name          TEXT NOT NULL,
    title         TEXT NOT NULL DEFAULT '',
    color         TEXT NOT NULL,
    days_json     TEXT NOT NULL,
    services_json TEXT NOT NULL,
    sort          INTEGER NOT NULL DEFAULT 0,
    active        INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS appointments (
    id            TEXT PRIMARY KEY,
    salon_id      INTEGER NOT NULL,
    customer_id   INTEGER,                -- the customer's account, if they were logged in
    customer_name TEXT NOT NULL,
    phone         TEXT,
    service_id    TEXT NOT NULL,
    stylist_id    TEXT NOT NULL,
    date          TEXT NOT NULL,
    start         INTEGER NOT NULL,
    duration      INTEGER NOT NULL,
    status        TEXT NOT NULL,          -- booked | cancelled
    source        TEXT NOT NULL,          -- ai-receptionist | website | staff
    call_id       TEXT,
    notes         TEXT NOT NULL DEFAULT '',
    whatsapp      INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    seed          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS appt_salon ON appointments(salon_id, date);
CREATE INDEX IF NOT EXISTS appt_customer ON appointments(customer_id);
CREATE TABLE IF NOT EXISTS appointment_history (
    appointment_id TEXT NOT NULL,
    at             TEXT NOT NULL,
    action         TEXT NOT NULL,
    by_whom        TEXT NOT NULL,
    from_json      TEXT
);
CREATE INDEX IF NOT EXISTS hist_appt ON appointment_history(appointment_id);
CREATE TABLE IF NOT EXISTS calls (
    id            TEXT PRIMARY KEY,
    salon_id      INTEGER NOT NULL,
    caller_phone  TEXT,
    caller_name   TEXT,
    channel       TEXT NOT NULL,
    external_id   TEXT,
    greeting_mode TEXT,
    status        TEXT NOT NULL,
    outcome       TEXT NOT NULL,
    summary       TEXT NOT NULL DEFAULT '',
    actions_json  TEXT NOT NULL DEFAULT '[]',
    engine        TEXT NOT NULL DEFAULT 'rules',
    started_at    TEXT NOT NULL,
    ended_at      TEXT,
    seed          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_salon ON calls(salon_id);
CREATE TABLE IF NOT EXISTS call_turns (
    call_id TEXT NOT NULL, speaker TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS turns_call ON call_turns(call_id);
CREATE TABLE IF NOT EXISTS followups (
    id           TEXT PRIMARY KEY,
    salon_id     INTEGER,
    type         TEXT NOT NULL,
    title        TEXT NOT NULL,
    summary      TEXT NOT NULL,
    caller_name  TEXT,
    phone        TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    call_id      TEXT,
    status       TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    resolved_at  TEXT,
    seed         INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sms (                -- every text and WhatsApp message
    id             TEXT PRIMARY KEY,
    salon_id       INTEGER,
    channel        TEXT NOT NULL DEFAULT 'sms',  -- sms | whatsapp
    audience       TEXT NOT NULL DEFAULT 'customer',  -- customer | owner
    to_phone       TEXT,
    body           TEXT NOT NULL,
    kind           TEXT NOT NULL,
    status         TEXT NOT NULL,     -- simulated | sending | sent | failed
    provider       TEXT NOT NULL,
    appointment_id TEXT,
    provider_id    TEXT,
    error          TEXT,
    created_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (     -- alerts on the owner dashboard
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    salon_id   INTEGER NOT NULL,
    type       TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    link       TEXT,
    created_at TEXT NOT NULL,
    read_at    TEXT
);
CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, salon_id INTEGER, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT,
    topic TEXT, message TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS counters (prefix TEXT PRIMARY KEY, value INTEGER NOT NULL);
"""


# ---------------------------------------------------------------- row -> record

def salon_record(row, services, stylists):
    hours = {int(k): v for k, v in json.loads(row["hours_json"]).items()}
    return {
        "id": row["id"], "ownerId": row["owner_id"], "slug": row["slug"], "name": row["name"],
        "phone": row["phone"] or "", "whatsapp": row["whatsapp"] or "", "email": row["email"] or "",
        "address": row["address"], "city": row["city"] or "", "state": row["state"] or "", "zip": row["zip"] or "",
        "lat": row["lat"], "lng": row["lng"], "landmark": row["landmark"] or "", "parking": row["parking"] or "",
        "description": row["description"] or "", "image": row["image"],
        "hours": hours, "policies": {**DEFAULT_POLICIES, **json.loads(row["policies_json"])},
        "settings": {**DEFAULT_SETTINGS, **json.loads(row["settings_json"])},
        "twilioNumber": row["twilio_number"] or "", "status": row["status"], "statusNote": row["status_note"],
        "createdAt": row["created_at"],
        "bufferMinutes": 15, "slotIncrement": 30, "sameDayLeadMinutes": 30,
        "services": services, "stylists": stylists,
    }


def service_record(row):
    return {"id": row["id"], "name": row["name"], "category": row["category"], "duration": row["duration"],
            "price": json.loads(row["price_json"]), "description": row["description"] or "",
            **json.loads(row["extra_json"] or "{}")}


def stylist_record(row):
    return {"id": row["id"], "name": row["name"], "title": row["title"] or "", "color": row["color"],
            "days": json.loads(row["days_json"]), "services": json.loads(row["services_json"])}


def user_record(row):
    return {"id": row["id"], "role": row["role"], "name": row["name"], "email": row["email"],
            "phone": row["phone"], "whatsappOptIn": bool(row["whatsapp_opt_in"]), "createdAt": row["created_at"]}


def appointment_record(row, history):
    return {
        "id": row["id"], "salonId": row["salon_id"], "customerId": row["customer_id"],
        "customerName": row["customer_name"], "phone": row["phone"], "serviceId": row["service_id"],
        "stylistId": row["stylist_id"], "date": row["date"], "start": row["start"], "duration": row["duration"],
        "status": row["status"], "source": row["source"], "callId": row["call_id"], "notes": row["notes"] or "",
        "whatsapp": bool(row["whatsapp"]), "createdAt": row["created_at"], "updatedAt": row["updated_at"],
        "seed": bool(row["seed"]), "history": history,
    }


def history_record(row):
    h = {"at": row["at"], "action": row["action"], "by": row["by_whom"]}
    if row["from_json"]:
        h["from"] = json.loads(row["from_json"])
    return h


def call_record(row, transcript):
    return {
        "id": row["id"], "salonId": row["salon_id"], "callerPhone": row["caller_phone"],
        "callerName": row["caller_name"], "channel": row["channel"], "externalId": row["external_id"],
        "greetingMode": row["greeting_mode"], "status": row["status"], "outcome": row["outcome"],
        "summary": row["summary"] or "", "actions": json.loads(row["actions_json"] or "[]"), "engine": row["engine"],
        "transcript": transcript, "startedAt": row["started_at"], "endedAt": row["ended_at"],
    }


def followup_record(row):
    return {
        "id": row["id"], "salonId": row["salon_id"], "type": row["type"], "title": row["title"],
        "summary": row["summary"], "callerName": row["caller_name"], "phone": row["phone"],
        "details": json.loads(row["details_json"] or "{}"), "callId": row["call_id"], "status": row["status"],
        "createdAt": row["created_at"], "resolvedAt": row["resolved_at"], "seed": bool(row["seed"]),
    }


def sms_record(row):
    return {
        "id": row["id"], "salonId": row["salon_id"], "channel": row["channel"], "audience": row["audience"],
        "to": row["to_phone"], "body": row["body"], "kind": row["kind"], "status": row["status"],
        "provider": row["provider"], "appointmentId": row["appointment_id"], "error": row["error"],
        "createdAt": row["created_at"],
    }


def notification_record(row):
    return {"id": row["id"], "salonId": row["salon_id"], "type": row["type"], "title": row["title"],
            "body": row["body"], "link": row["link"], "createdAt": row["created_at"], "readAt": row["read_at"]}
