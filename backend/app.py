"""Applettek Beauty: salon booking platform web server (Flask).

Serves:
  /                     the customer website (frontend/): find salons near you, salon pages,
                        online booking, the AI receptionist chat, customer sign-up/login and account
  /dashboard/           the salon owner dashboard and the site admin page (dashboard/)
  /api/auth/...         sign up, log in, log out (customers, salon owners, the site admin)
  /api/salons/...       public salon search and salon pages, open times, booking, AI chat
  /api/me/...           a logged-in customer's bookings
  /api/owner/...        the owner dashboard API (owner login), with live updates
  /api/admin/...        salon approvals (admin login)
  /twilio/...           phone calls through Twilio (integrations/phone.py)

Run:  python backend/app.py      (then open http://localhost:8080)
"""

import json
import logging
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    import requests  # noqa: E402,F401
    from dotenv import load_dotenv  # noqa: E402
    from flask import Flask, Response, g, jsonify, redirect, request, send_from_directory  # noqa: E402
except ModuleNotFoundError as missing:
    sys.exit(
        f"\nMissing Python package: {missing.name}\n"
        f"This Python ({sys.executable}) doesn't have the salon's packages yet. Install them with:\n\n"
        f'    "{sys.executable}" -m pip install -r backend/requirements.txt\n'
    )

load_dotenv(ROOT / ".env")

from backend import ai_receptionist as receptionist  # noqa: E402
from backend import booking  # noqa: E402
from backend import database as db  # noqa: E402
from backend.booking import BookingError  # noqa: E402
from backend.models import (  # noqa: E402
    CATALOG, CATEGORIES, CATEGORY_NAMES, PLATFORM, catalog, catalog_entry, price_text, public_salon, salon, service,
    stylist, use_salon,
)
from integrations import calendar as cal  # noqa: E402
from integrations import gemini, geo, notify, whatsapp  # noqa: E402
from integrations.phone import phone_bp  # noqa: E402

FRONTEND = ROOT / "frontend"
DASHBOARD = ROOT / "dashboard"

app = Flask(__name__, static_folder=str(FRONTEND), static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024
if os.environ.get("RENDER") or os.environ.get("TRUST_PROXY"):
    # Hosted behind a proxy (Render sets RENDER=true): use the visitor's real IP
    # for the login lockout and see that the site is served over HTTPS.
    from werkzeug.middleware.proxy_fix import ProxyFix  # noqa: E402
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.register_blueprint(phone_bp)
log = logging.getLogger("salon")

YMD = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
ERRORS = {
    "CALENDAR_DOWN": (503, "This salon's booking calendar is unavailable right now. Please call the salon or try again shortly."),
    "SLOT_TAKEN": (409, "Sorry, that time was just taken. Please pick another time."),
    "NOT_FOUND": (404, "That appointment was not found or is no longer booked."),
    "BAD_SERVICE": (400, "Please choose a service."),
}


def body():
    return request.get_json(silent=True) or {}


def clean(v, max_len=200):
    return str(v if v is not None else "").strip()[:max_len]


def is_ymd(s):
    return isinstance(s, str) and bool(YMD.match(s))


def as_int(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, str) and re.fullmatch(r"-?\d+", v.strip()):
        return int(v)
    return None


def as_float(v):
    try:
        f = float(v)
        return f if f == f else None  # not NaN
    except (TypeError, ValueError):
        return None


def booking_error(e):
    status, message = ERRORS.get(e.code, (500, "Something went wrong. Please try again."))
    return jsonify(error=message, code=e.code), status


def bad(message, status=400):
    return jsonify(error=message), status


# ====================================================================== accounts & login

COOKIE = "session"
SESSION_SECONDS = 14 * 24 * 60 * 60
LOCK_AFTER, LOCK_SECONDS = 5, 15 * 60
_failures = {}  # ip -> {count, until}


def current_user():
    if "user" not in g:
        g.user = db.session_user(request.cookies.get(COOKIE))
    return g.user


def _start_session(user):
    token = db.create_session(user["id"], SESSION_SECONDS)
    res = jsonify(ok=True, user=user, home=home_for(user))
    res.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="Lax", path="/",
                   secure=request.is_secure)
    return res


def home_for(user):
    return "/dashboard/" if user["role"] in ("owner", "admin") else "/account.html"


def password_problem(pw):
    if len(pw) < 8:
        return "Please choose a password of at least 8 characters."
    if pw.isdigit() or pw.isalpha():
        return "Please use both letters and numbers in your password."
    return None


@app.post("/api/auth/register")
def register():
    b = body()
    role = "owner" if b.get("role") == "owner" else "customer"
    name, email = clean(b.get("name"), 100), clean(b.get("email"), 120).lower()
    phone, password = db.norm_phone(b.get("phone")), str(b.get("password") or "")
    if len(name) < 2:
        return bad("Please enter your name.")
    if not EMAIL.match(email):
        return bad("Please enter a valid email address.")
    if not phone or len(phone) < 10:
        return bad("Please enter a mobile number (we send booking updates on WhatsApp).")
    problem = password_problem(password)
    if problem:
        return bad(problem)
    user, _ = db.find_user_login(email)
    if user:
        return bad("There's already an account with that email. Please log in instead.", 409)
    user = db.create_user(role, name, email, password, phone=phone, whatsapp_opt_in=b.get("whatsappOptIn", True) is not False)
    if role == "customer":
        db.link_appointments_to_customer(user["id"], phone)
    return _start_session(user)


