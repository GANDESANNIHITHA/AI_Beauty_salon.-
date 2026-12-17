"""SQLite database for the platform: accounts and logins, salons with their
services and team, appointments, AI calls and chats with transcripts,
follow-ups, owner alerts, text and WhatsApp messages, and website messages.

Every change is broadcast to open dashboards through `subscribe()`.
The database file is data/beauty.db (or DATA_DIR/beauty.db). Sample data comes
from backend/sample_data.py.
"""

import hashlib
import hmac
import json
import os
import queue
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from backend.models import (
    DEFAULT_HOURS, DEFAULT_POLICIES, DEFAULT_SETTINGS, SCHEMA, appointment_record, call_record, catalog_entry,
    followup_record, has_salon, history_record, notification_record, salon, salon_record, service_record,
    sms_record, stylist_record, use_salon, user_record,
)

DB_VERSION = "6"  # bump to rebuild old demo databases with fresh sample data

_lock = threading.RLock()
_conn = None
_subscribers = []


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def iso_to_local(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone().replace(tzinfo=None)


def local_day(iso):
    d = iso_to_local(iso)
    return f"{d.year:04d}-{d.month:02d}-{d.day:02d}"


def norm_phone(p):
    if not p:
        return None
    d = "".join(ch for ch in str(p) if ch.isdigit())
    if len(d) == 11 and d[0] == "1":
        d = d[1:]
    return d if len(d) >= 7 else None


def _current_salon_id():
    return salon()["id"] if has_salon() else None


# ---------------------------------------------------------------- live updates

def subscribe(salon_id=None):
    """A queue of change events. salon_id limits it to one salon (None = everything)."""
    q = queue.Queue(maxsize=500)
    q.salon_id = salon_id
    with _lock:
        _subscribers.append(q)
    return q


def unsubscribe(q):
    with _lock:
        if q in _subscribers:
            _subscribers.remove(q)


def emit(event_type, data, salon_id=None):
    salon_id = salon_id if salon_id is not None else (data or {}).get("salonId") if isinstance(data, dict) else None
    if salon_id is None:
        salon_id = _current_salon_id()
    evt = {"type": event_type, "data": data, "at": now_iso(), "salonId": salon_id}
    with _lock:
        for q in list(_subscribers):
            if q.salon_id is not None and salon_id is not None and q.salon_id != salon_id:
                continue
            try:
                q.put_nowait(evt)
            except queue.Full:
                pass


# ---------------------------------------------------------------- connection

def init(data_dir=None):
    """Open (and if needed create or rebuild) the database."""
    global _conn
    folder = Path(data_dir or os.environ.get("DATA_DIR") or Path(__file__).resolve().parent.parent / "data")
    folder.mkdir(parents=True, exist_ok=True)
    with _lock:
        if _conn:
            _conn.close()
        path = folder / "beauty.db"
        _conn = sqlite3.connect(path, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        row = None
        try:
            row = _conn.execute("SELECT value FROM meta WHERE key='version'").fetchone()
        except sqlite3.OperationalError:
            pass
        if not row or row["value"] != DB_VERSION:
            # Old layout: start over with the new schema and fresh sample data.
            tables = [r[0] for r in _conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            for t in tables:
                _conn.execute(f"DROP TABLE IF EXISTS {t}")
            _conn.executescript(SCHEMA)
            _rebuild()
        else:
            _conn.executescript(SCHEMA)


def _q(sql, args=()):
    with _lock:
        return _conn.execute(sql, args).fetchall()


def _one(sql, args=()):
    with _lock:
        return _conn.execute(sql, args).fetchone()


def _write(sql, args=()):
    with _lock:
        cur = _conn.execute(sql, args)
        _conn.commit()
        return cur


def next_id(prefix):
    with _lock:
        row = _conn.execute("SELECT value FROM counters WHERE prefix=?", (prefix,)).fetchone()
        value = (row["value"] if row else 1000) + 1
        _conn.execute("INSERT OR REPLACE INTO counters(prefix, value) VALUES (?, ?)", (prefix, value))
        _conn.commit()
        return f"{prefix}{value}"


# ---------------------------------------------------------------- passwords, users & sessions

PBKDF2_ROUNDS = 240_000


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ROUNDS)
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${salt.hex()}${digest.hex()}"


def check_password(password, stored):
    try:
        _, rounds, salt, digest = stored.split("$")
        test = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds))
        return hmac.compare_digest(test.hex(), digest)
    except (ValueError, AttributeError):
        return False


