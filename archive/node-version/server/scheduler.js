// Availability engine: opening hours, stylist working days and skills,
// service duration, and the cleanup buffer between appointments.

const salon = require('./salon');
const D = require('./dates');

function hoursFor(date) {
  const h = salon.hours[D.dow(date)];
  return h ? { open: D.hhmmToMin(h.open), close: D.hhmmToMin(h.close) } : null;
}

// Is there still time to book something today?
function todayHasTime(now) {
  const h = hoursFor(D.ymd(now));
  return !!h && D.nowMinutes(now) + salon.sameDayLeadMinutes + 30 <= h.close;
}

function isOpenNow(now) {
  const h = hoursFor(D.ymd(now));
  const m = D.nowMinutes(now);
  return !!h && m >= h.open && m < h.close;
}

function stylistsFor(serviceId, date) {
  return salon.stylists.filter(
    (st) => st.services.includes(serviceId) && (!date || st.days.includes(D.dow(date)))
  );
}

function overlaps(appointments, { stylistId, date, start, duration, excludeId }) {
  const buf = salon.bufferMinutes;
  return appointments.some(
    (a) =>
      a.status === 'booked' &&
      a.stylistId === stylistId &&
      a.date === date &&
      a.id !== excludeId &&
      start < a.start + a.duration + buf &&
      a.start < start + duration + buf
  );
}

// The single source of truth for "can this exact slot be booked right now?"
function isSlotValid(appointments, { serviceId, stylistId, date, start, excludeId }, now) {
  const svc = salon.service(serviceId);
  const st = salon.stylist(stylistId);
  const h = hoursFor(date);
  if (!svc || !st || !h) return false;
  if (!st.services.includes(serviceId) || !st.days.includes(D.dow(date))) return false;
  if (start < h.open || start + svc.duration > h.close) return false;
  const today = D.ymd(now);
  if (date < today) return false;
  if (date === today && start < D.nowMinutes(now) + salon.sameDayLeadMinutes) return false;
  return !overlaps(appointments, { stylistId, date, start, duration: svc.duration, excludeId });
}

// All open slots on one day, earliest first.
function findSlots(appointments, { serviceId, date, stylistId, after, before, excludeId }, now) {
  const svc = salon.service(serviceId);
  const h = hoursFor(date);
  if (!svc || !h) return [];
  const stylists = stylistId ? [salon.stylist(stylistId)].filter(Boolean) : stylistsFor(serviceId, date);
  const out = [];
  for (const st of stylists) {
    for (let t = h.open; t + svc.duration <= h.close; t += salon.slotIncrement) {
      if (after != null && t < after) continue;
      if (before != null && t >= before) continue;
      if (isSlotValid(appointments, { serviceId, stylistId: st.id, date, start: t, excludeId }, now)) {
        out.push({ stylistId: st.id, date, start: t });
      }
    }
  }
  const order = salon.stylists.map((s) => s.id);
  return out.sort((a, b) => a.start - b.start || order.indexOf(a.stylistId) - order.indexOf(b.stylistId));
}

// Pick at most two options to read out on the phone. With no stylist
// preference we offer two different stylists so the caller has a real choice.
function pickOffers(slots, { at = null, anyStylist = true } = {}) {
  if (!slots.length) return [];
  const sorted =
    at != null
      ? [...slots].sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at) || a.start - b.start)
      : slots;
  const first = sorted[0];
  let second = null;
  if (anyStylist) second = sorted.find((s) => s.stylistId !== first.stylistId && s.date === first.date);
  if (!second) second = sorted.find((s) => s.date === first.date && Math.abs(s.start - first.start) >= 60);
  if (!second) second = sorted.find((s) => s !== first && s.start !== first.start);
  return [first, second].filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}

// First day after `query.date` that has any opening (up to `days` ahead).
function nextAvailable(appointments, query, now, days = 21) {
  for (let i = 1; i <= days; i++) {
    const date = D.addDays(query.date, i);
    const slots = findSlots(appointments, { ...query, date, after: null, before: null }, now);
    if (slots.length) return { date, slots };
  }
  return null;
}

// "Monday 10 AM to 6 PM, Tuesday through Friday 9 AM to 7 PM, ..."
function weeklyHoursText() {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const groups = [];
  for (const d of order) {
    const h = salon.hours[d];
    const key = h ? `${h.open}-${h.close}` : 'closed';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.days.push(d);
    else groups.push({ key, days: [d], h });
  }
  const parts = groups.map((g) => {
    const first = D.WEEKDAYS[g.days[0]];
    const lastDay = D.WEEKDAYS[g.days[g.days.length - 1]];
    const label = g.days.length === 1 ? first : g.days.length === 2 ? `${first} and ${lastDay}` : `${first} through ${lastDay}`;
    if (!g.h) return `closed on ${label}`;
    return `${label} ${D.fmtHour(D.hhmmToMin(g.h.open))} to ${D.fmtHour(D.hhmmToMin(g.h.close))}`;
  });
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

module.exports = {
  hoursFor, todayHasTime, isOpenNow, stylistsFor, isSlotValid, findSlots, pickOffers, nextAvailable,
  weeklyHoursText,
};