@app.post("/api/auth/login")
def login():
    ip = request.remote_addr or "local"
    f = _failures.get(ip)
    if f and f["until"] > time.time():
        return bad("Too many attempts. Please wait 15 minutes and try again.", 429)
    b = body()
    user, stored = db.find_user_login(b.get("email"))
    ok = db.check_password(str(b.get("password") or ""), stored or "pbkdf2_sha256$1$00$00")
    if not user or not ok:
        count = (0 if not f or f["until"] and f["until"] <= time.time() else f["count"]) + 1
        _failures[ip] = {"count": count, "until": time.time() + LOCK_SECONDS if count >= LOCK_AFTER else 0}
        return bad("That email and password do not match.", 401)
    want = b.get("role")
    if want == "owner" and user["role"] == "customer":
        return bad("That's a customer account. Log in on the customer page, or sign up as a salon owner.", 403)
    _failures.pop(ip, None)
    return _start_session(user)


@app.post("/api/auth/logout")
def logout():
    db.end_session(request.cookies.get(COOKIE))
    res = jsonify(ok=True)
    res.delete_cookie(COOKIE, path="/")
    return res


@app.get("/api/auth/me")
def me():
    u = current_user()
    if not u:
        return jsonify(loggedIn=False, user=None)
    out = {"loggedIn": True, "user": u, "home": home_for(u)}
    if u["role"] == "owner":
        s = db.salon_for_owner(u["id"])
        out["salon"] = {k: s[k] for k in ("id", "slug", "name", "status", "statusNote")} if s else None
    return jsonify(out)


@app.get("/api/auth/demo")
def demo_accounts():
    """Demo logins for the login page, only while they still use the demo passwords
    (set DEMO_MODE=off in .env to hide them)."""
    if (os.environ.get("DEMO_MODE") or "on").lower() == "off":
        return jsonify(accounts=[])
    candidates = [
        ("Customer: Sarah", "sarah@example.com", os.environ.get("DEMO_CUSTOMER_PASSWORD") or "customer-demo-2026"),
        ("Owner: Bella Salon", os.environ.get("OWNER_EMAIL") or "owner@bellasalon.com", os.environ.get("OWNER_PASSWORD") or "bella-demo-2026"),
        ("Owner: Serenity Day Spa", "owner@serenityspa.com", os.environ.get("DEMO_OWNER_PASSWORD") or "salon-demo-2026"),
        ("Owner: Lotus (awaiting approval)", "owner@lotuswellness.com", os.environ.get("DEMO_OWNER_PASSWORD") or "salon-demo-2026"),
        ("Site admin", os.environ.get("ADMIN_EMAIL") or "admin@applettek.com", os.environ.get("ADMIN_PASSWORD") or "admin-demo-2026"),
    ]
    out = []
    for label, email, pw in candidates:
        if pw not in ("customer-demo-2026", "bella-demo-2026", "salon-demo-2026", "admin-demo-2026"):
            continue  # a real password was set: never show it
        user, stored = db.find_user_login(email)
        if user and db.check_password(pw, stored):
            out.append({"label": label, "email": email, "password": pw})
    return jsonify(accounts=out)


@app.get("/api/auth/status")  # kept for older pages
def auth_status():
    u = current_user()
    return jsonify(loggedIn=bool(u), email=u["email"] if u else None, role=u["role"] if u else None)


@app.patch("/api/account")
def update_account():
    u = current_user()
    if not u:
        return bad("Please log in.", 401)
    b = body()
    patch = {}
    if "name" in b:
        if len(clean(b["name"], 100)) < 2:
            return bad("Please enter your name.")
        patch["name"] = clean(b["name"], 100)
    if "phone" in b:
        p = db.norm_phone(b["phone"])
        if not p or len(p) < 10:
            return bad("Please enter a valid mobile number.")
        patch["phone"] = p
    if isinstance(b.get("whatsappOptIn"), bool):
        patch["whatsapp_opt_in"] = b["whatsappOptIn"]
    if b.get("newPassword"):
        _, stored = db.find_user_login(u["email"])
        if not db.check_password(str(b.get("currentPassword") or ""), stored):
            return bad("Your current password is not right.", 403)
        problem = password_problem(str(b["newPassword"]))
        if problem:
            return bad(problem)
        patch["password"] = str(b["newPassword"])
    return jsonify(user=db.update_user(u["id"], **patch))


@app.before_request
def guard():
    use_salon(None)
    p = request.path
    if p.startswith("/api/owner/"):
        u = current_user()
        if not u or u["role"] not in ("owner", "admin"):
            return bad("Please log in as a salon owner.", 401)
        s = None
        if u["role"] == "admin" and request.args.get("salon"):
            s = db.load_salon(request.args["salon"])  # the admin can open any salon's dashboard
        elif u["role"] == "owner":
            s = db.salon_for_owner(u["id"])
        g.owner_salon = s
        if s:
            use_salon(s)
        elif not p.startswith("/api/owner/salon") and p != "/api/owner/setup":
            return bad("Set up your salon first.", 409)
    elif p.startswith("/api/admin/"):
        u = current_user()
        if not u or u["role"] != "admin":
            return bad("Please log in as the site admin.", 401)
    elif p.startswith("/api/me/"):
        u = current_user()
        if not u:
            return bad("Please log in.", 401)
    return None