def create_user(role, name, email, password, phone=None, whatsapp_opt_in=True):
    cur = _write("""INSERT INTO users(role, name, email, phone, password_hash, whatsapp_opt_in, created_at)
                    VALUES (?,?,?,?,?,?,?)""",
                 (role, name.strip(), email.strip().lower(), norm_phone(phone), hash_password(password),
                  1 if whatsapp_opt_in else 0, now_iso()))
    return get_user(cur.lastrowid)


def get_user(user_id):
    r = _one("SELECT * FROM users WHERE id=?", (user_id,))
    return user_record(r) if r else None


def find_user_login(email):
    """(user, password_hash) for a login attempt."""
    r = _one("SELECT * FROM users WHERE email=?", (str(email or "").strip().lower(),))
    return (user_record(r), r["password_hash"]) if r else (None, None)


def update_user(user_id, name=None, phone=None, whatsapp_opt_in=None, password=None):
    sets, args = [], []
    if name is not None:
        sets.append("name=?"); args.append(name.strip())
    if phone is not None:
        sets.append("phone=?"); args.append(norm_phone(phone))
    if whatsapp_opt_in is not None:
        sets.append("whatsapp_opt_in=?"); args.append(1 if whatsapp_opt_in else 0)
    if password is not None:
        sets.append("password_hash=?"); args.append(hash_password(password))
    if sets:
        _write(f"UPDATE users SET {', '.join(sets)} WHERE id=?", (*args, user_id))
    return get_user(user_id)


def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(user_id, seconds):
    token = secrets.token_hex(32)
    _write("INSERT INTO sessions VALUES (?,?,?)", (_token_hash(token), user_id, time.time() + seconds))
    return token


def session_user(token):
    if not token:
        return None
    r = _one("SELECT * FROM sessions WHERE token_hash=?", (_token_hash(token),))
    if not r:
        return None
    if r["expires"] < time.time():
        _write("DELETE FROM sessions WHERE token_hash=?", (r["token_hash"],))
        return None
    return get_user(r["user_id"])


def end_session(token):
    if token:
        _write("DELETE FROM sessions WHERE token_hash=?", (_token_hash(token),))


# ---------------------------------------------------------------- salons

def slugify(name):
    base = re.sub(r"[^a-z0-9]+", "-", re.sub(r"['’]", "", name.lower())).strip("-")[:50] or "salon"
    slug, n = base, 2
    while _one("SELECT 1 FROM salons WHERE slug=?", (slug,)):
        slug, n = f"{base}-{n}", n + 1
    return slug


def load_salon(key, active_only=True):
    """A salon dict by id or slug (None if missing). Services and stylists are included."""
    if isinstance(key, int) or (isinstance(key, str) and key.isdigit()):
        row = _one("SELECT * FROM salons WHERE id=?", (int(key),))
    else:
        row = _one("SELECT * FROM salons WHERE slug=?", (key,))
    if not row:
        return None
    flt = " AND active=1" if active_only else ""
    services = [service_record(r) for r in _q(f"SELECT * FROM services WHERE salon_id=?{flt} ORDER BY sort, rowid", (row["id"],))]
    stylists = [stylist_record(r) for r in _q(f"SELECT * FROM stylists WHERE salon_id=?{flt} ORDER BY sort, rowid", (row["id"],))]
    return salon_record(row, services, stylists)


def salon_for_owner(user_id):
    r = _one("SELECT id FROM salons WHERE owner_id=? ORDER BY id LIMIT 1", (user_id,))
    return load_salon(r["id"]) if r else None


def salon_by_phone_line(number):
    p = norm_phone(number)
    if p:
        for r in _q("SELECT id, twilio_number FROM salons WHERE twilio_number IS NOT NULL AND twilio_number != ''"):
            if norm_phone(r["twilio_number"]) == p:
                return load_salon(r["id"])
    return None


