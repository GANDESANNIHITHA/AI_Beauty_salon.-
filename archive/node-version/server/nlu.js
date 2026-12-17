// Language understanding for phone conversations: what the caller wants
// (intents) and the details they mention (service, day, time, stylist,
// name, phone number, group size). Works offline, with no API keys.

const salon = require('./salon');
const scheduler = require('./scheduler');
const D = require('./dates');

const WEEKDAY_WORDS = {
  sunday: 0, monday: 1, tuesday: 2, tues: 2, wednesday: 3, weds: 3, thursday: 4, thurs: 4,
  friday: 5, saturday: 6,
};
const MONTH_WORDS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};
const NUM_WORDS = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
};

// Lower-case, unify apostrophes, "p.m." -> "pm", drop punctuation.
function norm(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\b([ap])\.\s?m\b\.?/g, '$1m')
    .replace(/(\d)\.(\d)/g, '$1:$2')
    .replace(/[^a-z0-9:'\/$\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Same as norm() but spoken numbers become digits: "two thirty" -> "2:30".
function numeric(t) {
  let n = t.replace(/\bo'?clock\b/g, '').replace(/\bnoon\b/g, '12:00 pm').replace(/\bmidday\b/g, '12:00 pm');
  // "the first one", "that one", "no one" are not the number 1.
  n = n.replace(/\b(first|second|third|last|other|that|this|the|later|earlier|early|late|either|which|any|every|no|some|each|good|morning|afternoon) one\b/g, '$1 onex');
  n = n.replace(/\b[a-z]+\b/g, (w) => (w in NUM_WORDS && w !== 'oh' ? String(NUM_WORDS[w]) : w));
  n = n.replace(/\bonex\b/g, 'one');
  n = n.replace(/\b(20|30|40|50) ([1-9])\b/g, (_, a, b) => String(Number(a) + Number(b)));
  n = n.replace(/\b(1[0-2]|[1-9]) (00|15|30|45)\b/g, '$1:$2');
  return n.replace(/\s+/g, ' ').trim();
}

const rx = {
  human: /\b(speak|talk|chat)\s+(to|with)\s+(a |an |the |someone|somebody|anyone|person|human|real|staff|manager|owner|stylist|receptionist|team)|\b(real person|human|operator|representative|front desk)\b|\bthe manager\b/,
  complaint: /\b(complain|complaint|unhappy|not happy|upset|terrible|awful|horrible|bad experience|disappointed|ruined|botched|refund|messed up|unacceptable|rude)\b/,
  priceException: /\b(discount|cheaper|price match|coupon|lower (the )?price|negotiate|waive|special price|better price|any deals?)\b/,
  group: /\b(bridal|bride|brides|wedding|bridesmaids?|group|party of|prom|quincea|for (\d+|two|three|four|five|six|seven|eight|nine|ten) (people|of us|ladies|girls|women|guests))\b|\b(bridal|wedding|birthday|bachelorette) party\b/,
  cancel: /\bcancel(l?ing|l?ed)?\b/,
  reschedule: /\b(reschedul\w*|move|change|push|switch|shift)\b.{0,40}\b(appointment|booking|appt|time|it|day)\b|\breschedul/,
  walkin: /\bwalk[\s-]?ins?\b|\bjust (come|stop|drop) (in|by)\b|\bdrop[\s-]?in\b/,
  hours: /\b(hours|what time do you|when do you|are you open|you open|open (on|today|tomorrow|until|till|late|now)|clos(e|es|ing)|opening time)\b/,
  location: /\b(where are you|where is the salon|where's the salon|address|located|location|directions|how do i get there|find you)\b/,
  parking: /\bpark(ing)?\b/,
  price: /\b(how much|price|prices|pricing|cost|costs|charge|rates?|expensive|fee)\b/,
  services: /\b(what services|which services|services do you|what do you offer|do you offer|your services|service menu|menu)\b/,
  book: /\b(book|booking|appointment|appt|schedule|available|availability|openings?|slot|reserve|come in|get (a|an|my|in)|need (a|an)|want (a|an)|like (a|an)|fit me in|squeeze me in)\b/,
  bye: /\b(bye|goodbye|good bye|that's all|that is all|that's it|that's everything|nothing else|no thanks|no thank you|hang up|i'm good|im good|all set|have a good)\b/,
  thanks: /\b(thanks|thank you|thank u|appreciate it)\b/,
};

function intents(t) {
  const out = {};
  for (const [k, r] of Object.entries(rx)) out[k] = r.test(t);
  return out;
}

const YES = /^(yes|yeah|yea|yep|yup|ya|sure|ok|okay|correct|right|perfect|absolutely|definitely|please|sounds good|sounds great|that works|that'?s fine|fine|go ahead|do it|book it|great|alright|all right|of course|please do|confirm|that'?s right|that'?s correct|works for me|let'?s do (it|that)|i do|it is|that one)\b/;
const YES_ANY = /\b(yes|yeah|yep|sure|sounds good|that works|go ahead|book it|please do|let'?s do it|that'?s perfect)\b/;
const NO = /^(no|nope|nah|not really|no thanks|no thank you|don'?t|do not|never ?mind|nevermind|cancel that|wrong|that'?s wrong|that'?s not right|not that|neither)\b/;

const isYes = (t) => YES.test(t) || (YES_ANY.test(t) && !NO.test(t));
const isNo = (t) => NO.test(t);

// ---------- services ----------
const SERVICE_PATTERNS = [
  ['consultation', /\bconsult(ation)?s?\b/],
  ['balayage', /\bbal(a|l)?y(a|e)ge?\b|\bbalayage\b|\bbali age\b/],
  ['highlights', /\bhigh ?lights?\b|\bfoils?\b|\blowlights?\b/],
  ['updo', /\bup ?-?dos?\b|\bspecial occasion\b|\bformal (style|hair)\b/],
  ['mens', /\b(men'?s|mans?'?s?|male|gentleman'?s|guy'?s) (cut|haircut|hair ?cut)\b|\bbuzz ?cut\b|\bfade\b|\bbeard\b|\bbarber\b/],
  ['kids', /\b(kids?|kid's|child|child's|children|children's|son|son's|daughter|daughter's|toddler|boy|boy's)\b.*\b(cut|haircut|hair ?cut|trim)\b/],
  ['color', /\bcolou?r(ing|ed)?\b|\bdye\b|\broots?\b|\btouch ?up\b|\bgr[ae]y coverage\b|\btint\b/],
  ['blowout', /\bblow ?-?outs?\b|\bblow ?-?dr(y|ies)\b|\bblowdry\b|\bstyling\b/],
  ['haircut', /\bhair ?cuts?\b|\bcuts?\b|\btrims?\b|\bbangs?\b/],
];

function parseService(t) {
  for (const [id, r] of SERVICE_PATTERNS) if (r.test(t)) return id;
  return null;
}

function parseServices(t) {
  return SERVICE_PATTERNS.filter(([, r]) => r.test(t)).map(([id]) => id);
}

// ---------- stylists ----------
const ANY_STYLIST = /\b(anyone|anybody|any one|no preference|don'?t have a preference|do not have a preference|doesn'?t matter|does not matter|don'?t care|whoever|any stylist|either|either one|whichever|first available|no one in particular|nobody in particular|anyone'?s fine)\b/;

// Returns a stylist id, 'any', or null. In the "preferred stylist?" step a
// plain "no" also means "anyone".
function parseStylist(t, { answeringPreference = false } = {}) {
  for (const st of salon.stylists) {
    if (new RegExp(`\\b${st.name.toLowerCase()}\\b`).test(t)) return st.id;
  }
  if (ANY_STYLIST.test(t)) return 'any';
  if (answeringPreference && (isNo(t) || /\bnot really\b/.test(t))) return 'any';
  return null;
}

function stylistsMentioned(t) {
  return salon.stylists.filter((st) => new RegExp(`\\b${st.name.toLowerCase()}\\b`).test(t)).map((s) => s.id);
}

// ---------- dates ----------
function parseDate(t, now) {
  const today = D.ymd(now);
  if (/\bday after tomorrow\b/.test(t)) return D.addDays(today, 2);
  if (/\b(today|tonight|this (morning|afternoon|evening)|later today|right now)\b/.test(t)) return today;
  if (/\btomorrow\b/.test(t)) return D.addDays(today, 1);

  const year = now.getFullYear();
  const mk = (m, d) => {
    if (m < 0 || m > 11 || d < 1 || d > 31) return null;
    let s = D.ymd(new Date(year, m, d));
    if (s < today) s = D.ymd(new Date(year + 1, m, d));
    return s;
  };

  let m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (m) return mk(MONTH_WORDS[m[1]], Number(m[2]));
  m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/);
  if (m) return mk(MONTH_WORDS[m[2]], Number(m[1]));
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/);
  if (m) return mk(Number(m[1]) - 1, Number(m[2]));

  m = t.match(/\b(next|this|coming)?\s*(sunday|monday|tuesday|tues|wednesday|weds|thursday|thurs|friday|saturday)s?\b/);
  if (m) {
    const w = WEEKDAY_WORDS[m[2]];
    let diff = (w - now.getDay() + 7) % 7;
    if (diff === 0 && (m[1] === 'next' || !scheduler.todayHasTime(now))) diff = 7;
    return D.addDays(today, diff);
  }
  if (/\b(this|the) weekend\b/.test(t)) {
    const diff = (6 - now.getDay() + 7) % 7;
    return D.addDays(today, diff === 0 && !scheduler.todayHasTime(now) ? 7 : diff);
  }
  if (/\bnext week\b/.test(t)) return D.addDays(today, ((8 - now.getDay()) % 7) || 7);

  m = t.match(/\bthe (\d{1,2})(st|nd|rd|th)\b/);
  if (m) {
    const d = Number(m[1]);
    let s = D.ymd(new Date(year, now.getMonth(), d));
    if (s < today) s = D.ymd(new Date(year, now.getMonth() + 1, d));
    return s;
  }
  return null;
}

// ---------- times ----------
function toMin(h, mm, ap) {
  h = Number(h);
  const m = Number(mm || 0);
  if (m > 59) return null;
  if (h > 23) return null;
  if (h > 12) return ap ? null : h * 60 + m; // 24-hour clock, e.g. 14:30
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 7) h += 12; // "after 2" means 2 PM at a salon
  return h * 60 + m;
}

const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?';

// What part of the day the caller wants. Returns { after, before, at, label } or null.
function parseTimePref(n) {
  let m;
  if ((m = n.match(new RegExp(`\\b(?:after|from|past|later than|any ?time after)\\s+${TIME}\\b`)))) {
    const v = toMin(m[1], m[2], m[3]);
    if (v != null) return { after: v, label: `after ${D.fmtHour(v)}` };
  }
  if ((m = n.match(new RegExp(`\\b(?:before|by|earlier than|no later than)\\s+${TIME}\\b`)))) {
    const v = toMin(m[1], m[2], m[3]);
    if (v != null) return { before: v, label: `before ${D.fmtHour(v)}` };
  }
  if ((m = n.match(new RegExp(`\\b(?:at|around|about|near|say)\\s+${TIME}\\b`))) || (m = n.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/)) || (m = n.match(/\b(\d{1,2})()\s*(am|pm)\b/))) {
    const v = toMin(m[1], m[2], m[3]);
    if (v != null) return { at: v, label: `around ${D.fmtHour(v)}` };
  }
  if (/\b(morning|early)\b/.test(n)) return { before: 12 * 60, label: 'in the morning' };
  if (/\b(lunch|lunchtime|midday)\b/.test(n)) return { at: 12 * 60, label: 'around lunchtime' };
  if (/\bafternoon\b/.test(n)) return { after: 12 * 60, before: 17 * 60, label: 'in the afternoon' };
  if (/\b(evening|after work|end of the day|late)\b/.test(n)) return { after: 16 * 60, label: 'later in the day' };
  return null;
}

// Every time-of-day mentioned, with both AM/PM readings when unclear.
function extractTimes(n) {
  const out = [];
  const re = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/g;
  let m;
  while ((m = re.exec(n))) {
    const h = Number(m[1]);
    const mm = Number(m[2] || 0);
    if (mm > 59) continue;
    if (!m[2] && !m[3] && h > 12) continue;
    if (m[3]) {
      const v = toMin(h, mm, m[3]);
      if (v != null) out.push(v);
    } else if (h <= 12) {
      out.push((h % 12) * 60 + mm, ((h % 12) + 12) * 60 + mm);
    } else out.push(h * 60 + mm);
  }
  return out;
}

// Which of the offered slots did the caller choose? Returns an index or -1.
function pickOffer(t, n, offers, now) {
  if (!offers || !offers.length) return -1;
  const times = extractTimes(n);
  const names = stylistsMentioned(t);
  const date = parseDate(t, now);
  if (times.length || names.length || date) {
    const hits = offers
      .map((o, i) => ({ o, i }))
      .filter(({ o }) => (!times.length || times.includes(o.start)) && (!names.length || names.includes(o.stylistId)) && (!date || o.date === date));
    if (hits.length >= 1 && (times.length || names.length)) return hits[0].i;
  }
  if (/\b(first|earlier one|earliest|former|1st|the early one|first one|sooner)\b/.test(t)) return 0;
  if (/\b(second|latter|last|2nd|second one|the later one|other one|later one)\b/.test(t)) return offers.length - 1;
  return -1;
}

const wantsLater = (t) => /\b(anything|something|any|nothing|have) (later|after that)\b|\blater (time|in the day|than that|one)\b|\btoo early\b/.test(t) && !/\blater one\b/.test(t);
const wantsEarlier = (t) => /\b(anything|something|any|nothing|have) (earlier|sooner|before that)\b|\bearlier (time|in the day|than that)\b|\btoo late\b/.test(t) && !/\bearlier one\b/.test(t);

// ---------- people ----------
const NOT_NAME = new Set([
  'yes', 'yeah', 'yep', 'sure', 'ok', 'okay', 'no', 'nope', 'um', 'uh', 'hmm', 'well', 'so', 'hi', 'hello',
  'it', 'its', "it's", 'is', 'my', 'name', 'the', 'a', 'please', 'thanks', 'thank', 'you', 'and', 'this',
  'i', "i'm", 'im', 'am', 'under', 'for', 'booking', 'appointment', 'call', 'me', 'just', 'actually', 'oh',
  'that', 'what', 'why', 'how', 'when', 'where', 'who', 'can', 'could', 'would', 'do', 'does', 'want',
  'need', 'book', 'cancel', 'not', 'sorry', 'hey', 'speaking', 'here', 'last', 'first', 'full',
]);

function titleCase(s) {
  return s.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

// "My name is Sarah Lee" / "it's Sarah" / (loose) "Sarah Lee"
function parseName(raw, { loose = false } = {}) {
  const r = String(raw || '').replace(/[.!?,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  const m = r.match(/\b(?:my name is|my name's|name is|name's|this is|it's|it is|i'm|i am|call me|under|for)\s+([a-z][a-z'’-]+(?:\s+[a-z][a-z'’-]+){0,2})/i);
  let words = null;
  if (m) words = m[1].split(/\s+/);
  else if (loose) words = r.split(/\s+/);
  if (!words) return null;
  words = words.filter((w) => /^[a-z][a-z'’-]*$/i.test(w) && !NOT_NAME.has(w.toLowerCase()));
  if (!words.length || words.length > 3) return null;
  return titleCase(words.join(' '));
}

function nameMatches(given, actual) {
  if (!given || !actual) return false;
  const a = actual.toLowerCase().split(/\s+/);
  return given.toLowerCase().split(/\s+/).some((w) => w.length >= 2 && a.includes(w));
}

function parsePhone(n) {
  let d = n.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? d : null;
}

function fmtPhone(d) {
  if (!d) return '';
  const p = String(d).slice(-10);
  return p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : String(d);
}

// Group size: "party of 6", "8 bridesmaids", or just "6" when we asked.
function parseCount(n, { answering = false } = {}) {
  let m = n.match(/\b(?:party of|group of|for|about|around|maybe)\s+(\d{1,3})\b/) ||
    n.match(/\b(\d{1,3})\s+(?:people|persons|guests|of us|ladies|girls|women|bridesmaids|members|in total|total|including)\b/);
  if (!m && answering) m = n.match(/\b(\d{1,3})\b/);
  const v = m ? Number(m[1]) : null;
  return v && v > 0 && v < 200 ? v : null;
}

module.exports = {
  norm, numeric, intents, isYes, isNo, parseService, parseServices, parseStylist, stylistsMentioned,
  parseDate, parseTimePref, extractTimes, pickOffer, wantsLater, wantsEarlier, parseName, nameMatches,
  parsePhone, fmtPhone, parseCount, titleCase,
};