# ====================================================================== pages

@app.get("/")
def home():
    return send_from_directory(FRONTEND, "index.html")


@app.get("/salon/<slug>")
def salon_page(slug):
    return send_from_directory(FRONTEND, "salon.html")


@app.get("/dashboard")
@app.get("/dashboard/")
def dashboard_home():
    return send_from_directory(DASHBOARD, "admin.html")


@app.get("/dashboard/<path:name>")
def dashboard_files(name):
    return send_from_directory(DASHBOARD, name)


@app.get("/login")
def login_page():
    return redirect("/login.html")


@app.get("/admin")
@app.get("/owner")
def owner_shortcut():
    return redirect("/dashboard/")


@app.after_request
def no_cache_pages(res):
    # Pages and scripts change while you develop; always serve the latest.
    if res.mimetype in ("text/html", "application/javascript", "text/javascript", "text/css"):
        res.headers["Cache-Control"] = "no-cache"
    return res


# ====================================================================== public API

FAVICON = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1f1b16"/>'
           '<text x="32" y="44" font-family="Georgia,serif" font-size="36" font-weight="700" fill="#b28a52" text-anchor="middle">A</text></svg>')


@app.get("/favicon.ico")
def favicon():
    return Response(FAVICON, mimetype="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/platform")
def platform():
    return jsonify(**PLATFORM, categories=CATEGORIES, catalog=catalog(),
                   aiEngine="gemini" if gemini.enabled() else "rules",
                   whatsapp="live" if whatsapp.ready() else "simulated")


@app.get("/api/geocode")
def geocode():
    hit = geo.geocode(request.args.get("q"))
    if not hit:
        return bad("We couldn't find that place. Try a ZIP code or a city and state.", 404)
    return jsonify(lat=hit[0], lng=hit[1], label=hit[2])


@app.get("/api/salons")
def search_salons():
    """Approved salons, nearest first when a location is given.
    ?lat=&lng=  ?category=spa  ?service=facial  ?q=text  ?radius=miles  ?openNow=1"""
    lat, lng = as_float(request.args.get("lat")), as_float(request.args.get("lng"))
    category = request.args.get("category") or None
    svc = request.args.get("service") or None
    q = clean(request.args.get("q"), 80).lower()
    radius = as_float(request.args.get("radius"))
    out = []
    for s in db.list_salons("approved"):
        dist = (round(geo.miles_between(lat, lng, s["lat"], s["lng"]), 1)
                if lat is not None and lng is not None and s["lat"] is not None else None)
        if radius and dist is not None and dist > radius:
            continue
        if category and not any(x["category"] == category for x in s["services"]):
            continue
        if svc and not any(x["id"] == svc for x in s["services"]):
            continue
        if q:
            hay = " ".join([s["name"], s["description"], s["address"], s["city"], s["zip"] or ""]
                           + [x["name"] for x in s["services"]]
                           + [CATEGORY_NAMES.get(x["category"], "") for x in s["services"]]).lower()
            if not all(word in hay for word in q.split()):
                continue
        p = public_salon(s, dist)
        if request.args.get("openNow") and not p["openNow"]:
            continue
        p.pop("policies", None)
        out.append(p)
    out.sort(key=lambda p: (p["distance"] is None, p["distance"] or 0, p["name"]))
    return jsonify(salons=out, count=len(out))


def _public_salon_or_404(slug):
    s = db.load_salon(slug)
    if not s or s["status"] != "approved":
        return None
    return use_salon(s)


@app.get("/api/salons/<slug>")
def get_salon(slug):
    s = _public_salon_or_404(slug)
    if not s:
        return bad("That salon was not found.", 404)
    return jsonify(public_salon(s))


@app.get("/api/salons/<slug>/availability")
def salon_availability(slug):
    if not _public_salon_or_404(slug):
        return bad("That salon was not found.", 404)
    return _availability()


def _availability():
    service_id = request.args.get("serviceId")
    date_str = request.args.get("date")
    stylist_id = request.args.get("stylistId") or None
    if not service(service_id):
        return bad("Please choose a service.")
    if not is_ymd(date_str):
        return bad("Please choose a date.")
    if stylist_id and not stylist(stylist_id):
        return bad("Unknown team member.")
    # excludeId lets the owner move an appointment into time that overlaps its current slot.
    return jsonify(booking.availability(service_id, date_str, stylist_id=stylist_id,
                                        exclude_id=request.args.get("excludeId") or None))


@app.post("/api/salons/<slug>/bookings")
def salon_book(slug):
    if not _public_salon_or_404(slug):
        return bad("That salon was not found.", 404)
    return _book_online()