def list_salons(status="approved"):
    rows = _q("SELECT id FROM salons" + (" WHERE status=?" if status else "") + " ORDER BY id", (status,) if status else ())
    return [load_salon(r["id"]) for r in rows]


SALON_FIELDS = {"name": "name", "phone": "phone", "whatsapp": "whatsapp", "email": "email", "address": "address",
                "city": "city", "state": "state", "zip": "zip", "lat": "lat", "lng": "lng", "landmark": "landmark",
                "parking": "parking", "description": "description", "image": "image", "twilioNumber": "twilio_number"}


def create_salon(owner_id, fields, hours=None, policies=None, status="pending", seed_services=(), seed_stylists=()):
    cur = _write(
        """INSERT INTO salons(owner_id, slug, name, phone, whatsapp, email, address, city, state, zip, lat, lng,
           landmark, parking, description, image, hours_json, policies_json, settings_json, twilio_number, status, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (owner_id, fields.get("slug") or slugify(fields["name"]), fields["name"], fields.get("phone"), fields.get("whatsapp"),
         fields.get("email"), fields["address"], fields.get("city"), fields.get("state"), fields.get("zip"),
         fields.get("lat"), fields.get("lng"), fields.get("landmark") or "", fields.get("parking") or "",
         fields.get("description") or "", fields.get("image"), json.dumps(hours or DEFAULT_HOURS),
         json.dumps({**DEFAULT_POLICIES, **(policies or {})}), json.dumps(DEFAULT_SETTINGS), fields.get("twilioNumber"),
         status, fields.get("createdAt") or now_iso()))
    sid = cur.lastrowid
    for i, svc in enumerate(seed_services):
        save_service(sid, svc, sort=i)
    for i, st in enumerate(seed_stylists):
        save_stylist(sid, st, sort=i)
    return load_salon(sid)


def update_salon(salon_id, fields=None, hours=None, policies=None):
    sets, args = [], []
    for k, col in SALON_FIELDS.items():
        if fields and k in fields:
            sets.append(f"{col}=?"); args.append(fields[k])
    if hours is not None:
        sets.append("hours_json=?"); args.append(json.dumps(hours))
    if policies is not None:
        current = load_salon(salon_id, active_only=False)["policies"]
        sets.append("policies_json=?"); args.append(json.dumps({**current, **policies}))
    if sets:
        _write(f"UPDATE salons SET {', '.join(sets)} WHERE id=?", (*args, salon_id))
    s = load_salon(salon_id)
    emit("salon.updated", {"id": salon_id}, salon_id=salon_id)
    return s


def set_salon_status(salon_id, status, note=None):
    _write("UPDATE salons SET status=?, status_note=? WHERE id=?", (status, note, salon_id))
    emit("salon.status", {"id": salon_id, "status": status, "note": note}, salon_id=salon_id)
    return load_salon(salon_id)


def save_service(salon_id, svc, sort=None):
    """Add or update one service. svc: {id?, name, category, duration, price, description, ...extras}."""
    sid = svc.get("id") or next_id("custom-")
    extra = {k: svc[k] for k in ("note", "short", "consultationRequired") if svc.get(k)}
    existing = _one("SELECT sort FROM services WHERE salon_id=? AND id=?", (salon_id, sid))
    if sort is None:
        sort = existing["sort"] if existing else (_one("SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM services WHERE salon_id=?", (salon_id,))["n"])
    _write("""INSERT OR REPLACE INTO services(salon_id, id, name, category, duration, price_json, description, extra_json, sort, active)
              VALUES (?,?,?,?,?,?,?,?,?,1)""",
           (salon_id, sid, svc["name"], svc["category"], int(svc["duration"]), json.dumps(svc["price"]),
            svc.get("description") or "", json.dumps(extra), sort))
    return sid


def remove_service(salon_id, service_id):
    _write("UPDATE services SET active=0 WHERE salon_id=? AND id=?", (salon_id, service_id))


def save_stylist(salon_id, st, sort=None):
    sid = st.get("id") or next_id("st")
    existing = _one("SELECT sort FROM stylists WHERE id=?", (sid,))
    if sort is None:
        sort = existing["sort"] if existing else (_one("SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM stylists WHERE salon_id=?", (salon_id,))["n"])
    _write("""INSERT OR REPLACE INTO stylists(id, salon_id, name, title, color, days_json, services_json, sort, active)
              VALUES (?,?,?,?,?,?,?,?,1)""",
           (sid, salon_id, st["name"].strip(), st.get("title") or "", st.get("color") or "#8a7f73",
            json.dumps(sorted(set(int(d) for d in st["days"]))), json.dumps(list(dict.fromkeys(st["services"]))), sort))
    return sid


def remove_stylist(salon_id, stylist_id):
    _write("UPDATE stylists SET active=0 WHERE salon_id=? AND id=?", (salon_id, stylist_id))


# ---------------------------------------------------------------- receptionist settings (current salon)

def settings():
    return dict(salon()["settings"]) if has_salon() else dict(DEFAULT_SETTINGS)


def update_settings(patch):
    s = settings()
    for k in DEFAULT_SETTINGS:
        if k in patch:
            s[k] = patch[k]
    _write("UPDATE salons SET settings_json=? WHERE id=?", (json.dumps(s), salon()["id"]))
    salon()["settings"] = s
    emit("settings", s)
    return s


# ---------------------------------------------------------------- appointments

def _histories(ids):
    if not ids:
        return {}
    out = {}
    marks = ",".join("?" * len(ids))
    for r in _q(f"SELECT * FROM appointment_history WHERE appointment_id IN ({marks}) ORDER BY rowid", tuple(ids)):
        out.setdefault(r["appointment_id"], []).append(history_record(r))
    return out


def all_appointments(salon_id="current", customer_id=None):
    """Appointments of one salon (default: the current salon), or of one customer."""
    if customer_id is not None:
        rows = _q("SELECT * FROM appointments WHERE customer_id=? ORDER BY date, start", (customer_id,))
    else:
        sid = _current_salon_id() if salon_id == "current" else salon_id
        rows = _q("SELECT * FROM appointments" + (" WHERE salon_id=?" if sid is not None else "") + " ORDER BY rowid",
                  (sid,) if sid is not None else ())
    hist = _histories([r["id"] for r in rows])
    return [appointment_record(r, hist.get(r["id"], [])) for r in rows]


def get_appointment(appt_id):
    r = _one("SELECT * FROM appointments WHERE id=?", (appt_id,))
    if not r:
        return None
    return appointment_record(r, _histories([appt_id]).get(appt_id, []))


def insert_appointment(a, emit_event=True):
    with _lock:
        _conn.execute(
            """INSERT INTO appointments(id, salon_id, customer_id, customer_name, phone, service_id, stylist_id, date, start,
               duration, status, source, call_id, notes, whatsapp, created_at, updated_at, seed)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (a["id"], a["salonId"], a.get("customerId"), a["customerName"], a["phone"], a["serviceId"], a["stylistId"],
             a["date"], a["start"], a["duration"], a["status"], a["source"], a.get("callId"), a.get("notes") or "",
             0 if a.get("whatsapp") is False else 1, a["createdAt"], a["updatedAt"], 1 if a.get("seed") else 0))
        for h in a["history"]:
            _conn.execute("INSERT INTO appointment_history VALUES (?,?,?,?,?)",
                          (a["id"], h["at"], h["action"], h["by"], json.dumps(h["from"]) if h.get("from") else None))
        _conn.commit()
    if emit_event:
        emit("appointment.created", get_appointment(a["id"]))


