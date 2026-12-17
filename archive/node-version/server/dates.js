// Date helpers. Dates are local "YYYY-MM-DD" strings and times are minutes
// after midnight, which keeps the calendar math simple and timezone-safe.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const pad = (n) => String(n).padStart(2, '0');

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

function dow(s) {
  return parseYmd(s).getDay();
}

function hhmmToMin(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function nowMinutes(now) {
  return now.getHours() * 60 + now.getMinutes();
}

// 870 -> "2:30 PM", 960 -> "4:00 PM"
function fmtTime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 || 12}:${pad(m)} ${ap}`;
}

// 540 -> "9 AM", 1110 -> "6:30 PM"  (for opening hours)
function fmtHour(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  return m ? `${h % 12 || 12}:${pad(m)} ${ap}` : `${h % 12 || 12} ${ap}`;
}

// "Saturday, December 19"
function fmtDate(s) {
  const d = parseYmd(s);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

// "Sat, Dec 19"
function fmtDateShort(s) {
  const d = parseYmd(s);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)}, ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

// "today", "tomorrow", or "Saturday, December 19"
function fmtDay(s, now) {
  const today = ymd(now);
  if (s === today) return 'today';
  if (s === addDays(today, 1)) return 'tomorrow';
  return fmtDate(s);
}

function toDateTime(date, startMin) {
  const d = parseYmd(date);
  d.setMinutes(startMin);
  return d;
}

module.exports = {
  WEEKDAYS, MONTHS, ymd, parseYmd, addDays, dow, hhmmToMin, nowMinutes,
  fmtTime, fmtHour, fmtDate, fmtDateShort, fmtDay, toDateTime,
};