def _book_online():
    b = body()
    u = current_user()
    customer = u if u and u["role"] == "customer" else None
    name = clean(b.get("name") or (customer and customer["name"]), 100)
    phone = db.norm_phone(b.get("phone") or (customer and customer["phone"]))
    start = as_int(b.get("start"))
    if len(name) < 2:
        return bad("Please enter your name.")
    if not phone or len(phone) < 10:
        return bad("Please enter a mobile number so we can send your WhatsApp confirmation.")
    if not service(b.get("serviceId")) or not stylist(b.get("stylistId")) or not is_ymd(b.get("date")) or start is None:
        return bad("Please choose a service, a date and a time.")
    wants_whatsapp = b.get("whatsapp", customer["whatsappOptIn"] if customer else True) is not False
    try:
        appt = booking.create_appointment(name, phone, b["serviceId"], b["stylistId"], b["date"], start,
                                          source="website", notes=clean(b.get("notes"), 500),
                                          customer_id=customer["id"] if customer else None, whatsapp=wants_whatsapp)
    except BookingError as e:
        return booking_error(e)
    msg = notify.appointment("booked", appt, by="website")
    return jsonify(ok=True, appointment=booking.enrich(appt), whatsappStatus=msg["status"] if msg else None,
                   message=msg["body"] if msg else None)


# AI receptionist: the website chat for one salon (channel "chat").
@app.post("/api/salons/<slug>/chat")
def salon_chat(slug):
    if not _public_salon_or_404(slug):
        return bad("That salon was not found.", 404)
    u = current_user()
    customer = u if u and u["role"] == "customer" else None
    phone = customer["phone"] if customer else body().get("callerPhone")
    return jsonify(receptionist.start_call(caller_phone=phone, channel="chat", customer=customer))


@app.post("/api/calls/<call_id>/message")
def chat_message(call_id):
    text = body().get("text")
    return jsonify(receptionist.handle_turn(call_id, text if isinstance(text, str) else ""))


@app.post("/api/calls/<call_id>/end")
def end_chat(call_id):
    receptionist.end_call(call_id)
    return jsonify(ok=True)


# Contact form: saved and added to the salon's follow-ups (or the platform's, with no salon).
@app.post("/api/contact")
def contact():
    b = body()
    name, email = clean(b.get("name"), 100), clean(b.get("email"), 120)
    phone, topic = clean(b.get("phone"), 40), clean(b.get("topic"), 60) or "General question"
    message = clean(b.get("message"), 2000)
    if not name or not EMAIL.match(email) or not message:
        return bad("Please enter your name, a valid email address and a message.")
    s = _public_salon_or_404(b["salon"]) if b.get("salon") else None
    db.add_lead(name, email, phone, topic, message, salon_id=s["id"] if s else None)
    if s:
        f = db.create_followup("website_message", f"{topic} (website)", message, caller_name=name, phone=phone,
                               details={"email": email})
        notify.followup(f)
    return jsonify(ok=True)


# ---------------------------------------------------------------- older single-salon routes
# The first version of the site had one salon; these keep its links working.

def _default_salon():
    s = db.load_salon(request.args.get("salon") or os.environ.get("DEFAULT_SALON") or "bella-salon")
    if not s or s["status"] != "approved":
        s = next(iter(db.list_salons()), None)
    return use_salon(s) if s else None


@app.get("/api/salon")
def legacy_salon():
    s = _default_salon()
    return jsonify({**public_salon(s), "aiEngine": "gemini" if gemini.enabled() else "rules"}) if s else bad("No salons yet.", 404)


@app.get("/api/availability")
def legacy_availability():
    return _availability() if _default_salon() else bad("No salons yet.", 404)


@app.post("/api/bookings")
def legacy_book():
    return _book_online() if _default_salon() else bad("No salons yet.", 404)


@app.post("/api/calls")
def legacy_chat():
    if not _default_salon():
        return bad("No salons yet.", 404)
    b = body()
    channel = "chat" if b.get("channel") == "chat" else "web"
    return jsonify(receptionist.start_call(caller_phone=b.get("callerPhone"), channel=channel))


# ====================================================================== customer account

def _enrich_any(a, cache={}):  # noqa: B006 - per-request cache passed explicitly below
    s = cache.get(a["salonId"]) or db.load_salon(a["salonId"], active_only=False)
    cache[a["salonId"]] = s
    return booking.enrich(a, s)


@app.get("/api/me/appointments")
def my_appointments():
    u = current_user()
    now = datetime.now()
    cache = {}
    out = []
    for a in db.all_appointments(customer_id=u["id"]):
        e = _enrich_any(a, cache)
        e["upcoming"] = a["status"] == "booked" and cal.to_datetime(a["date"], a["start"]) >= now
        out.append(e)
    out.sort(key=lambda a: (not a["upcoming"], a["date"] if a["upcoming"] else "", a["start"] if a["upcoming"] else 0))
    upcoming = [a for a in out if a["upcoming"]]
    past = sorted([a for a in out if not a["upcoming"]], key=lambda a: (a["date"], a["start"]), reverse=True)
    msgs = db.messages_for_appointments([a["id"] for a in out])[:30]
    return jsonify(upcoming=upcoming, past=past, messages=msgs)


@app.post("/api/me/appointments/<appt_id>/cancel")
def my_cancel(appt_id):
    u = current_user()
    a = db.get_appointment(appt_id)
    if not a or a["customerId"] != u["id"]:
        return bad("That appointment was not found.", 404)
    use_salon(db.load_salon(a["salonId"]))
    try:
        appt = booking.cancel_appointment(appt_id, "customer")
    except BookingError as e:
        return booking_error(e)
    notify.appointment("cancelled", appt, by="customer")
    return jsonify(booking.enrich(appt))