def change_appointment(appt_id, fields, history_entry, event_type):
    cols = {"date": "date", "start": "start", "stylistId": "stylist_id", "status": "status"}
    sets = ", ".join(f"{cols[k]}=?" for k in fields) + ", updated_at=?"
    with _lock:
        _conn.execute(f"UPDATE appointments SET {sets} WHERE id=?", (*fields.values(), history_entry["at"], appt_id))
        _conn.execute("INSERT INTO appointment_history VALUES (?,?,?,?,?)",
                      (appt_id, history_entry["at"], history_entry["action"], history_entry["by"],
                       json.dumps(history_entry["from"]) if history_entry.get("from") else None))
        _conn.commit()
    a = get_appointment(appt_id)
    emit(event_type, a)
    return a


def link_appointments_to_customer(user_id, phone):
    """Seed helper: attach a customer's past bookings (by phone) to their account."""
    p = norm_phone(phone)
    if p:
        _write("UPDATE appointments SET customer_id=? WHERE substr(phone, -10)=?", (user_id, p[-10:]))


# ---------------------------------------------------------------- calls & chats

def _turns(call_ids):
    if not call_ids:
        return {}
    out = {}
    marks = ",".join("?" * len(call_ids))
    for r in _q(f"SELECT * FROM call_turns WHERE call_id IN ({marks}) ORDER BY rowid", tuple(call_ids)):
        out.setdefault(r["call_id"], []).append({"from": r["speaker"], "text": r["text"], "at": r["at"]})
    return out


