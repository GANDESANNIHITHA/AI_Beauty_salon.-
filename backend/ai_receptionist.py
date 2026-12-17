"""The AI receptionist. It answers phone calls and website chats, works out what
the customer needs, checks the live calendar, books / moves / cancels
appointments, sends WhatsApp confirmations, and hands anything it should not handle to the
salon team with a short summary.

Two engines share the same booking rules and records:

* Gemini (when GEMINI_API_KEY is set): Google's model holds the conversation
  and calls the salon's tools (find open times, book, verify and change a
  booking, send a request to the team). See integrations/gemini.py.
* Built-in rules (always available, no API key): the conversation manager
  below. It is also the fallback if Gemini can't be reached mid-call.

Public API: start_call(), handle_turn(), end_call(), greeting_mode().
"""

import logging
import os
import re
from datetime import datetime

from backend import booking
from backend import database as db
from backend.booking import BookingError
from backend.models import CATEGORY_NAMES, price_text, salon, service, spoken_name, stylist, use_salon
from integrations import calendar as cal
from integrations import gemini
from integrations import notify

log = logging.getLogger("receptionist")

sessions = {}
ANYTHING_ELSE = "Is there anything else I can help you with?"
BY = "ai-receptionist"


# ====================================================================== language understanding

WEEKDAY_WORDS = {"sunday": 0, "monday": 1, "tuesday": 2, "tues": 2, "wednesday": 3, "weds": 3, "thursday": 4,
                 "thurs": 4, "friday": 5, "saturday": 6}
MONTH_WORDS = {"jan": 0, "feb": 1, "mar": 2, "apr": 3, "may": 4, "jun": 5, "jul": 6, "aug": 7, "sep": 8,
               "sept": 8, "oct": 9, "nov": 10, "dec": 11}
NUM_WORDS = {"zero": 0, "oh": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
             "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
             "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20,
             "thirty": 30, "forty": 40, "fifty": 50}