# ====================================================================== owner: salon setup

def _salon_fields(b, partial=False):
    """Validated salon details from a form, or (None, error)."""
    out = {}
    for key, n in (("name", 100), ("phone", 40), ("email", 120), ("address", 160), ("city", 80), ("state", 40),
                   ("zip", 12), ("landmark", 300), ("parking", 300), ("description", 600), ("twilioNumber", 20)):
        if key in b:
            out[key] = clean(b[key], n)
    if "whatsapp" in b:
        out["whatsapp"] = db.norm_phone(b["whatsapp"]) or ""
    for key in ("lat", "lng"):
        if key in b:
            out[key] = as_float(b[key])
    if not partial or "name" in out:
        if len(out.get("name", "")) < 2:
            return None, "Please enter the salon's name."
    if not partial or "address" in out:
        if len(out.get("address", "")) < 4:
            return None, "Please enter the salon's street address."
    if out.get("email") and not EMAIL.match(out["email"]):
        return None, "Please enter a valid salon email address."
    if (not partial or "lat" in out or "lng" in out or "address" in out) and (out.get("lat") is None or out.get("lng") is None):
        # No map pin: find the address, or failing that its ZIP code or city.
        tries = [", ".join(x for x in (out.get("address"), out.get("city"), out.get("state"), out.get("zip")) if x),
                 out.get("zip"), ", ".join(x for x in (out.get("city"), out.get("state")) if x)]
        hit = next((h for h in (geo.geocode(t) for t in tries if t) if h), None)
        if hit:
            out["lat"], out["lng"] = hit[0], hit[1]
        else:
            return None, "We couldn't find that address on the map. Please check it, or use 'Use my current location'."
    for key in ("lat", "lng"):
        if key in out and out[key] is None:
            out.pop(key)
    return out, None


def _hours(raw):
    """{"0": null | {"open": "09:00", "close": "18:00"}, ...} -> hours dict, or (None, error)."""
    if not isinstance(raw, dict):
        return None, "Please set the opening hours."
    out = {}
    for d in range(7):
        h = raw.get(str(d), raw.get(d))
        if not h:
            out[d] = None
            continue
        o, c = str(h.get("open") or ""), str(h.get("close") or "")
        if not HHMM.match(o) or not HHMM.match(c) or cal.hhmm_to_min(c) - cal.hhmm_to_min(o) < 60:
            return None, f"Please check the hours for {cal.WEEKDAYS[d]}."
        out[d] = {"open": o, "close": c}
    if not any(out.values()):
        return None, "Please open the salon on at least one day."
    return out, None


def _services(raw):
    """A list of services from the setup form: catalog ids with the salon's price/length, or custom ones."""
    if not isinstance(raw, list) or not raw:
        return None, "Please choose at least one service."
    out, seen = [], set()
    for x in raw[:80]:
        if not isinstance(x, dict):
            continue
        sid = x.get("id") if isinstance(x.get("id"), str) else None
        base = catalog_entry(sid) if sid in CATALOG else None
        name = clean(x.get("name"), 80) or (base and base["name"])
        category = x.get("category") if x.get("category") in CATEGORY_NAMES else (base and base["category"])
        duration = as_int(x.get("duration")) or (base and base["duration"])
        price = x.get("price") if isinstance(x.get("price"), dict) else (base and base["price"])
        if not name or not category or not duration or not price:
            return None, "Each service needs a name, a category, a length and a price."
        if duration < 10 or duration > 480 or duration % 5:
            return None, f"Please give {name} a length between 10 minutes and 8 hours, in 5-minute steps."
        frm, to = as_int(price.get("from")), as_int(price.get("to"))
        free = bool(price.get("free"))
        if not free and (frm is None or frm < 0 or frm > 10000):
            return None, f"Please give {name} a price."
        if to is not None and frm is not None and to <= frm:
            to = None
        if sid and not (sid in CATALOG or re.fullmatch(r"custom-\d+", sid)):
            sid = None
        if sid in seen:
            continue
        svc = {**(base or {}), "id": sid, "name": name, "category": category, "duration": duration,
               "price": {"free": True} if free else ({"from": frm, "to": to} if to else {"from": frm}),
               "description": clean(x.get("description"), 300) or (base and base["description"]) or ""}
        if sid:
            seen.add(sid)
        out.append(svc)
    return out, None


def _team(raw, service_ids):
    if not isinstance(raw, list) or not raw:
        return None, "Please add at least one team member."
    out, colors = [], ["#b28a52", "#6f8f7a", "#8a6fa8", "#5f7fa6", "#a86f6f", "#7a8a52", "#52858a", "#8a7f73"]
    for i, x in enumerate(raw[:30]):
        if not isinstance(x, dict):
            continue
        name = clean(x.get("name"), 40)
        days = [d for d in (x.get("days") or []) if isinstance(d, int) and 0 <= d <= 6]
        svcs = [sid for sid in (x.get("services") or []) if sid in service_ids]
        if len(name) < 2:
            return None, "Each team member needs a name."
        if not days:
            return None, f"Please choose the days {name} works."
        if not svcs:
            return None, f"Please choose the services {name} does."
        sid = x.get("id") if isinstance(x.get("id"), str) and re.fullmatch(r"[a-z0-9-]{2,40}", x.get("id")) else None
        out.append({"id": sid, "name": name, "title": clean(x.get("title"), 40), "days": days, "services": svcs,
                    "color": x.get("color") if re.fullmatch(r"#[0-9a-fA-F]{6}", str(x.get("color") or "")) else colors[i % len(colors)]})
    return out, None