def create_call(caller_phone, channel, external_id, greeting_mode, caller_name, engine):
    call_id = next_id("C")
    _write("""INSERT INTO calls(id, salon_id, caller_phone, caller_name, channel, external_id, greeting_mode, status,
              outcome, summary, actions_json, engine, started_at) VALUES (?,?,?,?,?,?,?,'active','in progress','','[]',?,?)""",
           (call_id, salon()["id"], norm_phone(caller_phone), caller_name, channel, external_id, greeting_mode, engine, now_iso()))
    c = get_call(call_id)
    emit("call.started", c)
    return c


def get_call(call_id):
    r = _one("SELECT * FROM calls WHERE id=?", (call_id,))
    return call_record(r, _turns([call_id]).get(call_id, [])) if r else None


def find_call_by_external_id(external_id):
    r = _one("SELECT id FROM calls WHERE external_id=?", (external_id,))
    return get_call(r["id"]) if r else None


def all_calls(salon_id="current"):
    sid = _current_salon_id() if salon_id == "current" else salon_id
    rows = _q("SELECT * FROM calls WHERE salon_id=? ORDER BY started_at, rowid", (sid,))
    turns = _turns([r["id"] for r in rows])
    return [call_record(r, turns.get(r["id"], [])) for r in rows]


def add_turn(call_id, speaker, text):
    _write("INSERT INTO call_turns VALUES (?,?,?,?)", (call_id, speaker, text, now_iso()))
    emit("call.updated", {"id": call_id})


def update_call(call_id, **patch):
    cols = {"callerPhone": "caller_phone", "callerName": "caller_name", "status": "status", "outcome": "outcome",
            "summary": "summary", "actions": "actions_json", "endedAt": "ended_at", "engine": "engine"}
    if not patch:
        return
    values = [json.dumps(v) if k == "actions" else v for k, v in patch.items()]
    _write(f"UPDATE calls SET {', '.join(cols[k] + '=?' for k in patch)} WHERE id=?", (*values, call_id))
    emit("call.updated", {"id": call_id})


# ---------------------------------------------------------------- follow-ups

def create_followup(ftype, title, summary, caller_name=None, phone=None, details=None, call_id=None, salon_id=None):
    fid = next_id("F")
    sid = salon_id if salon_id is not None else _current_salon_id()
    _write("""INSERT INTO followups(id, salon_id, type, title, summary, caller_name, phone, details_json, call_id, status, created_at)
              VALUES (?,?,?,?,?,?,?,?,?,'open',?)""",
           (fid, sid, ftype, title, summary, caller_name, norm_phone(phone), json.dumps(details or {}), call_id, now_iso()))
    f = followup_record(_one("SELECT * FROM followups WHERE id=?", (fid,)))
    emit("followup.created", f, salon_id=sid)
    return f


def update_followup(fid, status, salon_id):
    row = _one("SELECT * FROM followups WHERE id=? AND salon_id=?", (fid, salon_id))
    if not row:
        return None
    status = "done" if status == "done" else "open"
    _write("UPDATE followups SET status=?, resolved_at=? WHERE id=?", (status, now_iso() if status == "done" else None, fid))
    f = followup_record(_one("SELECT * FROM followups WHERE id=?", (fid,)))
    emit("followup.updated", f, salon_id=salon_id)
    return f


def all_followups(salon_id="current"):
    sid = _current_salon_id() if salon_id == "current" else salon_id
    return [followup_record(r) for r in _q("SELECT * FROM followups WHERE salon_id=? ORDER BY created_at DESC", (sid,))]


# ---------------------------------------------------------------- owner alerts