def norm(text):
    """Lower-case, unify apostrophes, 'p.m.' -> 'pm', drop punctuation."""
    s = str(text or "").lower()
    s = re.sub(r"[’‘`]", "'", s)
    s = re.sub(r"\b([ap])\.\s?m\b\.?", r"\1m", s)
    s = re.sub(r"(\d)\.(\d)", r"\1:\2", s)
    s = re.sub(r"[^a-z0-9:'/$\s-]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def numeric(t):
    """Like norm() but spoken numbers become digits: 'two thirty' -> '2:30'."""
    n = re.sub(r"\bo'?clock\b", "", t)
    n = re.sub(r"\b(noon|midday)\b", "12:00 pm", n)
    # "the first one", "that one", "no one" are not the number 1.
    n = re.sub(r"\b(first|second|third|last|other|that|this|the|later|earlier|early|late|either|which|any|every|no|"
               r"some|each|good|morning|afternoon) one\b", r"\1 onex", n)
    n = re.sub(r"(\d(?:\s*[ap]m)?) one\b", r"\1 onex", n)  # "the 2:30 one"
    n = re.sub(r"\b[a-z]+\b", lambda m: str(NUM_WORDS[m.group(0)]) if m.group(0) in NUM_WORDS and m.group(0) != "oh" else m.group(0), n)
    n = re.sub(r"\bonex\b", "one", n)
    n = re.sub(r"(?<![:\d])\b(20|30|40|50) ([1-9])\b", lambda m: str(int(m.group(1)) + int(m.group(2))), n)
    n = re.sub(r"\b(1[0-2]|[1-9]) (00|15|30|45)\b", r"\1:\2", n)
    return re.sub(r"\s+", " ", n).strip()


RX = {
    "human": r"\b(speak|talk|chat)\s+(to|with)\s+(a |an |the |someone|somebody|anyone|person|human|real|staff|manager|owner|stylist|receptionist|team)|\b(real person|human|operator|representative|front desk)\b|\bthe manager\b",
    "complaint": r"\b(complain|complaint|unhappy|not happy|upset|terrible|awful|horrible|bad experience|disappointed|ruined|botched|refund|messed up|unacceptable|rude)\b",
    "priceException": r"\b(discount|cheaper|price match|coupon|lower (the )?price|negotiate|waive|special price|better price|any deals?)\b",
    "group": r"\b(bridal|bride|brides|wedding|bridesmaids?|group|party of|prom|quincea|for (\d+|two|three|four|five|six|seven|eight|nine|ten) (people|of us|ladies|girls|women|guests))\b|\b(bridal|wedding|birthday|bachelorette) party\b",
    "cancel": r"\bcancel(l?ing|l?ed)?\b",
    "reschedule": r"\b(reschedul\w*|move|change|push|switch|shift)\b.{0,40}\b(appointment|booking|appt|time|it|day)\b|\breschedul",
    "walkin": r"\bwalk[\s-]?ins?\b|\bjust (come|stop|drop) (in|by)\b|\bdrop[\s-]?in\b",
    "hours": r"\b(hours|what time do you|when do you|are you open|you open|open (on|today|tomorrow|until|till|late|now)|clos(e|es|ing)|opening time)\b",
    "location": r"\b(where are you|where is the salon|where's the salon|address|located|location|directions|how do i get there|find you)\b",
    "parking": r"\bpark(ing)?\b",
    "price": r"\b(how much|price|prices|pricing|cost|costs|charge|rates?|expensive|fee)\b",
    "services": r"\b(what services|which services|services do you|what do you offer|do you offer|your services|service menu|menu)\b",
    "book": r"\b(book|booking|appointment|appt|schedule|available|availability|openings?|slot|reserve|come in|get (a|an|my|in)|need (a|an)|want (a|an)|like (a|an)|fit me in|squeeze me in)\b",
    "bye": r"\b(bye|goodbye|good bye|that's all|that is all|that's it|that's everything|nothing else|no thanks|no thank you|hang up|i'm good|im good|all set|have a good)\b",
    "thanks": r"\b(thanks|thank you|thank u|appreciate it)\b",
}
RX = {k: re.compile(v) for k, v in RX.items()}


def intents(t):
    return {k: bool(r.search(t)) for k, r in RX.items()}


YES = re.compile(r"^(yes|yeah|yea|yep|yup|ya|sure|ok|okay|correct|right|perfect|absolutely|definitely|please|sounds good|sounds great|that works|that'?s fine|fine|go ahead|do it|book it|great|alright|all right|of course|please do|confirm|that'?s right|that'?s correct|works for me|let'?s do (it|that)|i do|it is|that one)\b")
YES_ANY = re.compile(r"\b(yes|yeah|yep|sure|sounds good|that works|go ahead|book it|please do|let'?s do it|that'?s perfect)\b")
NO = re.compile(r"^(no|nope|nah|not really|no thanks|no thank you|don'?t|do not|never ?mind|nevermind|cancel that|wrong|that'?s wrong|that'?s not right|not that|neither)\b")


def is_yes(t):
    return bool(YES.search(t)) or (bool(YES_ANY.search(t)) and not NO.search(t))


def is_no(t):
    return bool(NO.search(t))


# Most specific first. A match only counts if the current salon offers that
# service; otherwise FALLBACKS name close alternatives it might offer instead.
SERVICE_PATTERNS = [(k, re.compile(v)) for k, v in [
    ("consultation", r"\bconsult(ation)?s?\b"),
    ("bridal_makeup", r"\bbrid(al|e)\b|\bwedding (makeup|hair|look)\b|\bmy wedding\b"),
    ("mehndi", r"\bmehe?n?di\b|\bhenna\b"),
    ("event_makeup", r"\b(party|event|prom|gala|photo ?shoot|glam)\b.*\bmake ?-?up\b|\bmake ?-?up\b.*\b(party|event|prom|gala)\b"),
    ("couples_massage", r"\bcouples?'? massages?\b|\bmassages? for (two|2|us)\b"),
    ("hot_stone", r"\bhot ?stones?\b"),
    ("deep_tissue", r"\bdeep ?tissue\b|\bsports massage\b"),
    ("aromatherapy", r"\baroma(therapy)?\b|\bessential oils?\b|\bayurved(a|ic)\b"),
    ("spa_package", r"\bspa (package|day)\b|\bhalf ?-?day spa\b"),
    ("body_scrub", r"\bbody (scrub|wrap|polish)\b|\bscrub\b"),
    ("swedish_massage", r"\bswedish\b|\brelax(ing|ation)? massage\b|\bmassages?\b"),
    ("hydrafacial", r"\bhydra ?-?facials?\b"),
    ("anti_aging_facial", r"\banti ?-?(aging|ageing|wrinkle)\b"),
    ("acne_facial", r"\bacne\b|\bbreakouts?\b|\bclarifying\b"),
    ("chemical_peel", r"\b(chemical )?peels?\b"),
    ("facial", r"\bfacials?\b|\bskin ?care\b|\bclean ?-?up\b"),
    ("lash_lift", r"\blash (lift|tint)\b"),
    ("lash_extensions", r"\b(lash|eyelash)(es)? ?(extensions?)?\b"),
    ("threading", r"\bthread(ing)?\b|\beyebrows?\b|\bbrows?\b"),
    ("waxing", r"\bwax(ing)?\b"),
    ("nail_art", r"\bnail (art|extensions?|designs?)\b|\bacrylics?\b"),
    ("gel_nails", r"\bgel\b|\bshellac\b"),
    ("pedicure", r"\bpedi(cure)?s?\b|\btoes?\b"),
    ("manicure", r"\bmani(cure)?s?\b|\bnails?\b"),
    ("makeup", r"\bmake ?-?up\b"),
    ("keratin", r"\bkeratin\b|\bsmoothing\b|\bstraighten(ing)?\b"),
    ("hair_spa", r"\bhair spa\b|\bhair (mask|treatment)\b|\bscalp\b"),
    ("hot_towel_shave", r"\bshaves?\b|\bhot towel\b"),
    ("beard_trim", r"\bbeards?\b"),
    ("balayage", r"\bbal(a|l)?y(a|e)ge?\b|\bbalayage\b|\bbali age\b"),
    ("highlights", r"\bhigh ?lights?\b|\bfoils?\b|\blowlights?\b"),
    ("updo", r"\bup ?-?dos?\b|\bspecial occasion\b|\bformal (style|hair)\b"),
    ("mens", r"\b(men'?s|mans?'?s?|male|gentleman'?s|guy'?s) (cut|haircut|hair ?cut)\b|\bbuzz ?cut\b|\bfade\b|\bbarber\b"),
    ("kids", r"\b(kids?|kid's|child|child's|children|children's|son|son's|daughter|daughter's|toddler|boy|boy's)\b.*\b(cut|haircut|hair ?cut|trim)\b"),
    ("color", r"\bcolou?r(ing|ed)?\b|\bdye\b|\broots?\b|\btouch ?up\b|\bgr[ae]y coverage\b|\btint\b"),
    ("blowout", r"\bblow ?-?outs?\b|\bblow ?-?dr(y|ies)\b|\bblowdry\b|\bstyling\b"),
    ("haircut", r"\bhair ?cuts?\b|\bcuts?\b|\btrims?\b|\bbangs?\b"),
]]

FALLBACKS = {
    "haircut": ["mens"], "mens": ["haircut"], "kids": ["haircut"], "beard_trim": ["mens"],
    "bridal_makeup": ["event_makeup", "makeup", "updo"], "event_makeup": ["makeup", "bridal_makeup"],
    "makeup": ["event_makeup", "bridal_makeup"], "updo": ["bridal_makeup", "blowout"],
    "swedish_massage": ["aromatherapy", "deep_tissue", "hot_stone"], "aromatherapy": ["swedish_massage"],
    "deep_tissue": ["swedish_massage"], "hot_stone": ["swedish_massage"], "couples_massage": ["swedish_massage"],
    "spa_package": ["swedish_massage", "facial"], "body_scrub": ["spa_package"],
    "facial": ["hydrafacial", "anti_aging_facial", "acne_facial"], "hydrafacial": ["facial"],
    "anti_aging_facial": ["facial"], "acne_facial": ["facial"], "chemical_peel": ["facial"],
    "manicure": ["gel_nails"], "gel_nails": ["manicure"], "nail_art": ["gel_nails", "manicure"], "pedicure": ["manicure"],
    "lash_lift": ["lash_extensions"], "lash_extensions": ["lash_lift"], "threading": ["waxing"], "waxing": ["threading"],
    "hair_spa": ["keratin"], "keratin": ["hair_spa"], "highlights": ["balayage", "color"], "balayage": ["highlights", "color"],
    "color": ["highlights"], "blowout": ["updo"], "hot_towel_shave": ["beard_trim"],
}


def _offered(sid):
    if service(sid):
        return sid
    return next((alt for alt in FALLBACKS.get(sid, []) if service(alt)), None)


def parse_service(t):
    """The first service mentioned that this salon offers (or a close alternative it offers)."""
    for sid, r in SERVICE_PATTERNS:
        if r.search(t):
            hit = _offered(sid)
            if hit:
                return hit
    # A custom service the owner added: match its name.
    for x in salon()["services"]:
        if x["id"].startswith("custom") and re.search(rf"\b{re.escape(norm(x['name']))}\b", t):
            return x["id"]
    return None


def mentioned_unoffered(t):
    """A service the customer asked for that this salon doesn't offer at all (its catalog name)."""
    from backend.models import CATALOG
    for sid, r in SERVICE_PATTERNS:
        m = r.search(t)
        if m and not _offered(sid):
            return m.group(0) if sid in CATALOG else None
    return None


def parse_services(t):
    return list(dict.fromkeys(x for x in (_offered(sid) for sid, r in SERVICE_PATTERNS if r.search(t)) if x))


def staff_word():
    """What this salon's team members are called: stylist, therapist, barber..."""
    cats = [x["category"] for x in salon()["services"]]
    top = max(set(cats), key=cats.count) if cats else "hair"
    return {"hair": "stylist", "barber": "barber", "spa": "therapist", "skin": "esthetician",
            "nails": "nail technician", "events": "artist", "beauty": "artist"}.get(top, "specialist")


def salon_kind():
    cats = sorted({CATEGORY_NAMES.get(x["category"], "") for x in salon()["services"]} - {""})
    return f"a beauty business offering {listing([c.lower() for c in cats])}" if cats else "a beauty salon"


def examples():
    picks = [with_article(x) for x in salon()["services"] if not x["price"].get("free")][:3]
    return listing(picks) if len(picks) > 1 else (picks[0] if picks else "a haircut")


ANY_STYLIST = re.compile(r"\b(anyone|anybody|any one|no preference|don'?t have a preference|do not have a preference|doesn'?t matter|does not matter|don'?t care|whoever|any stylist|any therapist|any barber|any artist|either|either one|whichever|first available|no one in particular|nobody in particular|anyone'?s fine)\b")


def stylists_mentioned(t):
    return [st["id"] for st in salon()["stylists"] if re.search(rf"\b{st['name'].lower()}\b", t)]


def parse_stylist(t, answering_preference=False):
    """A stylist id, 'any', or None. When asked for a preference, a plain 'no' means anyone."""
    named = stylists_mentioned(t)
    if named:
        return named[0]
    if ANY_STYLIST.search(t):
        return "any"
    if answering_preference and (is_no(t) or re.search(r"\bnot really\b", t)):
        return "any"
    return None


def _safe_date(y, m, d):
    try:
        return datetime(y, m + 1, d).date()
    except ValueError:
        return None


def parse_date(t, now):
    today = cal.ymd(now)
    if re.search(r"\bday after tomorrow\b", t):
        return cal.add_days(today, 2)
    if re.search(r"\b(today|tonight|this (morning|afternoon|evening)|later today|right now)\b", t):
        return today
    if re.search(r"\btomorrow\b", t):
        return cal.add_days(today, 1)

    year = now.year

    def mk(m, d):
        dt = _safe_date(year, m, d)
        if not dt:
            return None
        s = cal.ymd(dt)
        if s < today:
            nxt = _safe_date(year + 1, m, d)
            s = cal.ymd(nxt) if nxt else None
        return s

    m = re.search(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b", t)
    if m:
        return mk(MONTH_WORDS[m.group(1)], int(m.group(2)))
    m = re.search(r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b", t)
    if m:
        return mk(MONTH_WORDS[m.group(2)], int(m.group(1)))
    m = re.search(r"\b(\d{1,2})/(\d{1,2})(?:/\d{2,4})?\b", t)
    if m:
        return mk(int(m.group(1)) - 1, int(m.group(2)))

    m = re.search(r"\b(next|this|coming)?\s*(sunday|monday|tuesday|tues|wednesday|weds|thursday|thurs|friday|saturday)s?\b", t)
    if m:
        w = WEEKDAY_WORDS[m.group(2)]
        diff = (w - cal.now_dow(now) + 7) % 7
        if diff == 0 and (m.group(1) == "next" or not cal.today_has_time(now)):
            diff = 7
        return cal.add_days(today, diff)
    if re.search(r"\b(this|the) weekend\b", t):
        diff = (6 - cal.now_dow(now) + 7) % 7
        return cal.add_days(today, 7 if diff == 0 and not cal.today_has_time(now) else diff)
    if re.search(r"\bnext week\b", t):
        return cal.add_days(today, ((8 - cal.now_dow(now)) % 7) or 7)

    m = re.search(r"\bthe (\d{1,2})(st|nd|rd|th)\b", t)
    if m:
        d = int(m.group(1))
        dt = _safe_date(year, now.month - 1, d)
        if dt and cal.ymd(dt) >= today:
            return cal.ymd(dt)
        ny, nm = (year + 1, 0) if now.month == 12 else (year, now.month)
        dt = _safe_date(ny, nm, d)
        return cal.ymd(dt) if dt else None
    return None


def to_min(h, mm, ap):
    h = int(h)
    m = int(mm or 0)
    if m > 59 or h > 23:
        return None
    if h > 12:
        return None if ap else h * 60 + m  # 24-hour clock, e.g. 14:30
    if ap == "pm" and h < 12:
        h += 12
    if ap == "am" and h == 12:
        h = 0
    if not ap and 1 <= h <= 7:
        h += 12  # "after 2" means 2 PM at a salon
    return h * 60 + m


TIME = r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?"


def parse_time_pref(n):
    """What part of the day the caller wants: {after, before, at, label} or None."""
    m = re.search(rf"\b(?:after|from|past|later than|any ?time after)\s+{TIME}\b", n)
    if m:
        v = to_min(m.group(1), m.group(2), m.group(3))
        if v is not None:
            return {"after": v, "label": f"after {cal.fmt_hour(v)}"}
    m = re.search(rf"\b(?:before|by|earlier than|no later than)\s+{TIME}\b", n)
    if m:
        v = to_min(m.group(1), m.group(2), m.group(3))
        if v is not None:
            return {"before": v, "label": f"before {cal.fmt_hour(v)}"}
    m = (re.search(rf"\b(?:at|around|about|near|say)\s+{TIME}\b", n) or re.search(r"\b(\d{1,2}):(\d{2})\s*(am|pm)?\b", n)
         or re.search(r"\b(\d{1,2})()\s*(am|pm)\b", n))
    if m:
        v = to_min(m.group(1), m.group(2), m.group(3))
        if v is not None:
            return {"at": v, "label": f"around {cal.fmt_hour(v)}"}
    if re.search(r"\b(morning|early)\b", n):
        return {"before": 12 * 60, "label": "in the morning"}
    if re.search(r"\b(lunch|lunchtime|midday)\b", n):
        return {"at": 12 * 60, "label": "around lunchtime"}
    if re.search(r"\bafternoon\b", n):
        return {"after": 12 * 60, "before": 17 * 60, "label": "in the afternoon"}
    if re.search(r"\b(evening|after work|end of the day|late)\b", n):
        return {"after": 16 * 60, "label": "later in the day"}
    return None


def extract_times(n):
    """Every time of day mentioned, with both AM/PM readings when unclear."""
    out = []
    for m in re.finditer(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b", n):
        h, mm = int(m.group(1)), int(m.group(2) or 0)
        if mm > 59 or (not m.group(2) and not m.group(3) and h > 12):
            continue
        if m.group(3):
            v = to_min(h, mm, m.group(3))
            if v is not None:
                out.append(v)
        elif h <= 12:
            out += [(h % 12) * 60 + mm, ((h % 12) + 12) * 60 + mm]
        else:
            out.append(h * 60 + mm)
    return out


def pick_offer(t, n, offers, now):
    """Which offered slot did the caller choose? An index or -1."""
    if not offers:
        return -1
    times = extract_times(n)
    names = stylists_mentioned(t)
    d = parse_date(t, now)
    if times or names or d:
        hits = [i for i, o in enumerate(offers)
                if (not times or o["start"] in times) and (not names or o["stylistId"] in names) and (not d or o["date"] == d)]
        if hits and (times or names):
            return hits[0]
    if re.search(r"\b(first|earlier one|earliest|former|1st|the early one|first one|sooner)\b", t):
        return 0
    if re.search(r"\b(second|latter|last|2nd|second one|the later one|other one|later one)\b", t):
        return len(offers) - 1
    return -1


def wants_later(t):
    return bool(re.search(r"\b(anything|something|any|nothing|have) (later|after that)\b|\blater (time|in the day|than that|one)\b|\btoo early\b", t)) \
        and not re.search(r"\blater one\b", t)


def wants_earlier(t):
    return bool(re.search(r"\b(anything|something|any|nothing|have) (earlier|sooner|before that)\b|\bearlier (time|in the day|than that)\b|\btoo late\b", t)) \
        and not re.search(r"\bearlier one\b", t)


NOT_NAME = {
    "yes", "yeah", "yep", "sure", "ok", "okay", "no", "nope", "um", "uh", "hmm", "well", "so", "hi", "hello",
    "it", "its", "it's", "is", "my", "name", "the", "a", "please", "thanks", "thank", "you", "and", "this",
    "i", "i'm", "im", "am", "under", "for", "booking", "appointment", "call", "me", "just", "actually", "oh",
    "that", "what", "why", "how", "when", "where", "who", "can", "could", "would", "do", "does", "want",
    "need", "book", "cancel", "not", "sorry", "hey", "speaking", "here", "last", "first", "full",
}


def title_case(s):
    return " ".join(w[:1].upper() + w[1:].lower() for w in s.split())


def parse_name(raw, loose=False):
    """'My name is Sarah Lee' / "it's Sarah" / (loose) 'Sarah Lee'"""
    r = re.sub(r"\s+", " ", re.sub(r"[.!?,;]+", " ", str(raw or ""))).strip()
    m = re.search(r"\b(?:my name is|my name's|name is|name's|this is|it's|it is|i'm|i am|call me|under|for)\s+"
                  r"([a-z][a-z'’-]+(?:\s+[a-z][a-z'’-]+){0,2})", r, re.I)
    if m:
        words = m.group(1).split()
    elif loose:
        words = r.split()
    else:
        return None
    words = [w for w in words if re.fullmatch(r"[a-z][a-z'’-]*", w, re.I) and w.lower() not in NOT_NAME]
    if not words or len(words) > 3:
        return None
    return title_case(" ".join(words))


def name_matches(given, actual):
    if not given or not actual:
        return False
    a = actual.lower().split()
    return any(len(w) >= 2 and w in a for w in given.lower().split())


def parse_phone(n):
    d = re.sub(r"\D", "", n)
    if len(d) == 11 and d[0] == "1":
        d = d[1:]
    return d if len(d) == 10 else None


def fmt_phone(d):
    if not d:
        return ""
    p = str(d)[-10:]
    return f"({p[:3]}) {p[3:6]}-{p[6:]}" if len(p) == 10 else str(d)


def parse_count(n, answering=False):
    """Group size: 'party of 6', '8 bridesmaids', or just '6' when we asked."""
    m = (re.search(r"\b(?:party of|group of|for|about|around|maybe)\s+(\d{1,3})\b", n)
         or re.search(r"\b(\d{1,3})\s+(?:people|persons|guests|of us|ladies|girls|women|bridesmaids|members|in total|total|including)\b", n))
    if not m and answering:
        m = re.search(r"\b(\d{1,3})\b", n)
    v = int(m.group(1)) if m else None
    return v if v and 0 < v < 200 else None


# ====================================================================== conversation state

class Session:
    def __init__(self, call_id, phone, channel, known_name, engine, customer_id=None):
        self.id = call_id
        self.salon_id = salon()["id"]
        self.customer_id = customer_id  # the logged-in customer's account, if any
        self.phone = phone
        self.channel = channel
        self.stage = "idle"
        self.data = {}
        self.misses = 0
        self.known_name = known_name
        self.given_phone = None
        self.actions = []
        self.topics = {}  # ordered set
        self.last_prompt = "How can I help?"
        self.ended = False
        self.engine = engine
        self.history = []  # Gemini conversation
        self.verified = {}  # appointment id -> appointment, after the caller's name matched
        self.pending = None  # Gemini tools: "end" | "transfer"


class Ctx:
    def __init__(self, raw, now):
        self.raw = raw
        self.t = norm(raw)
        self.n = numeric(self.t)
        self.now = now
        self.I = intents(self.t)


def join(*parts):
    return re.sub(r"\s+", " ", " ".join(p for p in parts if p)).strip()


def first_name(name):
    return str(name or "").split(" ")[0]


def last4(p):
    return str(p or "")[-4:]


def with_article(svc):
    n = spoken_name(svc)
    if svc["id"] in ("highlights", "lash_extensions") or n.endswith("s") and not n.endswith("ss"):
        return n
    return f"{'an' if n[0] in 'aeiou' else 'a'} {n}"


def on_day(date_str, now):
    d = cal.fmt_day(date_str, now)
    return d if d in ("today", "tomorrow") else f"on {d}"


def duration_text(minutes):
    if minutes < 60:
        return f"{minutes} minutes"
    if minutes == 60:
        return "an hour"
    if minutes == 90:
        return "an hour and a half"
    if minutes % 60 == 0:
        return f"{minutes // 60} hours"
    return f"{minutes // 60} hours and {minutes % 60} minutes"


def listing(items):
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return f"{', '.join(items[:-1])} and {items[-1]}"


def describe_appt(a, now, article=True):
    svc = service(a["serviceId"])
    name = with_article(svc) if article else spoken_name(svc)
    return f"{name} with {stylist(a['stylistId'])['name']} {on_day(a['date'], now)} at {cal.fmt_time(a['start'])}"


def short_when(a):
    return f"{cal.fmt_date_short(a['date'])} {cal.fmt_time(a['start'])}"


def ask(s, stage, statement, question):
    s.stage = stage
    s.last_prompt = question
    if stage == "idle":
        s.data = {}
    return join(statement, question)


def add_action(s, kind, text, **extra):
    s.actions.append({"type": kind, "text": text, "at": db.now_iso(), **extra})
    sync_call(s)


def outcome_of(s):
    types = [a["type"] for a in s.actions]
    for t in ("transferred", "booked", "rescheduled", "cancelled", "followup"):
        if t in types:
            return t
    return "answered questions" if s.topics else "no action"


def summary_of(s):
    parts = [a["text"] for a in s.actions]
    if s.topics:
        parts.append(f"Answered questions about {listing(s.topics)}")
    return ". ".join(parts) or "Caller did not complete a request."


def sync_call(s):
    db.update_call(s.id, callerPhone=s.phone or s.given_phone, actions=s.actions, outcome=outcome_of(s),
                   summary=summary_of(s), callerName=s.known_name)


def finish_call(s, status):
    s.ended = True
    db.update_call(s.id, status=status, endedAt=db.now_iso(), callerPhone=s.phone or s.given_phone,
                   actions=s.actions, outcome="transferred" if status == "transferred" else outcome_of(s),
                   summary=summary_of(s), callerName=s.known_name)
    sessions.pop(s.id, None)


def greeting_mode(now):
    m = db.settings()["greetingMode"]
    if m in ("busy", "after_hours"):
        return m
    return "busy" if cal.is_open_now(now) else "after_hours"


def greeting_text(mode, channel):
    if channel == "chat":
        return (f"Hi, welcome to {salon()['name']}! I'm the AI receptionist. I can book, move or cancel "
                "appointments and answer questions about services, prices, hours and parking. How can I help?")
    if mode == "after_hours":
        return (f"Thanks for calling {salon()['name']}. We're closed right now, but I'm the automated receptionist, "
                "and I can book or change appointments and answer questions. How can I help?")
    return f"Thanks for calling {salon()['name']}. I'm the automated receptionist; our team is with clients right now. How can I help?"


# ====================================================================== public API

def start_call(caller_phone=None, channel="web", external_id=None, now=None, customer=None):
    """Start a call or chat at the current salon. customer: a logged-in customer's account."""
    now = now or datetime.now()
    phone = db.norm_phone(caller_phone)
    known = booking.find_customer_by_phone(phone) if phone else None
    if customer:
        known = {"name": customer["name"], "phone": phone}
    mode = greeting_mode(now)
    engine = "gemini" if gemini.enabled() else "rules"
    call = db.create_call(phone, channel, external_id, mode, known and known["name"], engine)
    s = Session(call["id"], phone, channel, known["name"] if known else None, engine,
                customer_id=customer["id"] if customer else None)
    sessions[call["id"]] = s
    reply = greeting_text(mode, channel)
    db.add_turn(call["id"], "ai", reply)
    if engine == "gemini":
        # Gemini conversations start with a user turn, so record the connection first.
        s.history += [{"role": "user", "parts": [{"text": f"(A customer has connected by {channel}.)"}]},
                      {"role": "model", "parts": [{"text": reply}]}]
    return {"callId": call["id"], "reply": reply, "greetingMode": mode, "engine": engine}


def handle_turn(call_id, text, now=None):
    now = now or datetime.now()
    s = sessions.get(call_id)
    if not s:
        return {"reply": "This call has ended. Please call again if you need anything.", "ended": True, "error": "NO_SESSION"}
    use_salon(db.load_salon(s.salon_id))
    raw = str(text or "").strip()[:500]
    if not raw:
        reply = join("Sorry, I didn't hear anything.", s.last_prompt)
        db.add_turn(call_id, "ai", reply)
        return {"reply": reply, "ended": False}
    db.add_turn(call_id, "caller", raw)
    ctx = Ctx(raw, now)

    out = None
    if s.engine == "gemini":
        try:
            out = gemini_turn(s, ctx)
        except Exception as e:  # network, quota or a bad response: carry on with the built-in rules
            log.warning("Gemini unavailable, switching this conversation to built-in rules: %s", e)
            s.engine = "rules"
            s.stage, s.data = "idle", {}
            db.update_call(s.id, engine="rules")
    if out is None:
        try:
            out = route(s, ctx)
        except Exception:
            log.exception("receptionist error")
            out = ask(s, "idle", "Sorry, something went wrong on my end. I've let the team know.", ANYTHING_ELSE)
    if isinstance(out, str):
        out = {"reply": out}
    db.add_turn(call_id, "ai", out["reply"])
    if out.get("ended"):
        finish_call(s, "transferred" if out.get("transfer") else "completed")
    else:
        sync_call(s)
    return {"reply": out["reply"], "ended": bool(out.get("ended")), "transfer": bool(out.get("transfer")),
            "transferTo": out.get("transferTo")}


def end_call(call_id):
    s = sessions.get(call_id)
    if s and not s.ended:
        use_salon(db.load_salon(s.salon_id))
        finish_call(s, "completed")
        return
    call = db.get_call(call_id)
    if call and call["status"] == "active":
        db.update_call(call_id, status="completed", endedAt=db.now_iso())


# ====================================================================== built-in rules: routing

def route(s, ctx):
    I, t = ctx.I, ctx.t
    if s.stage != "form":
        if I["human"]:
            return start_handoff(s, ctx, "speak_to_staff")
        if I["complaint"]:
            return start_handoff(s, ctx, "complaint")
    mentions_task = re.search(r"\b(cancel|book|appointment|reschedule)\b", t)
    if I["bye"] and not mentions_task and (s.stage == "idle" or re.search(r"\b(bye|goodbye|hang up)\b", t)):
        return hang_up(s)

    r = HANDLERS.get(s.stage, HANDLERS["idle"])(s, ctx)
    if r is not None:
        s.misses = 0
        return r

    # Didn't fit the current step. A side question? ("what time do you close?")
    info = info_answer(s, ctx)
    if info:
        return ask(s, "idle", info, ANYTHING_ELSE) if s.stage == "idle" else join(info, s.last_prompt)

    # A change of topic? ("actually, I need to cancel my appointment")
    if s.stage != "idle":
        switched = top_level(s, ctx, switching=True)
        if switched:
            return switched

    s.misses += 1
    if s.misses >= 3:
        return start_handoff(s, ctx, "confusion")
    return join("Sorry, I didn't quite catch that." if s.misses == 1 else "Sorry, I'm still not sure I understood.", s.last_prompt)


def top_level(s, ctx, switching=False):
    I, t, now = ctx.I, ctx.t, ctx.now
    if I["group"]:
        return start_group(s, ctx)
    if I["priceException"]:
        return start_handoff(s, ctx, "price_exception")
    if re.search(r"\bpolic(y|ies)\b", t):
        return None if switching else ask(s, "idle", info_answer(s, ctx), ANYTHING_ELSE)
    if I["cancel"] and (not switching or re.search(r"\b(appointment|booking|appt)\b", t)):
        return start_manage(s, ctx, "cancel")
    if I["reschedule"] and (not switching or re.search(r"\b(appointment|booking|appt)\b", t)):
        return start_manage(s, ctx, "reschedule")
    if I["walkin"]:
        return handle_walkin(s, ctx)
    if switching:
        return start_booking(s, ctx) if re.search(r"\b(book|new appointment)\b", t) else None
    if I["price"] and not re.search(r"\bbook\b", t):
        return handle_price(s, ctx)
    if (I["hours"] or I["location"] or I["parking"] or I["services"]) and not I["book"]:
        return ask(s, "idle", info_answer(s, ctx), ANYTHING_ELSE)
    missing = not parse_service(t) and mentioned_unoffered(t)
    if missing:
        return ask(s, "idle", f"I'm sorry, we don't do {missing} here. {services_answer()}", ANYTHING_ELSE)
    if I["book"] or parse_service(t) or parse_date(t, now):
        return start_booking(s, ctx)
    info = info_answer(s, ctx)
    if info:
        return ask(s, "idle", info, ANYTHING_ELSE)
    if I["thanks"]:
        return ask(s, "idle", "You're welcome!", ANYTHING_ELSE)
    if is_no(t):
        return hang_up(s)
    if is_yes(t):
        return ask(s, "idle", "", "Sure, what can I help you with?")
    if re.search(r"^(hi|hello|hey|good (morning|afternoon|evening))\b", t):
        return ask(s, "idle", "Hi there!", "How can I help you today?")
    return None


def hang_up(s):
    return {"reply": f"Thanks for contacting {salon()['name']}. Have a wonderful day!", "ended": True}


# ---------------------------------------------------------------------- salon information

def next_open_day(now):
    for i in range(1, 8):
        d = cal.add_days(cal.ymd(now), i)
        h = cal.hours_for(d)
        if h:
            return {"date": d, "open": h["open"]}
    return None


def hours_answer(t, now):
    today = cal.ymd(now)
    asked = parse_date(t, now)
    if asked and asked != today:
        h = cal.hours_for(asked)
        day = cal.WEEKDAYS[cal.dow(asked)]
        return f"On {day} we're open from {cal.fmt_hour(h['open'])} to {cal.fmt_hour(h['close'])}." if h else f"We're closed on {day}s."
    h = cal.hours_for(today)
    m = cal.now_minutes(now)
    if h and m < h["open"]:
        first = f"Today we open at {cal.fmt_hour(h['open'])} and close at {cal.fmt_hour(h['close'])}."
    elif h and m < h["close"]:
        first = f"We're open today until {cal.fmt_hour(h['close'])}."
    else:
        nx = next_open_day(now)
        first = f"We're closed for the rest of today. We open again {cal.fmt_day(nx['date'], now)} at {cal.fmt_hour(nx['open'])}."
    general = re.search(r"\b(hours|what days|weekend|week|sunday|days are you)\b", t)
    return f"{first} Our regular hours are {cal.weekly_hours_text()}." if general else first


def services_answer():
    names = [spoken_name(x).replace("single-process ", "") for x in salon()["services"] if not x["price"].get("free")]
    free = [spoken_name(x) for x in salon()["services"] if x["price"].get("free")]
    return f"We offer {listing(names)}" + (f", plus free {listing([f + 's' for f in free])}." if free else ".")


def topic(s, name):
    s.topics[name] = True


def info_answer(s, ctx):
    I, t, now = ctx.I, ctx.t, ctx.now
    parts = []
    if I["hours"]:
        parts.append(hours_answer(t, now))
        topic(s, "hours")
    if I["location"]:
        parts.append(f"We're at {salon()['address']}. {salon()['landmark']}")
        topic(s, "location")
    if I["parking"]:
        parts.append(salon()["parking"])
        topic(s, "parking")
    if I["services"]:
        parts.append(services_answer())
        topic(s, "services")
    if re.search(r"\bpolic(y|ies)\b|\bcancellation\b|\blate fee\b", t):
        parts.append(salon()["policies"]["cancellation"])
        topic(s, "policies")
    if s.stage != "idle":
        if I["walkin"]:
            parts.append(salon()["policies"]["walkIn"])
            topic(s, "walk-ins")
        sid = I["price"] and parse_service(t)
        if sid:
            svc = service(sid)
            parts.append(f"{svc['name']} {price_text(svc)}.")
            topic(s, f"price of {spoken_name(svc)}")
    return " ".join(parts) if parts else None


# ---------------------------------------------------------------------- prices & walk-ins

def handle_price(s, ctx):
    sid = parse_service(ctx.t)
    if not sid:
        return ask(s, "price_service", "",
                   f"Sure. Which service would you like a price for? {services_answer()}")
    return price_answer(s, sid)


def price_answer(s, sid):
    svc = service(sid)
    topic(s, f"price of {spoken_name(svc)}")
    text = f"{svc['name']} {price_text(svc)}{', ' + svc['note'] if svc.get('note') else ''}, and takes about {duration_text(svc['duration'])}."
    if svc.get("consultationRequired"):
        text += (f" Because every {spoken_name(svc)} is customized, new clients start with a free 15-minute "
                 f"consultation so the {staff_word()} can give you an exact quote.")
        s.data = {"offer": {"yes": lambda c: start_booking(s, c, {"serviceId": "consultation", "consultAck": True}), "yesIfDetails": True}}
        return ask(s, "offer", text, "Would you like me to book the consultation?")
    out = ask(s, "offer", text, f"Would you like to book {with_article(svc)}?")
    s.data = {"offer": {"yes": lambda c: start_booking(s, c, {"serviceId": sid}), "yesIfDetails": True}}
    return out


def handle_walkin(s, ctx):
    topic(s, "walk-ins")
    policy = salon()["policies"]["walkIn"]
    if not salon()["policies"]["sameDayBookings"]:
        return ask(s, "idle", policy, ANYTHING_ELSE)
    if not cal.today_has_time(ctx.now):
        s.data = {"book": {"stylist": "any"}}
        absorb_booking(s, ctx)
        s.data["book"]["date"] = None
        return continue_booking(s, ctx, f"{policy} We're closed for the rest of today, but I'd be glad to book you for another day.")
    s.data = {"book": {"date": cal.ymd(ctx.now), "stylist": "any", "walkin": True}}
    absorb_booking(s, ctx)
    return continue_booking(s, ctx, f"{policy} Since we take same-day bookings, I can check today's openings for you.")


# ---------------------------------------------------------------------- booking

def start_booking(s, ctx, preset=None):
    s.data = {"book": dict(preset or {})}
    absorb_booking(s, ctx)
    return continue_booking(s, ctx)


def absorb_booking(s, ctx):
    """Pull any booking details out of what the caller just said. True if anything changed."""
    b = s.data["book"]
    t, n, now = ctx.t, ctx.n, ctx.now
    changed = False
    sid = not b.get("rescheduleId") and parse_service(t)
    if sid and sid != b.get("serviceId"):
        b["serviceId"] = sid
        b["consultAck"] = False
        changed = True
    d = parse_date(t, now)
    if not d and re.search(r"\b(earliest|soonest|as soon as possible|asap|first available|next available|any ?day|whenever)\b", t):
        d = cal.ymd(now)
    if d and d != b.get("date"):
        b["date"] = d
        changed = True
    tp = parse_time_pref(n)
    if tp:
        b["after"], b["before"], b["at"], b["timeLabel"] = tp.get("after"), tp.get("before"), tp.get("at"), tp["label"]
        changed = True
    st = parse_stylist(t, answering_preference=s.stage == "book_stylist")
    if st and st != b.get("stylist"):
        b["stylist"] = st
        changed = True
    if changed:
        b["slot"] = None
        b["offers"] = None
    return changed


def continue_booking(s, ctx, lead=""):
    b = s.data["book"]
    if not b.get("serviceId"):
        return ask(s, "book_service", lead, "What service are you looking for?" if b.get("walkin")
                   else f"What service would you like to book? For example, {examples()}.")
    svc = service(b["serviceId"])
    sname = spoken_name(svc)

    if svc.get("consultationRequired") and not b.get("consultAck") and not b.get("rescheduleId"):
        return ask(s, "book_consult",
                   join(lead, f"{svc['name']} {price_text(svc)}{', ' + svc['note'] if svc.get('note') else ''}. "
                              f"Because every {sname} is customized, new {sname} clients start with a free 15-minute consultation."),
                   f"Would you like me to book the consultation? If you've had {sname} with us before, just let me know and I'll book the full appointment.")

    if b.get("stylist") and b["stylist"] != "any":
        st = stylist(b["stylist"])
        if svc["id"] not in st["services"]:
            others = [x["name"] for x in cal.stylists_for(svc["id"])]
            b["stylist"] = None
            return ask(s, "book_stylist",
                       join(lead, f"{st['name']} doesn't do {sname} appointments, but {listing(others)} {'do' if len(others) > 1 else 'does'}."),
                       "Would you like one of them, or is anyone fine?" if len(others) > 1 else f"Would {others[0]} work for you?")

    if not b.get("date"):
        return ask(s, "book_date", lead, "What day would you like to move it to?" if b.get("rescheduleId") else "What day works best for you?")

    if b.get("stylist") is None:
        if len(cal.stylists_for(svc["id"])) <= 1:
            b["stylist"] = "any"
        else:
            return ask(s, "book_stylist", lead, f"Do you have a preferred {staff_word()}?")

    if not b.get("slot"):
        return offer_times(s, ctx, lead)

    if not b.get("name"):
        if s.known_name:
            b["name"] = s.known_name
        else:
            return ask(s, "book_name", lead, "Can I get your first and last name for the booking?")
    if not b.get("phone"):
        if s.phone:
            b["phone"] = s.phone
        else:
            return ask(s, "book_phone", lead, "What mobile number should I send the WhatsApp confirmation to?")
    return ask(s, "book_confirm", lead, confirm_question(b))


def confirm_question(b):
    svc = service(b["serviceId"])
    st = stylist(b["slot"]["stylistId"])
    when = f"{cal.fmt_date(b['slot']['date'])} at {cal.fmt_time(b['slot']['start'])}"
    if b.get("rescheduleId"):
        return (f"Just to confirm: I'll move your {spoken_name(svc)} from {cal.fmt_date(b['from']['date'])} at "
                f"{cal.fmt_time(b['from']['start'])} to {when} with {st['name']}. Shall I make that change?")
    return f"Just to confirm: {with_article(svc)} with {st['name']} on {when}, under the name {b['name']}. Shall I book it?"


def describe_request(b, now):
    svc = service(b["serviceId"]) if b.get("serviceId") else None
    parts = [with_article(svc) if svc else "an appointment"]
    if b.get("slot"):
        parts.append(f"{on_day(b['slot']['date'], now)} at {cal.fmt_time(b['slot']['start'])} with {stylist(b['slot']['stylistId'])['name']}")
    else:
        if b.get("date"):
            parts.append(on_day(b["date"], now))
        if b.get("timeLabel"):
            parts.append(b["timeLabel"])
        if b.get("stylist") and b["stylist"] != "any":
            parts.append(f"with {stylist(b['stylist'])['name']}")
    return " ".join(parts)


def offer_times(s, ctx, lead=""):
    b = s.data["book"]
    now = ctx.now
    svc = service(b["serviceId"])
    if not db.settings()["calendarOnline"]:
        return calendar_down(s, ctx, lead)

    appts = db.all_appointments()
    stylist_id = b["stylist"] if b.get("stylist") and b["stylist"] != "any" else None
    exclude = b.get("rescheduleId")
    after, before = b.get("after"), b.get("before")
    has_window = after is not None or before is not None
    any_stylist = not stylist_id
    note = ""

    def slots_for(sid, a=None, bf=None, d=None):
        return cal.find_slots(appts, svc["id"], d or b["date"], now, stylist_id=sid, after=a, before=bf, exclude_id=exclude)

    slots = slots_for(stylist_id, after, before)
    if not slots and stylist_id:
        others = slots_for(None, after, before)
        if others:
            slots, any_stylist = others, True
            note = f"{stylist(stylist_id)['name']} is booked then, but"
    if not slots and has_window:
        same_day = slots_for(stylist_id)
        if not same_day and stylist_id:
            same_day = slots_for(None)
            any_stylist = True
        if same_day:
            slots = same_day
            note = f"I don't have anything {b.get('timeLabel')} {on_day(b['date'], now)}, but"
    if not slots:
        nx = cal.next_available(appts, svc["id"], b["date"], now, stylist_id=stylist_id, exclude_id=exclude)
        if not nx and stylist_id:
            nx = cal.next_available(appts, svc["id"], b["date"], now, exclude_id=exclude)
            any_stylist = True
        if nx:
            slots = nx["slots"]
            today = cal.ymd(now)
            if not cal.hours_for(b["date"]):
                why = f"We're closed {on_day(b['date'], now)}."
            elif b["date"] == today and not cal.today_has_time(now):
                why = "We don't have any more openings today."
            else:
                why = f"I don't have any openings for {with_article(svc)} {on_day(b['date'], now)}."
            note = f"{why} The next available day is {cal.fmt_day(nx['date'], now)}."
    if not slots:
        return no_availability(s, ctx, lead)

    offers = cal.pick_offers(slots, at=b.get("at"), any_stylist=any_stylist)
    b["offers"] = offers

    def desc(o):
        return f"{cal.fmt_time(o['start'])} with {stylist(o['stylistId'])['name']}"

    options = f"{desc(offers[0])} or {desc(offers[1])}" if len(offers) == 2 else desc(offers[0])
    return ask(s, "book_pick", join(lead, note, f"I have {options}."), "Which works better?" if len(offers) == 2 else "Does that work for you?")


def commit_booking(s, ctx):
    b = s.data["book"]
    now = ctx.now
    svc = service(b["serviceId"])
    slot = b["slot"]
    st = stylist(slot["stylistId"])
    try:
        if b.get("rescheduleId"):
            a = booking.reschedule_appointment(b["rescheduleId"], slot["date"], slot["start"], slot["stylistId"], BY, now)
            notify.appointment("rescheduled", a, by=BY)
            add_action(s, "rescheduled", f"Moved {a['customerName']}'s {svc['name']} to {short_when(a)} with {st['name']}", appointmentId=a["id"])
            return ask(s, "idle",
                       f"Done. Your {spoken_name(svc)} is now {on_day(a['date'], now)} at {cal.fmt_time(a['start'])} with {st['name']}, "
                       "and I've sent you the updated details on WhatsApp.", ANYTHING_ELSE)
        a = booking.create_appointment(b["name"], b["phone"], svc["id"], slot["stylistId"], slot["date"], slot["start"],
                                       source=BY, call_id=s.id, now=now, customer_id=s.customer_id)
        s.known_name = b["name"]
        s.given_phone = s.given_phone or db.norm_phone(b["phone"])
        notify.appointment("booked", a, by=BY)
        add_action(s, "booked", f"Booked {a['customerName']}: {svc['name']} with {st['name']}, {short_when(a)}", appointmentId=a["id"])
        where = "the number you provided" if b["phone"] == s.phone else "that number"
        return ask(s, "idle",
                   f"You're booked for {with_article(svc)} {on_day(a['date'], now)} at {cal.fmt_time(a['start'])} with {st['name']}. "
                   f"I'll send the confirmation on WhatsApp to {where}, ending in {last4(b['phone'])}.", ANYTHING_ELSE)
    except BookingError as e:
        if e.code == "SLOT_TAKEN":
            b["slot"] = None
            b["offers"] = None
            return offer_times(s, ctx, "I'm sorry, that time was just taken by another booking.")
        if e.code == "CALENDAR_DOWN":
            request = describe_request(b, now)
            create_followup(s, "booking_callback",
                            "Reschedule request (calendar offline)" if b.get("rescheduleId") else "Booking request (calendar offline)",
                            f"Wants {request}. The booking system was unavailable, so nothing was saved. Call back to confirm.",
                            caller_name=b.get("name"), phone=b.get("phone"), details={"request": request})
            return ask(s, "idle",
                       "I'm sorry, our booking system isn't responding right now, so I wasn't able to save that appointment. "
                       f"I've sent your request for {request} to the salon team, and they'll call you back at the number ending in "
                       f"{last4(b.get('phone'))} to confirm.", ANYTHING_ELSE)
        raise


def calendar_down(s, ctx, lead):
    request = describe_request(s.data["book"], ctx.now)

    def done(v):
        create_followup(s, "booking_callback", "Booking request (calendar offline)",
                        f"Wants {request}. The booking calendar was unavailable during the call. Call back to book.",
                        caller_name=v["name"], phone=v["phone"], details={"request": request})
        return ask(s, "idle", f"Thank you, {first_name(v['name'])}. The team will call you back at the number ending in {last4(v['phone'])} to book your appointment.", ANYTHING_ELSE)

    return start_form(s, ctx, {
        "intro": join(lead, "I'm sorry, I can't reach our booking calendar right now, so I can't confirm a time. "
                            f"I'll take your details and the team will call you back to book {request}."),
        "fields": ["name", "phone"], "done": done,
    })


def no_availability(s, ctx, lead):
    request = describe_request(s.data["book"], ctx.now)

    def done(v):
        create_followup(s, "booking_callback", "No availability found",
                        f"Wants {request}, but no openings were found in the next 3 weeks. Call back to fit them in.",
                        caller_name=v["name"], phone=v["phone"], details={"request": request})
        return ask(s, "idle", f"Thank you, {first_name(v['name'])}. Someone will call you back at the number ending in {last4(v['phone'])}.", ANYTHING_ELSE)

    return start_form(s, ctx, {
        "intro": join(lead, "I'm sorry, I couldn't find an opening in the next few weeks. I'll pass your request to the team so they can try to fit you in."),
        "fields": ["name", "phone"], "done": done,
    })


# ---------------------------------------------------------------------- reschedule & cancel

def start_manage(s, ctx, action):
    verb = "cancel" if action == "cancel" else "reschedule"
    label = "Cancellation" if action == "cancel" else "Reschedule"
    if not db.settings()["calendarOnline"]:
        def done(v):
            create_followup(s, "manage_callback", f"{label} request (calendar offline)",
                            f'Wants to {verb}: "{v["details"]}". Calendar was unavailable.',
                            caller_name=v["name"], phone=v["phone"], details={"request": v["details"]})
            return ask(s, "idle", f"Thank you, {first_name(v['name'])}. The team will take care of it and call you back at the number ending in {last4(v['phone'])} to confirm.", ANYTHING_ELSE)

        return start_form(s, ctx, {
            "intro": f"I'm sorry, I can't reach our booking calendar right now, so I can't {verb} it myself. I'll pass your request to the team.",
            "fields": ["name", "details", "phone"],
            "asks": {"details": f"Which appointment would you like to {verb}, and {'is there anything we should know' if action == 'cancel' else 'what day or time would you prefer'}?"},
            "done": done,
        })
    s.data = {"manage": {"action": action, "verb": verb, "attempts": 0, "firstCtx": ctx}}
    if s.phone:
        appts = booking.upcoming_by_phone(s.phone, ctx.now)
        if appts:
            s.data["manage"]["appts"] = appts
            return ask(s, "manage_name", f"I can help you {verb} your appointment.", "To verify, can you tell me the name the appointment is under?")
        return ask(s, "manage_phone", "I can help with that. I don't see an upcoming appointment under the number you're calling from.",
                   "What phone number was the appointment booked under?")
    return ask(s, "manage_phone", "I can help with that.", "What phone number was the appointment booked under?")


def select_appt(s, ctx, a, lead=""):
    m = s.data["manage"]
    m["appt"] = a
    policy = booking.policy_for(a, ctx.now)
    desc = f"I see your {describe_appt(a, ctx.now, article=False)}."
    if m["action"] == "cancel":
        return ask(s, "cancel_confirm", join(lead, desc, policy), "Would you like me to cancel it?")
    s.data["book"] = {
        "serviceId": a["serviceId"], "stylist": a["stylistId"], "name": a["customerName"], "phone": a["phone"],
        "rescheduleId": a["id"], "from": {"date": a["date"], "start": a["start"], "stylistId": a["stylistId"]}, "consultAck": True,
    }
    if m.get("firstCtx"):
        absorb_booking(s, m["firstCtx"])  # "move my appointment to Friday"
    m["firstCtx"] = None
    return continue_booking(s, ctx, join(lead, desc, policy))


def cannot_find(s, ctx, phone):
    verb = s.data["manage"]["verb"]

    def done(v):
        create_followup(s, "manage_callback", "Could not find appointment",
                        f'Wants to {verb} an appointment ("{v["details"]}"), but none was found under {fmt_phone(phone)}.',
                        caller_name=v["name"], phone=v["phone"], details={"request": v["details"], "searchedPhone": phone})
        return ask(s, "idle", f"Thank you, {first_name(v['name'])}. The team will call you back at the number ending in {last4(v['phone'])}.", ANYTHING_ELSE)

    return start_form(s, ctx, {
        "intro": "I'm sorry, I still can't find an upcoming appointment under that number. I'll have the team look into it and call you back.",
        "fields": ["name", "details", "phone"], "asks": {"details": f"Which appointment would you like to {verb}?"}, "done": done,
    })


# ---------------------------------------------------------------------- staff handoff & groups

HANDOFF = {
    "speak_to_staff": {"title": "Caller asked to speak with staff", "intro": "Of course.",
                       "detailsAsk": "What would you like to speak with them about?"},
    "complaint": {"title": "Complaint", "intro": "I'm really sorry to hear that. I want to make sure the right person helps you.",
                  "detailsAsk": "Could you tell me briefly what happened, so I can pass it along?"},
    "price_exception": {"title": "Price exception request", "intro": "Price exceptions need approval from our salon team.",
                        "detailsAsk": "Which service and price are you asking about?"},
    "confusion": {"title": "Caller needed help the AI could not give", "intro": "I'm sorry, I'm having trouble understanding.",
                  "detailsAsk": "Could you tell me in a few words what you need help with?"},
}


def transfer(s, reply, title):
    add_action(s, "transferred", f"Transferred to staff: {title}")
    return {"reply": reply, "ended": True, "transfer": True, "transferTo": os.environ.get("SALON_STAFF_PHONE") or None}


def start_handoff(s, ctx, kind):
    h = HANDOFF[kind]
    if db.settings()["staffAvailable"]:
        return transfer(s, f"{h['intro']} Let me transfer you to a member of our team now. Please hold for a moment.", h["title"])
    prefill = {}
    if kind != "confusion" and len(ctx.raw.split()) >= 8:
        prefill["details"] = ctx.raw

    def done(v):
        create_followup(s, kind, h["title"], f'{h["title"]}. Caller said: "{v["details"]}"',
                        caller_name=v["name"], phone=v["phone"], details={"request": v["details"]})
        return ask(s, "idle", f"Thank you, {first_name(v['name'])}. I've passed your message to the team with a summary, and someone will "
                              f"call you back at the number ending in {last4(v['phone'])} as soon as they're free.", ANYTHING_ELSE)

    return start_form(s, ctx, {
        "intro": f"{h['intro']} Our team is with clients right now, so I'll take a message and have someone call you back.",
        "fields": ["name", "details", "phone"], "asks": {"details": h["detailsAsk"]}, "prefill": prefill, "done": done,
    })


def start_group(s, ctx):
    bridal = re.search(r"\b(bridal|bride|wedding|bridesmaid)", ctx.t)
    kind = "bridal party" if bridal else "group"
    title = "Bridal party booking" if bridal else "Group booking"
    prefill = {}
    d = parse_date(ctx.t, ctx.now)
    if d:
        prefill["eventDate"] = cal.fmt_date(d)
    c = parse_count(ctx.n)
    if c:
        prefill["groupSize"] = c
    svcs = [x for x in parse_services(ctx.t) if x != "consultation"]
    if svcs:
        prefill["groupServices"] = listing(spoken_name(service(x)) for x in svcs)

    def done(v):
        summary = f"{title}: {v['groupSize']} people on {v['eventDate']}. Services: {v['groupServices']}."
        create_followup(s, "group_booking", title, summary, caller_name=v["name"], phone=v["phone"],
                        details={"eventDate": v["eventDate"], "groupSize": v["groupSize"], "services": v["groupServices"]})
        if db.settings()["staffAvailable"]:
            return transfer(s, f"Thank you, {first_name(v['name'])}. A team member is free right now, so I'll transfer you and pass along these details. Please hold.", title)
        return ask(s, "idle", f"Thank you, {first_name(v['name'])}. I've sent the details to our team: {v['groupSize']} people on {v['eventDate']} "
                              f"for {v['groupServices']}. Someone will call you back at the number ending in {last4(v['phone'])} within one "
                              "business day to plan the appointments.", ANYTHING_ELSE)

    return start_form(s, ctx, {
        "intro": f"I'd be happy to help with your {kind}. I'll take a few details and pass them to our team so they can plan the appointments with you.",
        "fields": ["eventDate", "groupSize", "groupServices", "name", "phone"], "prefill": prefill, "done": done,
    })


def create_followup(s, kind, title, summary, caller_name=None, phone=None, details=None):
    f = db.create_followup(kind, title, summary, caller_name=caller_name, phone=phone, details=details, call_id=s.id)
    notify.followup(f)
    if caller_name:
        s.known_name = s.known_name or caller_name
    if phone:
        s.given_phone = s.given_phone or db.norm_phone(phone)
    add_action(s, "followup", f"Passed to the team: {summary or title}", followupId=f["id"])
    return f


# ---------------------------------------------------------------------- "collect a few details" forms

def _parse_event_date(s, c):
    d = parse_date(c.t, c.now)
    if d:
        return cal.fmt_date(d)
    return c.raw if re.search(r"\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|week|month", c.t) else None


FIELDS = {
    "name": {"ask": "Can I get your first and last name?", "parse": lambda s, c: parse_name(c.raw, loose=True)},
    "details": {"ask": "What is it regarding?", "parse": lambda s, c: c.raw if len(c.raw) >= 2 else None},
    "eventDate": {"ask": "What's the date of the event?", "parse": _parse_event_date},
    "groupSize": {"ask": "How many people will need appointments?", "parse": lambda s, c: parse_count(c.n, answering=True)},
    # Keep the caller's own words ("updos and blowouts, plus a trim for mom").
    "groupServices": {"ask": "Which services does the group need? For example updos, blowouts, or haircuts.",
                      "parse": lambda s, c: re.sub(r"[.!?]+$", "", c.raw) if len(c.raw) >= 3 else None},
}


def start_form(s, ctx, cfg):
    s.data = {"form": {**cfg, "values": dict(cfg.get("prefill") or {}), "phoneMode": None, "current": None}}
    if s.known_name and "name" in cfg["fields"] and not s.data["form"]["values"].get("name"):
        s.data["form"]["values"]["name"] = s.known_name
    return form_next(s, ctx, cfg["intro"])


def form_next(s, ctx, lead=""):
    f = s.data["form"]
    for key in f["fields"]:
        if f["values"].get(key) is not None:
            continue
        f["current"] = key
        if key == "phone":
            if s.phone and f["phoneMode"] != "ask":
                f["phoneMode"] = "confirm"
                return ask(s, "form", lead, f"Is the number ending in {last4(s.phone)} the best number to reach you?")
            f["phoneMode"] = "ask"
            return ask(s, "form", lead, "What's the best phone number to reach you?")
        return ask(s, "form", lead, (f.get("asks") or {}).get(key) or FIELDS[key]["ask"])
    return f["done"](f["values"])


# ---------------------------------------------------------------------- step handlers (None = reply didn't fit)

def h_offer(s, ctx):
    o = s.data["offer"]
    if is_yes(ctx.t):
        return o["yes"](ctx)
    if is_no(ctx.t):
        return ask(s, "idle", "No problem.", ANYTHING_ELSE)
    if o.get("yesIfDetails") and (parse_date(ctx.t, ctx.now) or parse_time_pref(ctx.n) or ctx.I["book"]):
        return o["yes"](ctx)
    return None


def h_price_service(s, ctx):
    sid = parse_service(ctx.t)
    return price_answer(s, sid) if sid else None


def h_book_service(s, ctx):
    if not parse_service(ctx.t):
        missing = mentioned_unoffered(ctx.t)
        if missing:
            return ask(s, "book_service", f"I'm sorry, we don't do {missing} here. {services_answer()}",
                       "Which of those would you like?")
        return None
    absorb_booking(s, ctx)
    return continue_booking(s, ctx)


def h_book_consult(s, ctx):
    b = s.data["book"]
    if re.search(r"\b(before|existing|returning|had it|had one|have had|regular|been here|already|done it|done that)\b", ctx.t):
        b["consultAck"] = True
        return continue_booking(s, ctx, "Perfect.")
    if is_yes(ctx.t):
        b["serviceId"] = "consultation"
        b["consultAck"] = True
        absorb_booking(s, ctx)
        b["serviceId"] = "consultation"
        return continue_booking(s, ctx, "Great.")
    if is_no(ctx.t):
        return ask(s, "idle", "No problem. I can book the consultation anytime you like.", ANYTHING_ELSE)
    return None


def h_book_date(s, ctx):
    return continue_booking(s, ctx) if absorb_booking(s, ctx) else None


def h_book_stylist(s, ctx):
    b = s.data["book"]
    st = parse_stylist(ctx.t, answering_preference=True)
    changed = absorb_booking(s, ctx)
    if st:
        b["stylist"] = st
        b["slot"] = None
    return continue_booking(s, ctx) if st or changed else None


def h_book_pick(s, ctx):
    b = s.data["book"]
    offers = b["offers"]
    pick = pick_offer(ctx.t, ctx.n, offers, ctx.now)
    if pick < 0 and len(offers) == 1 and is_yes(ctx.t):
        pick = 0
    if pick >= 0:
        b["slot"] = offers[pick]
        return continue_booking(s, ctx)
    if wants_later(ctx.t):
        b["after"] = max(o["start"] for o in offers) + 30
        b["before"] = b["at"] = None
        b["timeLabel"] = f"after {cal.fmt_hour(b['after'])}"
        b["date"] = offers[0]["date"]
        return offer_times(s, ctx)
    if wants_earlier(ctx.t):
        b["before"] = min(o["start"] for o in offers)
        b["after"] = b["at"] = None
        b["timeLabel"] = f"before {cal.fmt_hour(b['before'])}"
        b["date"] = offers[0]["date"]
        return offer_times(s, ctx)
    if absorb_booking(s, ctx):
        return continue_booking(s, ctx)
    if is_no(ctx.t):
        return ask(s, "book_date", "No problem.", "What other day or time would work for you?")
    return None


def h_book_name(s, ctx):
    name = parse_name(ctx.raw, loose=True)
    if not name:
        return None
    s.data["book"]["name"] = name
    return continue_booking(s, ctx, f"Thanks, {first_name(name)}.")


def h_book_phone(s, ctx):
    p = parse_phone(ctx.n)
    if not p:
        return None
    s.data["book"]["phone"] = p
    return continue_booking(s, ctx)


def h_book_confirm(s, ctx):
    if absorb_booking(s, ctx):
        return continue_booking(s, ctx, "Sure.")
    if is_yes(ctx.t):
        return commit_booking(s, ctx)
    if is_no(ctx.t):
        return ask(s, "book_change", "No problem.", f"What would you like to change: the day, the time, or the {staff_word()}?")
    return None


def h_book_change(s, ctx):
    b = s.data["book"]
    if absorb_booking(s, ctx):
        return continue_booking(s, ctx)
    if re.search(r"\b(nothing|never ?mind|don'?t book|forget it|leave it)\b", ctx.t):
        return ask(s, "idle", "Okay, I won't book it.", ANYTHING_ELSE)
    if re.search(r"\b(day|date)\b", ctx.t):
        b["date"] = b["slot"] = None
        return continue_booking(s, ctx)
    if re.search(r"\btime\b", ctx.t):
        b["slot"] = None
        return ask(s, "book_date", "", "What time would work better?")
    if re.search(r"\b(stylist|person|hairdresser|therapist|barber|artist|technician|tech|specialist)\b", ctx.t):
        b["stylist"] = b["slot"] = None
        return continue_booking(s, ctx)
    return None


def h_manage_phone(s, ctx):
    p = parse_phone(ctx.n)
    if not p:
        return None
    m = s.data["manage"]
    appts = booking.upcoming_by_phone(p, ctx.now)
    if not appts:
        m["attempts"] += 1
        if m["attempts"] >= 2:
            return cannot_find(s, ctx, p)
        return ask(s, "manage_phone", f"I don't see an upcoming appointment under {fmt_phone(p)}.", "Could you double-check the number for me?")
    m["appts"] = appts
    m["attempts"] = 0
    return ask(s, "manage_name", "Thanks.", "To verify, can you tell me the name the appointment is under?")


def h_manage_name(s, ctx):
    name = parse_name(ctx.raw, loose=True)
    if not name:
        return None
    m = s.data["manage"]
    matched = [a for a in m["appts"] if name_matches(name, a["customerName"])]
    if not matched:
        m["attempts"] += 1
        if m["attempts"] >= 2:
            def done(v):
                create_followup(s, "verification_failed", "Could not verify caller",
                                f'Caller gave the name "{name}" when trying to {m["verb"]} an appointment, but it did not match the booking. Please verify and help them.',
                                caller_name=name, phone=v["phone"])
                return ask(s, "idle", f"Thank you. The team will call you back at the number ending in {last4(v['phone'])}.", ANYTHING_ELSE)

            return start_form(s, ctx, {
                "intro": "I'm sorry, I can't verify the booking with that name, so I can't change it over the phone. I'll ask the team to call you back.",
                "fields": ["phone"], "prefill": {"name": name}, "done": done,
            })
        return ask(s, "manage_name", "I'm sorry, that name doesn't match the booking.", "Could you give me the full name the appointment was booked under?")
    m["appts"] = matched
    s.known_name = matched[0]["customerName"]
    thanks = f"Thanks, {first_name(matched[0]['customerName'])}."
    if len(matched) > 1:
        items = [describe_appt(a, ctx.now) for a in matched[:3]]
        return ask(s, "manage_choose", f"{thanks} I see {len(matched)} upcoming appointments: {listing(items)}.", f"Which one would you like to {m['verb']}?")
    return select_appt(s, ctx, matched[0], thanks)


def h_manage_choose(s, ctx):
    ms = s.data["manage"]["appts"]
    sid = parse_service(ctx.t)
    d = parse_date(ctx.t, ctx.now)
    names = stylists_mentioned(ctx.t)
    times = extract_times(ctx.n)
    if sid or d or names or times:
        hit = next((a for a in ms if (not sid or a["serviceId"] == sid) and (not d or a["date"] == d)
                    and (not names or a["stylistId"] in names) and (not times or a["start"] in times)), None)
        if hit:
            return select_appt(s, ctx, hit)
    if re.search(r"\b(first|earlier|next|sooner|1st)\b", ctx.t):
        return select_appt(s, ctx, ms[0])
    if re.search(r"\b(second|later|last|2nd)\b", ctx.t):
        return select_appt(s, ctx, ms[min(1, len(ms) - 1)])
    return None


def h_cancel_confirm(s, ctx):
    m = s.data["manage"]
    if is_yes(ctx.t):
        try:
            a = booking.cancel_appointment(m["appt"]["id"], BY)
        except BookingError as e:
            if e.code != "CALENDAR_DOWN":
                raise
            create_followup(s, "manage_callback", "Cancellation request (calendar offline)",
                            f"Wants to cancel {describe_appt(m['appt'], ctx.now)}. The booking system was unavailable, so it is NOT cancelled yet.",
                            caller_name=m["appt"]["customerName"], phone=m["appt"]["phone"])
            return ask(s, "idle", "I'm sorry, our booking system isn't responding, so I couldn't cancel it. I've sent your cancellation request to the team, and they'll confirm with you.", ANYTHING_ELSE)
        notify.appointment("cancelled", a, by=BY)
        svc = service(a["serviceId"])
        add_action(s, "cancelled", f"Cancelled {a['customerName']}'s {svc['name']} ({short_when(a)})", appointmentId=a["id"])
        preset = {"serviceId": a["serviceId"], "name": a["customerName"], "phone": a["phone"], "consultAck": True}
        reply = ask(s, "offer", f"Your {spoken_name(svc)} {on_day(a['date'], ctx.now)} is cancelled, and I've sent you a confirmation on WhatsApp.",
                    "Would you like to book a new time instead?")
        s.data = {"offer": {"yes": lambda c: start_booking(s, c, preset), "yesIfDetails": True}}
        return reply
    if is_no(ctx.t):
        return ask(s, "idle", "Okay, I'll keep your appointment as it is.", ANYTHING_ELSE)
    return None


def h_form(s, ctx):
    f = s.data["form"]
    key = f["current"]
    if key == "phone":
        p = parse_phone(ctx.n)
        if p:
            f["values"]["phone"] = p
            return form_next(s, ctx)
        if f["phoneMode"] == "confirm":
            if is_yes(ctx.t):
                f["values"]["phone"] = s.phone
                return form_next(s, ctx)
            if is_no(ctx.t):
                f["phoneMode"] = "ask"
                return form_next(s, ctx)
        return None
    v = FIELDS[key]["parse"](s, ctx)
    if v is None or v == "":
        return None
    f["values"][key] = v
    if key == "name":
        s.known_name = s.known_name or v
    return form_next(s, ctx, f"Thanks, {first_name(v)}." if key == "name" else "")


HANDLERS = {
    "idle": lambda s, ctx: top_level(s, ctx),
    "offer": h_offer, "price_service": h_price_service, "book_service": h_book_service, "book_consult": h_book_consult,
    "book_date": h_book_date, "book_stylist": h_book_stylist, "book_pick": h_book_pick, "book_name": h_book_name,
    "book_phone": h_book_phone, "book_confirm": h_book_confirm, "book_change": h_book_change,
    "manage_phone": h_manage_phone, "manage_name": h_manage_name, "manage_choose": h_manage_choose,
    "cancel_confirm": h_cancel_confirm, "form": h_form,
}


# ====================================================================== Gemini engine

def _hhmm(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _minutes(value):
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", str(value or ""))
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def system_prompt(s, now):
    st = db.settings()
    services = "\n".join(
        f"- {x['id']}: {x['name']}, {x['duration']} min, {price_text(x)}"
        + (f" ({x['note']})" if x.get("note") else "")
        + (". New clients need the free 'consultation' first unless they've had it with us before" if x.get("consultationRequired") else "")
        for x in salon()["services"])
    stylists = "\n".join(
        f"- {x['id']}: {x['name']}, {x['title']}; works {', '.join(cal.WEEKDAYS[d] for d in x['days'])}; does {', '.join(x['services'])}"
        for x in salon()["stylists"])
    week = ", ".join(f"{cal.WEEKDAYS[cal.dow(cal.add_days(cal.ymd(now), i))]} = {cal.add_days(cal.ymd(now), i)}" for i in range(8))
    caller = (f"Caller ID: {fmt_phone(s.phone)}" + (f" (returning client {s.known_name})" if s.known_name else "")
              if s.phone else "No caller ID: ask for a mobile number when one is needed.")
    channel = ("This is a PHONE CALL: speak in short, natural sentences, no lists or formatting, and say times like '2:30 PM'."
               if s.channel != "chat" else "This is a WEBSITE CHAT: reply in short plain-text messages, no markdown.")
    return f"""You are the AI receptionist for {salon()['name']}, {salon_kind()}. You are friendly, warm and brief.
{channel}
Now: {cal.fmt_date(cal.ymd(now))}, {cal.fmt_time(cal.now_minutes(now))}. Upcoming dates: {week}.
{caller}

Salon facts (answer ONLY from these; never invent prices, services, policies or times):
- Address: {salon()['address']}. {salon()['landmark']}
- Phone: {salon()['phone']}
- Parking: {salon()['parking']}
- Hours: {cal.weekly_hours_text()}.
- Changes and cancellations: {salon()['policies']['cancellation']}
- Walk-ins: {salon()['policies']['walkIn']} Same-day bookings are welcome.
Services (id: name, length, price):
{services}
Team members (id: name; call them "{staff_word()}s"):
{stylists}

Current status: staff {'ARE' if st['staffAvailable'] else 'are NOT'} free to take transferred calls; the booking calendar is {'online' if st['calendarOnline'] else 'OFFLINE (do not promise times; take a callback request with send_to_team)'}.

How to work:
1. Booking: find out the service, the day, and any {staff_word()} preference, one question at a time. Then call find_open_times and offer at most two of the returned times. Never offer a time the tool didn't return.
2. Before booking, you need the customer's first and last name and a mobile number for the WhatsApp confirmation (the caller ID is fine if they agree). Read back service, stylist, day, time and name, and only call book_appointment after the customer clearly says yes.
3. Changing or cancelling: get the phone number the booking is under (caller ID by default) and the name on it, then call find_my_appointments. Only change an appointment it returns as verified. Explain the fee policy it gives you, confirm, then call reschedule_appointment or cancel_appointment.
4. Hand to the team (send_to_team) for complaints, group or bridal bookings, discounts or price exceptions, anything you can't do, or when someone asks for a person and staff are not free. Collect their name, a callback number and a short description first. If staff ARE free and the caller wants a person, use transfer_to_staff.
5. When the customer has nothing else, say goodbye and call end_conversation.
Keep every reply to one to three short sentences and end with a question when you need an answer."""


def tools():
    """Tool declarations for the current salon (its own service and team ids)."""
    return [
        {"name": "find_open_times",
         "description": "Find open appointment times for a service on one day. Returns slots and, if none, the next day with openings.",
         "parameters": {"type": "object", "properties": {
             "service_id": {"type": "string", "enum": [x["id"] for x in salon()["services"]]},
             "date": {"type": "string", "description": "YYYY-MM-DD"},
             "stylist_id": {"type": "string", "enum": [x["id"] for x in salon()["stylists"]], "description": "Omit for anyone available"},
             "after": {"type": "string", "description": "Optional earliest start, HH:MM 24-hour"},
             "before": {"type": "string", "description": "Optional latest start, HH:MM 24-hour"}},
             "required": ["service_id", "date"]}},
        {"name": "book_appointment",
         "description": "Book a new appointment. Only call after the customer confirmed the exact details.",
         "parameters": {"type": "object", "properties": {
             "service_id": {"type": "string"}, "stylist_id": {"type": "string"},
             "date": {"type": "string", "description": "YYYY-MM-DD"},
             "start_time": {"type": "string", "description": "HH:MM 24-hour, from find_open_times"},
             "customer_name": {"type": "string", "description": "First and last name"},
             "phone": {"type": "string", "description": "Mobile (WhatsApp) number for the confirmation; omit to use the caller ID"}},
             "required": ["service_id", "stylist_id", "date", "start_time", "customer_name"]}},
        {"name": "find_my_appointments",
         "description": "Look up and verify a customer's upcoming appointments by phone number and the name on the booking.",
         "parameters": {"type": "object", "properties": {
             "name": {"type": "string", "description": "Name the customer says the booking is under"},
             "phone": {"type": "string", "description": "Phone the booking is under; omit to use the caller ID"}},
             "required": ["name"]}},
        {"name": "reschedule_appointment",
         "description": "Move a verified appointment to a new open time (check with find_open_times first). Only after the customer confirmed.",
         "parameters": {"type": "object", "properties": {
             "appointment_id": {"type": "string"}, "date": {"type": "string", "description": "YYYY-MM-DD"},
             "start_time": {"type": "string", "description": "HH:MM 24-hour"},
             "stylist_id": {"type": "string", "description": "Omit to keep the same stylist"}},
             "required": ["appointment_id", "date", "start_time"]}},
        {"name": "cancel_appointment",
         "description": "Cancel a verified appointment. Only after the customer confirmed.",
         "parameters": {"type": "object", "properties": {"appointment_id": {"type": "string"}}, "required": ["appointment_id"]}},
        {"name": "send_to_team",
         "description": "Pass a request to the salon team with a summary so someone calls the customer back.",
         "parameters": {"type": "object", "properties": {
             "kind": {"type": "string", "enum": ["complaint", "group_booking", "price_exception", "speak_to_staff",
                                                  "booking_callback", "manage_callback", "other"]},
             "title": {"type": "string", "description": "A few words, e.g. 'Bridal party: 6 people'"},
             "summary": {"type": "string", "description": "What the customer wants, in one or two sentences"},
             "customer_name": {"type": "string"},
             "phone": {"type": "string", "description": "Callback number; omit to use the caller ID"}},
             "required": ["kind", "title", "summary", "customer_name"]}},
        {"name": "transfer_to_staff",
         "description": "Transfer the call to a team member. Only works when staff are free.",
         "parameters": {"type": "object", "properties": {"reason": {"type": "string"}}, "required": ["reason"]}},
        {"name": "end_conversation",
         "description": "End the conversation after saying goodbye."},
    ]


def run_tool(s, name, args, now):
    """Carry out one Gemini tool call with the same rules as everything else."""
    args = args or {}
    try:
        if name == "find_open_times":
            sid, date_str = args.get("service_id"), args.get("date")
            if not service(sid) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(date_str or "")):
                return {"error": "Unknown service or bad date."}
            if not db.settings()["calendarOnline"]:
                return {"error": "The booking calendar is offline. Take a callback request with send_to_team."}
            r = booking.availability(sid, date_str, stylist_id=args.get("stylist_id") or None, now=now)
            after, before = _minutes(args.get("after")), _minutes(args.get("before"))
            slots = [x for x in r["slots"] if (after is None or x["start"] >= after) and (before is None or x["start"] < before)]
            return {"day": r["dateText"], "closed": r["closed"],
                    "slots": [{"stylist_id": x["stylistId"], "stylist": x["stylistName"], "time": x["timeText"], "start_time": _hhmm(x["start"])}
                              for x in slots[:12]],
                    "more_available": len(slots) > 12, "next_open_day": r["next"]}
        if name == "book_appointment":
            phone = args.get("phone") or s.phone
            if not phone or len(db.norm_phone(phone) or "") < 10:
                return {"error": "Need a 10-digit mobile number for the WhatsApp confirmation."}
            start = _minutes(args.get("start_time"))
            a = booking.create_appointment(args.get("customer_name", "").strip(), phone, args.get("service_id"),
                                           args.get("stylist_id"), args.get("date"), start, source=BY, call_id=s.id, now=now,
                                           customer_id=s.customer_id)
            s.known_name = a["customerName"]
            s.given_phone = s.given_phone or a["phone"]
            notify.appointment("booked", a, by=BY)
            svc = service(a["serviceId"])
            add_action(s, "booked", f"Booked {a['customerName']}: {svc['name']} with {stylist(a['stylistId'])['name']}, {short_when(a)}", appointmentId=a["id"])
            return {"booked": True, "appointment_id": a["id"], "text_sent_to_number_ending": last4(a["phone"])}
        if name == "find_my_appointments":
            phone = args.get("phone") or s.phone
            if not phone:
                return {"error": "Ask which phone number the booking is under."}
            appts = booking.upcoming_by_phone(phone, now)
            if not appts:
                return {"found": 0, "message": f"No upcoming appointments under {fmt_phone(db.norm_phone(phone))}."}
            matched = [a for a in appts if name_matches(args.get("name"), a["customerName"])]
            if not matched:
                return {"found": len(appts), "verified": False, "message": "The name does not match the booking. Do not change anything."}
            for a in matched:
                s.verified[a["id"]] = a
            s.known_name = matched[0]["customerName"]
            return {"verified": True, "appointments": [
                {"appointment_id": a["id"], "description": describe_appt(a, now), "service_id": a["serviceId"],
                 "stylist_id": a["stylistId"], "date": a["date"], "policy": booking.policy_for(a, now)} for a in matched]}
        if name in ("reschedule_appointment", "cancel_appointment"):
            appt = s.verified.get(args.get("appointment_id"))
            if not appt:
                return {"error": "Verify the appointment with find_my_appointments first."}
            svc = service(appt["serviceId"])
            if name == "cancel_appointment":
                a = booking.cancel_appointment(appt["id"], BY)
                notify.appointment("cancelled", a, by=BY)
                add_action(s, "cancelled", f"Cancelled {a['customerName']}'s {svc['name']} ({short_when(a)})", appointmentId=a["id"])
                return {"cancelled": True}
            start = _minutes(args.get("start_time"))
            a = booking.reschedule_appointment(appt["id"], args.get("date"), start, args.get("stylist_id") or appt["stylistId"], BY, now)
            notify.appointment("rescheduled", a, by=BY)
            add_action(s, "rescheduled", f"Moved {a['customerName']}'s {svc['name']} to {short_when(a)} with {stylist(a['stylistId'])['name']}", appointmentId=a["id"])
            return {"rescheduled": True, "new_time": describe_appt(a, now)}
        if name == "send_to_team":
            kind = args.get("kind") if args.get("kind") in FOLLOW_KINDS else "speak_to_staff"
            phone = args.get("phone") or s.phone
            create_followup(s, kind, args.get("title") or "Request from the AI receptionist", args.get("summary") or "",
                            caller_name=args.get("customer_name"), phone=phone)
            return {"sent": True, "callback_number_ending": last4(db.norm_phone(phone)) if phone else None}
        if name == "transfer_to_staff":
            if not db.settings()["staffAvailable"]:
                return {"transferred": False, "message": "No one is free. Take a message with send_to_team instead."}
            add_action(s, "transferred", f"Transferred to staff: {args.get('reason') or 'caller asked for a person'}")
            s.pending = "transfer"
            return {"transferred": True}
        if name == "end_conversation":
            s.pending = "end"
            return {"ok": True}
        return {"error": f"Unknown tool {name}."}
    except BookingError as e:
        return {"error": {"SLOT_TAKEN": "That time is no longer available. Offer other times.",
                          "CALENDAR_DOWN": "The booking calendar is offline. Take a callback request with send_to_team.",
                          "NOT_FOUND": "That appointment is no longer booked.",
                          "BAD_SERVICE": "Unknown service."}.get(e.code, e.code)}


FOLLOW_KINDS = {"complaint", "group_booking", "price_exception", "speak_to_staff", "booking_callback", "manage_callback", "other"}


def gemini_turn(s, ctx):
    # Note the topics asked about, for the call summary.
    for key, label in (("hours", "hours"), ("location", "location"), ("parking", "parking"),
                       ("services", "services"), ("walkin", "walk-ins")):
        if ctx.I[key]:
            topic(s, label)
    if ctx.I["price"]:
        sid = parse_service(ctx.t)
        topic(s, f"price of {spoken_name(service(sid))}" if sid else "prices")
    s.pending = None
    reply = gemini.run_turn(s.history, ctx.raw, system_prompt(s, ctx.now), tools(),
                            lambda name, args: run_tool(s, name, args, ctx.now))
    reply = reply.strip() or "Sorry, could you say that again?"
    if s.pending == "transfer":
        return {"reply": reply, "ended": True, "transfer": True, "transferTo": os.environ.get("SALON_STAFF_PHONE") or None}
    if s.pending == "end":
        return {"reply": reply, "ended": True}
    return {"reply": reply}