def _policies(p):
    if not isinstance(p, dict):
        return None
    out = {}
    for key in ("cancellation", "walkIn"):
        if clean(p.get(key), 400):
            out[key] = clean(p[key], 400)
    for key in ("noticeHours", "lateChangeFee"):
        if as_int(p.get(key)) is not None or isinstance(p.get(key), float):
            out[key] = max(0, min(int(p[key]), 500))
    if isinstance(p.get("sameDayBookings"), bool):
        out["sameDayBookings"] = p["sameDayBookings"]
    return out


def _owner_salon_view(s):
    s = db.load_salon(s["id"])
    use_salon(s)
    return {**public_salon(s), "rawHours": {str(k): v for k, v in s["hours"].items()}, "status": s["status"],
            "statusNote": s["statusNote"], "twilioNumber": s["twilioNumber"], "settings": s["settings"],
            "stylists": s["stylists"]}


@app.get("/api/owner/salon")
def owner_salon():
    s = g.owner_salon
    return jsonify(salon=_owner_salon_view(s) if s else None, catalog=catalog(), categories=CATEGORIES)


@app.post("/api/owner/salon")
def owner_create_salon():
    """First-time setup: details, hours, services and team in one go. The salon waits for approval."""
    u = current_user()
    if u["role"] != "owner":
        return bad("Only salon owners can add a salon.", 403)
    if g.owner_salon:
        return bad("You've already added your salon. Edit it in Salon settings.", 409)
    b = body()
    fields, err = _salon_fields(b.get("details") or {})
    if err:
        return bad(err)
    fields.setdefault("whatsapp", u["phone"])
    hours, err = _hours(b.get("hours"))
    if err:
        return bad(err)
    services, err = _services(b.get("services"))
    if err:
        return bad(err)
    # Custom services get their ids when saved; the team refers to them by position ("new-0", "new-1", ...).
    s = db.create_salon(u["id"], fields, hours=hours, policies=_policies(b.get("policies")), status="pending")
    ids = []
    for i, svc in enumerate(services):
        ids.append(db.save_service(s["id"], svc, sort=i))
    remap = {f"new-{i}": sid for i, sid in enumerate(ids)}
    raw_team = [{**m, "services": [remap.get(x, x) for x in (m.get("services") or [])]} for m in (b.get("team") or [])
                if isinstance(m, dict)]
    team, err = _team(raw_team, set(ids))
    if err:
        db._write("DELETE FROM services WHERE salon_id=?", (s["id"],))
        db._write("DELETE FROM salons WHERE id=?", (s["id"],))
        return bad(err)
    for i, m in enumerate(team):
        db.save_stylist(s["id"], m, sort=i)
    s = db.load_salon(s["id"])
    db.add_notification(s["id"], "status", "Thanks! Your salon is waiting for approval",
                        "We'll review your details shortly. You can keep setting things up in the meantime.", link="#salon")
    return jsonify(salon=_owner_salon_view(s))


@app.patch("/api/owner/salon")
def owner_update_salon():
    s = g.owner_salon
    if not s:
        return bad("Set up your salon first.", 409)
    b = body()
    fields, err = _salon_fields(b.get("details") or {}, partial=True)
    if err:
        return bad(err)
    hours = None
    if "hours" in b:
        hours, err = _hours(b["hours"])
        if err:
            return bad(err)
    policies = _policies(b.get("policies"))
    db.update_salon(s["id"], fields, hours=hours, policies=policies)
    return jsonify(salon=_owner_salon_view(s))


@app.put("/api/owner/services")
def owner_services():
    s = g.owner_salon
    services, err = _services(body().get("services"))
    if err:
        return bad(err)
    keep = []
    for i, svc in enumerate(services):
        keep.append(db.save_service(s["id"], svc, sort=i))
    for old in s["services"]:
        if old["id"] not in keep:
            db.remove_service(s["id"], old["id"])
    # Team members keep only services that still exist.
    for st in s["stylists"]:
        svcs = [x for x in st["services"] if x in keep]
        if svcs != st["services"]:
            db.save_stylist(s["id"], {**st, "services": svcs or keep[:1]})
    db.emit("salon.updated", {"id": s["id"]}, salon_id=s["id"])
    return jsonify(salon=_owner_salon_view(s))


@app.put("/api/owner/team")
def owner_team():
    s = g.owner_salon
    team, err = _team(body().get("team"), {x["id"] for x in s["services"]})
    if err:
        return bad(err)
    keep = []
    for i, m in enumerate(team):
        keep.append(db.save_stylist(s["id"], m, sort=i))
    for old in s["stylists"]:
        if old["id"] not in keep:
            db.remove_stylist(s["id"], old["id"])
    db.emit("salon.updated", {"id": s["id"]}, salon_id=s["id"])
    return jsonify(salon=_owner_salon_view(s))


# ====================================================================== owner dashboard

def call_duration(c):
    if not c["endedAt"]:
        return None
    start = datetime.fromisoformat(c["startedAt"].replace("Z", "+00:00"))
    end = datetime.fromisoformat(c["endedAt"].replace("Z", "+00:00"))
    return max(0, round((end - start).total_seconds()))