def add_notification(salon_id, ntype, title, body, link=None):
    cur = _write("INSERT INTO notifications(salon_id, type, title, body, link, created_at) VALUES (?,?,?,?,?,?)",
                 (salon_id, ntype, title, body, link, now_iso()))
    n = notification_record(_one("SELECT * FROM notifications WHERE id=?", (cur.lastrowid,)))
    emit("notification", n, salon_id=salon_id)
    return n


def notifications(salon_id, limit=50):
    return [notification_record(r) for r in
            _q("SELECT * FROM notifications WHERE salon_id=? ORDER BY id DESC LIMIT ?", (salon_id, limit))]


def mark_notifications_read(salon_id):
    _write("UPDATE notifications SET read_at=? WHERE salon_id=? AND read_at IS NULL", (now_iso(), salon_id))


# ---------------------------------------------------------------- text & WhatsApp messages, website messages

def add_sms(to, body, kind="info", status="simulated", provider="simulated", appointment_id=None,
            channel="sms", audience="customer", salon_id=None):
    sid = next_id("S")
    _write("""INSERT INTO sms(id, salon_id, channel, audience, to_phone, body, kind, status, provider, appointment_id, created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
           (sid, salon_id if salon_id is not None else _current_salon_id(), channel, audience, norm_phone(to), body,
            kind, status, provider, appointment_id, now_iso()))
    rec = sms_record(_one("SELECT * FROM sms WHERE id=?", (sid,)))
    emit("sms.created", rec, salon_id=rec["salonId"])
    return rec


def update_sms(sid, status, provider_id=None, error=None):
    _write("UPDATE sms SET status=?, provider_id=?, error=? WHERE id=?", (status, provider_id, error, sid))
    rec = sms_record(_one("SELECT * FROM sms WHERE id=?", (sid,)))
    emit("sms.updated", rec, salon_id=rec["salonId"])


def recent_sms(limit=60, salon_id="current"):
    sid = _current_salon_id() if salon_id == "current" else salon_id
    return [sms_record(r) for r in _q("SELECT * FROM sms WHERE salon_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?", (sid, limit))]


def sms_to(phone, salon_id=None):
    p = norm_phone(phone)
    if not p:
        return []
    sql = "SELECT * FROM sms WHERE substr(to_phone, -10) = ? AND audience='customer'"
    args = [p[-10:]]
    if salon_id is not None:
        sql += " AND salon_id=?"
        args.append(salon_id)
    return [sms_record(r) for r in _q(sql + " ORDER BY rowid", tuple(args))]


def messages_for_appointments(appt_ids):
    if not appt_ids:
        return []
    marks = ",".join("?" * len(appt_ids))
    return [sms_record(r) for r in _q(f"SELECT * FROM sms WHERE audience='customer' AND appointment_id IN ({marks}) ORDER BY rowid DESC", tuple(appt_ids))]


def add_lead(name, email, phone, topic, message, salon_id=None):
    lid = next_id("L")
    _write("INSERT INTO leads VALUES (?,?,?,?,?,?,?,?)", (lid, salon_id, name, email, phone, topic, message, now_iso()))
    return lid


# ---------------------------------------------------------------- reset & sample data

def reset():
    """Back to the sample salons, accounts, calendars and history. People logged in to a
    sample account stay logged in (matched by email); everyone else is logged out."""
    with _lock:
        keep = _conn.execute("""SELECT s.token_hash, s.expires, u.email FROM sessions s JOIN users u ON u.id = s.user_id""").fetchall()
        tables = [r[0] for r in _conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        for t in tables:
            _conn.execute(f"DROP TABLE IF EXISTS {t}")
        _conn.executescript(SCHEMA)
        _rebuild()
        for k in keep:
            u = _conn.execute("SELECT id FROM users WHERE email=?", (k["email"],)).fetchone()
            if u:
                _conn.execute("INSERT INTO sessions VALUES (?,?,?)", (k["token_hash"], u["id"], k["expires"]))
        _conn.commit()
    emit("reset", {})


def _rebuild():
    from backend import sample_data
    with _lock:
        _conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES ('version', ?)", (DB_VERSION,))
        _conn.commit()
        sample_data.seed(datetime.now())