@app.get("/api/owner/dashboard")
def owner_dashboard():
    now = datetime.now()
    today = cal.ymd(now)
    s = salon()
    date_str = request.args.get("date") if is_ymd(request.args.get("date")) else today
    appts = db.all_appointments()
    calls = db.all_calls()
    followups = db.all_followups()
    calls_today = [c for c in calls if db.local_day(c["startedAt"]) == today]
    ai_booked = [a for a in appts if a["source"] == "ai-receptionist"]
    online_booked = [a for a in appts if a["source"] == "website"]
    changes_today = [a for a in appts if any(
        h["by"] == "ai-receptionist" and h["action"] in ("rescheduled", "cancelled") and db.local_day(h["at"]) == today
        for h in a["history"])]
    followups.sort(key=lambda f: f["createdAt"], reverse=True)
    followups.sort(key=lambda f: 0 if f["status"] == "open" else 1)
    notes = db.notifications(s["id"], 40)
    return jsonify(
        now=db.now_iso(), today=today, date=date_str, dateText=cal.fmt_date(date_str), hours=cal.hours_for(date_str),
        salon={
            "id": s["id"], "slug": s["slug"], "name": s["name"], "address": f"{s['address']}, {s['city']}",
            "status": s["status"], "statusNote": s["statusNote"], "whatsapp": s["whatsapp"],
            "staffWord": receptionist.staff_word(),
            "services": [{k: x[k] for k in ("id", "name", "duration", "price", "category")} for x in s["services"]],
            "stylists": [{k: st[k] for k in ("id", "name", "title", "color", "days", "services")} for st in s["stylists"]],
        },
        settings=db.settings(),
        activeGreeting=receptionist.greeting_mode(now),
        smsProvider="whatsapp" if whatsapp.ready() else "simulated",
        aiEngine="gemini" if gemini.enabled() else "rules",
        aiModel=gemini.model() if gemini.enabled() else None,
        stats={
            "callsToday": len(calls_today),
            "bookedToday": len([a for a in ai_booked if db.local_day(a["createdAt"]) == today]),
            "onlineToday": len([a for a in online_booked if db.local_day(a["createdAt"]) == today]),
            "changedToday": len(changes_today),
            "followupsOpen": len([f for f in followups if f["status"] == "open"]),
            "transfersToday": len([c for c in calls_today if c["status"] == "transferred"]),
            "appointmentsToday": len([a for a in appts if a["date"] == today and a["status"] == "booked"]),
            "callsTotal": len(calls),
            "bookedTotal": len(ai_booked),
            "unreadAlerts": len([n for n in notes if not n["readAt"]]),
        },
        dayStylists=[{k: st[k] for k in ("id", "name", "title", "color")} for st in s["stylists"]
                     if cal.dow(date_str) in st["days"]],
        appointments=[booking.enrich(a) for a in appts],
        calls=[{**c, "duration": call_duration(c)} for c in reversed(calls)],
        followups=followups,
        customers=booking.build_customers(appts, calls, followups, today),
        sms=db.recent_sms(60),
        notifications=notes,
    )


@app.get("/api/owner/availability")
def owner_availability():
    return _availability()


@app.get("/api/owner/notifications")
def owner_notifications():
    return jsonify(db.notifications(salon()["id"]))


@app.post("/api/owner/notifications/read")
def owner_notifications_read():
    db.mark_notifications_read(salon()["id"])
    return jsonify(ok=True)


@app.post("/api/owner/appointments")
def owner_new_appointment():
    b = body()
    name = clean(b.get("customerName"), 100)
    start = as_int(b.get("start"))
    if len(name) < 2:
        return bad("Please enter the customer's name.")
    if not service(b.get("serviceId")) or not stylist(b.get("stylistId")) or not is_ymd(b.get("date")) or start is None:
        return bad("Please choose a service, team member, date and time.")
    try:
        appt = booking.create_appointment(name, b.get("phone"), b["serviceId"], b["stylistId"], b["date"], start,
                                          source="staff", notes=clean(b.get("notes"), 500), whatsapp=bool(b.get("notify")))
    except BookingError as e:
        return booking_error(e)
    if b.get("notify") and appt["phone"]:
        notify.appointment("booked", appt, by="staff")
    return jsonify(booking.enrich(appt))


@app.patch("/api/owner/appointments/<appt_id>")
def owner_move_appointment(appt_id):
    b = body()
    start = as_int(b.get("start"))
    if not stylist(b.get("stylistId")) or not is_ymd(b.get("date")) or start is None:
        return bad("Please choose a team member, date and time.")
    try:
        appt = booking.reschedule_appointment(appt_id, b["date"], start, b["stylistId"], "owner")
    except BookingError as e:
        return booking_error(e)
    if b.get("notify") and appt["phone"]:
        notify.appointment("rescheduled", {**appt, "whatsapp": True}, by="staff")
    return jsonify(booking.enrich(appt))


@app.post("/api/owner/appointments/<appt_id>/cancel")
def owner_cancel_appointment(appt_id):
    try:
        appt = booking.cancel_appointment(appt_id, "owner")
    except BookingError as e:
        return booking_error(e)
    if body().get("notify") and appt["phone"]:
        notify.appointment("cancelled", {**appt, "whatsapp": True}, by="staff")
    return jsonify(booking.enrich(appt))


@app.patch("/api/owner/settings")
def owner_settings():
    b = body()
    patch = {}
    if b.get("greetingMode") in ("auto", "busy", "after_hours"):
        patch["greetingMode"] = b["greetingMode"]
    for key in ("staffAvailable", "calendarOnline"):
        if isinstance(b.get(key), bool):
            patch[key] = b[key]
    return jsonify(db.update_settings(patch))


@app.patch("/api/owner/followups/<fid>")
def owner_followup(fid):
    f = db.update_followup(fid, body().get("status"), salon()["id"])
    return jsonify(f) if f else bad("Not found", 404)


@app.get("/api/owner/sms")
def owner_sms():
    return jsonify(db.sms_to(request.args.get("phone"), salon_id=salon()["id"]))


@app.get("/api/owner/events")
def owner_events():
    """Live updates for an open owner dashboard (Server-Sent Events)."""
    sid = salon()["id"]
    q = db.subscribe(sid)

    def stream():
        try:
            yield "retry: 3000\n\n"
            while True:
                try:
                    evt = q.get(timeout=25)
                except Exception:
                    yield ": ping\n\n"
                    continue
                data = evt["data"]
                if evt["type"].startswith("appointment") and data:
                    data = booking.enrich(data, db.load_salon(sid, active_only=False))
                yield f"data: {json.dumps({**evt, 'data': data})}\n\n"
        finally:
            db.unsubscribe(q)

    return Response(stream(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ====================================================================== site admin

@app.get("/api/admin/overview")
def admin_overview():
    salons = []
    for row in db._q("SELECT id FROM salons ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC"):
        s = db.load_salon(row["id"])
        owner = db.get_user(s["ownerId"]) if s["ownerId"] else None
        n = db._one("SELECT COUNT(*) AS n FROM appointments WHERE salon_id=? AND status='booked'", (s["id"],))["n"]
        salons.append({
            **{k: s[k] for k in ("id", "slug", "name", "phone", "whatsapp", "email", "address", "city", "state", "zip",
                                 "description", "status", "statusNote", "createdAt", "lat", "lng")},
            "owner": {k: owner[k] for k in ("name", "email", "phone")} if owner else None,
            "services": [{"name": x["name"], "category": CATEGORY_NAMES.get(x["category"], ""), "priceText": price_text(x)}
                         for x in s["services"]],
            "team": [x["name"] for x in s["stylists"]], "bookings": n,
        })
    counts = {r["role"]: r["n"] for r in db._q("SELECT role, COUNT(*) AS n FROM users GROUP BY role")}
    return jsonify(salons=salons, users=counts,
                   pending=len([s for s in salons if s["status"] == "pending"]),
                   approved=len([s for s in salons if s["status"] == "approved"]))


@app.post("/api/admin/salons/<int:salon_id>/status")
def admin_salon_status(salon_id):
    b = body()
    status = b.get("status")
    if status not in ("approved", "rejected", "suspended", "pending"):
        return bad("Unknown status.")
    s = db.load_salon(salon_id, active_only=False)
    if not s:
        return bad("Not found", 404)
    note = clean(b.get("note"), 300) or None
    s = db.set_salon_status(salon_id, status, note)
    use_salon(s)
    text = {"approved": ("🎉 Your salon is live!", f"{s['name']} is now listed and customers can book online."),
            "rejected": ("Your salon was not approved", note or "Please check your details and contact us."),
            "suspended": ("Your salon listing is paused", note or "Please contact us."),
            "pending": ("Your salon is back under review", note or "")}[status]
    db.add_notification(s["id"], "status", text[0], text[1], link="#salon")
    if s["whatsapp"]:
        whatsapp.send(s["whatsapp"], f"{text[0]}\n{text[1]}", kind=f"owner-{status}", audience="owner", salon_id=s["id"])
    return jsonify(ok=True, status=status)


@app.post("/api/admin/reset")
def admin_reset():
    receptionist.sessions.clear()
    db.reset()
    return jsonify(ok=True)


@app.errorhandler(404)
def not_found(e):
    if request.path.startswith("/api/"):
        return bad("Not found", 404)
    page = FRONTEND / "404.html"
    return (send_from_directory(FRONTEND, "404.html"), 404) if page.exists() else (str(e), 404)


# ====================================================================== start

db.init()

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    port = int(os.environ.get("PORT") or 8080)
    if "--port" in sys.argv:  # python backend/app.py --port 8081
        port = int(sys.argv[sys.argv.index("--port") + 1])
    print(f"\n  {PLATFORM['name']} running at http://localhost:{port}")
    print(f"  Find salons:      http://localhost:{port}/")
    print(f"  Log in / sign up: http://localhost:{port}/login.html")
    print(f"  Owner dashboard:  http://localhost:{port}/dashboard/")
    print(f"  AI receptionist:  {'Gemini (' + gemini.model() + ')' if gemini.enabled() else 'built-in rules (add GEMINI_API_KEY to .env to use Gemini)'}")
    print(f"  WhatsApp:         {'sent with the WhatsApp Cloud API' if whatsapp.ready() else 'simulated (add WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to .env to send real messages)'}\n")
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=port, debug=False, threaded=True)
