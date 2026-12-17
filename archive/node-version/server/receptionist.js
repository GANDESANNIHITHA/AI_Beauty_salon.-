// The AI receptionist: a conversation manager that answers the call,
// works out what the caller needs, checks the live calendar, books /
// moves / cancels appointments, sends texts, and hands anything it should
// not handle to the salon team with a short summary.

const salon = require('./salon');
const store = require('./store');
const sch = require('./scheduler');
const nlu = require('./nlu');
const D = require('./dates');
const sms = require('./sms');

const sessions = new Map();
const ANYTHING_ELSE = 'Is there anything else I can help you with?';
const BY = 'ai-receptionist';

// ---------- small text helpers ----------
const join = (...parts) => parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
const firstName = (name) => String(name || '').split(' ')[0];
const last4 = (p) => String(p || '').slice(-4);

function withArticle(svc) {
  const n = salon.spokenName(svc);
  if (svc.id === 'highlights') return n;
  return `${/^[aeiou]/.test(n) ? 'an' : 'a'} ${n}`;
}

function onDay(date, now) {
  const d = D.fmtDay(date, now);
  return d === 'today' || d === 'tomorrow' ? d : `on ${d}`;
}

function durationText(min) {
  if (min < 60) return `${min} minutes`;
  if (min === 60) return 'an hour';
  if (min === 90) return 'an hour and a half';
  if (min % 60 === 0) return `${min / 60} hours`;
  return `${Math.floor(min / 60)} hours and ${min % 60} minutes`;
}

function list(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function describeAppt(a, now, { article = true } = {}) {
  const svc = salon.service(a.serviceId);
  const name = article ? withArticle(svc) : salon.spokenName(svc);
  return `${name} with ${salon.stylist(a.stylistId).name} ${onDay(a.date, now)} at ${D.fmtTime(a.start)}`;
}

function shortWhen(a) {
  return `${D.fmtDateShort(a.date)} ${D.fmtTime(a.start)}`;
}

// ---------- session plumbing ----------
function ask(s, stage, statement, question) {
  s.stage = stage;
  s.lastPrompt = question;
  if (stage === 'idle') s.data = {};
  return join(statement, question);
}

function addAction(s, type, text, extra = {}) {
  s.actions.push({ type, text, at: new Date().toISOString(), ...extra });
  syncCall(s);
}

function outcomeOf(s) {
  const types = s.actions.map((a) => a.type);
  for (const t of ['transferred', 'booked', 'rescheduled', 'cancelled', 'followup']) if (types.includes(t)) return t;
  return s.topics.size ? 'answered questions' : 'no action';
}

function summaryOf(s) {
  const parts = s.actions.map((a) => a.text);
  if (s.topics.size) parts.push(`Answered questions about ${list([...s.topics])}`);
  return parts.join('. ') || 'Caller did not complete a request.';
}

function syncCall(s) {
  store.updateCall(s.id, {
    callerPhone: s.phone || s.givenPhone || null,
    actions: s.actions,
    outcome: outcomeOf(s),
    summary: summaryOf(s),
    callerName: s.knownName || null,
  });
}

function finishCall(s, status) {
  s.ended = true;
  store.updateCall(s.id, {
    status,
    endedAt: new Date().toISOString(),
    callerPhone: s.phone || s.givenPhone || null,
    actions: s.actions,
    outcome: status === 'transferred' ? 'transferred' : outcomeOf(s),
    summary: summaryOf(s),
    callerName: s.knownName || null,
  });
  sessions.delete(s.id);
}

function greetingMode(now) {
  const m = store.settings().greetingMode;
  if (m === 'busy' || m === 'after_hours') return m;
  return sch.isOpenNow(now) ? 'busy' : 'after_hours';
}

function greetingText(mode, channel) {
  if (channel === 'chat') {
    return `Hi, welcome to ${salon.name}! I'm the salon's AI receptionist. I can book, move or cancel appointments and answer questions about services, prices, hours and parking. How can I help?`;
  }
  if (mode === 'after_hours') {
    return `Thanks for calling ${salon.name}. We're closed right now, but I'm the automated receptionist, and I can book or change appointments and answer questions. How can I help?`;
  }
  return `Thanks for calling ${salon.name}. I'm the automated receptionist; our stylists are with clients right now. How can I help?`;
}

// ---------- public API ----------
function startCall({ callerPhone, channel = 'web', externalId = null } = {}, now = new Date()) {
  const phone = store.normPhone(callerPhone);
  const known = phone ? store.findCustomerByPhone(phone) : null;
  const mode = greetingMode(now);
  const call = store.createCall({ callerPhone: phone, channel, externalId, greetingMode: mode, callerName: known && known.name });
  const s = {
    id: call.id,
    phone,
    channel,
    stage: 'idle',
    data: {},
    misses: 0,
    knownName: known ? known.name : null,
    actions: [],
    topics: new Set(),
    lastPrompt: 'How can I help?',
    ended: false,
  };
  sessions.set(call.id, s);
  const reply = greetingText(mode, channel);
  store.addTurn(call.id, 'ai', reply);
  return { callId: call.id, reply, greetingMode: mode };
}

function handleTurn(callId, text, now = new Date()) {
  const s = sessions.get(callId);
  if (!s) return { reply: 'This call has ended. Please call again if you need anything.', ended: true, error: 'NO_SESSION' };
  const raw = String(text || '').trim().slice(0, 500);
  if (!raw) {
    const reply = join("Sorry, I didn't hear anything.", s.lastPrompt);
    store.addTurn(callId, 'ai', reply);
    return { reply, ended: false };
  }
  store.addTurn(callId, 'caller', raw);
  const t = nlu.norm(raw);
  const ctx = { raw, t, n: nlu.numeric(t), now, I: nlu.intents(t) };

  let out;
  try {
    out = route(s, ctx);
  } catch (e) {
    console.error('[receptionist]', e);
    out = ask(s, 'idle', "Sorry, something went wrong on my end. I've let the team know.", ANYTHING_ELSE);
  }
  if (typeof out === 'string') out = { reply: out };
  store.addTurn(callId, 'ai', out.reply);
  if (out.ended) finishCall(s, out.transfer ? 'transferred' : 'completed');
  else syncCall(s);
  return { reply: out.reply, ended: !!out.ended, transfer: !!out.transfer, transferTo: out.transferTo || null };
}

function endCall(callId) {
  const s = sessions.get(callId);
  if (s && !s.ended) return finishCall(s, 'completed');
  const call = store.getCall(callId);
  if (call && call.status === 'active') store.updateCall(callId, { status: 'completed', endedAt: new Date().toISOString() });
}

// ---------- routing ----------
function route(s, ctx) {
  const { I, t } = ctx;
  if (s.stage !== 'form') {
    if (I.human) return startHandoff(s, ctx, 'speak_to_staff');
    if (I.complaint) return startHandoff(s, ctx, 'complaint');
  }
  const mentionsTask = /\b(cancel|book|appointment|reschedule)\b/.test(t);
  if (I.bye && !mentionsTask && (s.stage === 'idle' || /\b(bye|goodbye|hang up)\b/.test(t))) return hangUp(s);

  const handler = HANDLERS[s.stage] || HANDLERS.idle;
  const r = handler(s, ctx);
  if (r != null) {
    s.misses = 0;
    return r;
  }

  // Didn't fit the current step. A side question? ("what time do you close?")
  const info = infoAnswer(s, ctx);
  if (info) return s.stage === 'idle' ? ask(s, 'idle', info, ANYTHING_ELSE) : join(info, s.lastPrompt);

  // A change of topic? ("actually, I need to cancel my appointment")
  if (s.stage !== 'idle') {
    const switched = topLevel(s, ctx, { switching: true });
    if (switched) return switched;
  }

  s.misses += 1;
  if (s.misses >= 3) return startHandoff(s, ctx, 'confusion');
  return join(s.misses === 1 ? "Sorry, I didn't quite catch that." : "Sorry, I'm still not sure I understood.", s.lastPrompt);
}

function topLevel(s, ctx, { switching = false } = {}) {
  const { I, t, now } = ctx;
  if (I.group) return startGroup(s, ctx);
  if (I.priceException) return startHandoff(s, ctx, 'price_exception');
  if (/\bpolic(y|ies)\b/.test(t)) return switching ? null : ask(s, 'idle', infoAnswer(s, ctx), ANYTHING_ELSE);
  if (I.cancel && (!switching || /\b(appointment|booking|appt)\b/.test(t))) return startManage(s, ctx, 'cancel');
  if (I.reschedule && (!switching || /\b(appointment|booking|appt)\b/.test(t))) return startManage(s, ctx, 'reschedule');
  if (I.walkin) return handleWalkin(s, ctx);
  if (switching) {
    if (/\b(book|new appointment)\b/.test(t)) return startBooking(s, ctx);
    return null;
  }
  if (I.price && !/\bbook\b/.test(t)) return handlePrice(s, ctx);
  if ((I.hours || I.location || I.parking || I.services) && !I.book) {
    return ask(s, 'idle', infoAnswer(s, ctx), ANYTHING_ELSE);
  }
  if (I.book || nlu.parseService(t) || nlu.parseDate(t, now)) return startBooking(s, ctx);
  const info = infoAnswer(s, ctx);
  if (info) return ask(s, 'idle', info, ANYTHING_ELSE);
  if (I.thanks) return ask(s, 'idle', "You're welcome!", ANYTHING_ELSE);
  if (nlu.isNo(t)) return hangUp(s);
  if (nlu.isYes(t)) return ask(s, 'idle', '', 'Sure, what can I help you with?');
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(t)) return ask(s, 'idle', 'Hi there!', 'How can I help you today?');
  return null;
}

function hangUp(s) {
  return { reply: `Thanks for calling ${salon.name}. Have a wonderful day!`, ended: true };
}

// ---------- salon information ----------
function nextOpenDay(now) {
  for (let i = 1; i <= 7; i++) {
    const date = D.addDays(D.ymd(now), i);
    const h = sch.hoursFor(date);
    if (h) return { date, open: h.open };
  }
  return null;
}

function hoursAnswer(t, now) {
  const today = D.ymd(now);
  const asked = nlu.parseDate(t, now);
  if (asked && asked !== today) {
    const h = sch.hoursFor(asked);
    const day = D.WEEKDAYS[D.dow(asked)];
    return h ? `On ${day} we're open from ${D.fmtHour(h.open)} to ${D.fmtHour(h.close)}.` : `We're closed on ${day}s.`;
  }
  const h = sch.hoursFor(today);
  const m = D.nowMinutes(now);
  let first;
  if (h && m < h.open) first = `Today we open at ${D.fmtHour(h.open)} and close at ${D.fmtHour(h.close)}.`;
  else if (h && m < h.close) first = `We're open today until ${D.fmtHour(h.close)}.`;
  else {
    const nx = nextOpenDay(now);
    first = `We're closed for the rest of today. We open again ${D.fmtDay(nx.date, now)} at ${D.fmtHour(nx.open)}.`;
  }
  const general = /\b(hours|what days|weekend|week|sunday|days are you)\b/.test(t);
  return general ? `${first} Our regular hours are ${sch.weeklyHoursText()}.` : first;
}

function servicesAnswer() {
  const names = salon.services.filter((s) => s.id !== 'consultation').map((s) => s.name.toLowerCase().replace('single-process ', ''));
  return `We offer ${list(names)}, plus free color consultations.`;
}

function infoAnswer(s, ctx) {
  const { I, t, now } = ctx;
  const parts = [];
  if (I.hours) { parts.push(hoursAnswer(t, now)); s.topics.add('hours'); }
  if (I.location) { parts.push(`We're at ${salon.address}. ${salon.landmark}`); s.topics.add('location'); }
  if (I.parking) { parts.push(salon.parking); s.topics.add('parking'); }
  if (I.services) { parts.push(servicesAnswer()); s.topics.add('services'); }
  if (/\bpolic(y|ies)\b|\bcancellation\b|\blate fee\b/.test(t)) { parts.push(salon.policies.cancellation); s.topics.add('policies'); }
  if (s.stage !== 'idle') {
    if (I.walkin) { parts.push(salon.policies.walkIn); s.topics.add('walk-ins'); }
    const id = I.price && nlu.parseService(t);
    if (id) {
      const svc = salon.service(id);
      parts.push(`${svc.name} ${salon.priceText(svc)}.`);
      s.topics.add(`price of ${salon.spokenName(svc)}`);
    }
  }
  return parts.length ? parts.join(' ') : null;
}

// ---------- prices ----------
function handlePrice(s, ctx) {
  const id = nlu.parseService(ctx.t);
  if (!id) {
    return ask(s, 'price_service', '',
      "Sure. Which service would you like a price for? We offer haircuts, men's and kids' cuts, blowouts, color, highlights, balayage, and special-occasion updos.");
  }
  return priceAnswer(s, id);
}

function priceAnswer(s, id) {
  const svc = salon.service(id);
  s.topics.add(`price of ${salon.spokenName(svc)}`);
  let text = `${svc.name} ${salon.priceText(svc)}${svc.note ? `, ${svc.note}` : ''}, and takes about ${durationText(svc.duration)}.`;
  if (svc.consultationRequired) {
    text += ` Because every ${salon.spokenName(svc)} is customized, new clients start with a free 15-minute consultation so the stylist can give you an exact quote.`;
    s.data = { offer: { yes: (c) => startBooking(s, c, { serviceId: 'consultation', consultAck: true }), yesIfDetails: true } };
    s.stage = 'offer';
    return ask(s, 'offer', text, 'Would you like me to book the consultation?');
  }
  const out = ask(s, 'offer', text, `Would you like to book ${withArticle(svc)}?`);
  s.data = { offer: { yes: (c) => startBooking(s, c, { serviceId: id }), yesIfDetails: true } };
  return out;
}

// ---------- walk-ins ----------
function handleWalkin(s, ctx) {
  s.topics.add('walk-ins');
  const policy = salon.policies.walkIn;
  if (!salon.policies.sameDayBookings) return ask(s, 'idle', policy, ANYTHING_ELSE);
  if (!sch.todayHasTime(ctx.now)) {
    s.data = { book: { stylist: 'any' } };
    absorbBooking(s, ctx);
    s.data.book.date = null;
    return continueBooking(s, ctx, `${policy} We're closed for the rest of today, but I'd be glad to book you for another day.`);
  }
  s.data = { book: { date: D.ymd(ctx.now), stylist: 'any', walkin: true } };
  absorbBooking(s, ctx);
  return continueBooking(s, ctx, `${policy} Since we take same-day bookings, I can check today's openings for you.`);
}

// ---------- booking ----------
function startBooking(s, ctx, preset = {}) {
  s.data = { book: { ...preset } };
  absorbBooking(s, ctx);
  return continueBooking(s, ctx);
}

// Pull any booking details out of what the caller just said.
function absorbBooking(s, ctx) {
  const b = s.data.book;
  const { t, n, now } = ctx;
  let changed = false;
  const svc = !b.rescheduleId && nlu.parseService(t);
  if (svc && svc !== b.serviceId) {
    b.serviceId = svc;
    b.consultAck = false;
    changed = true;
  }
  let date = nlu.parseDate(t, now);
  if (!date && /\b(earliest|soonest|as soon as possible|asap|first available|next available|any ?day|whenever)\b/.test(t)) {
    date = D.ymd(now);
  }
  if (date && date !== b.date) {
    b.date = date;
    changed = true;
  }
  const tp = nlu.parseTimePref(n);
  if (tp) {
    b.after = tp.after ?? null;
    b.before = tp.before ?? null;
    b.at = tp.at ?? null;
    b.timeLabel = tp.label;
    changed = true;
  }
  const st = nlu.parseStylist(t, { answeringPreference: s.stage === 'book_stylist' });
  if (st && st !== b.stylist) {
    b.stylist = st;
    changed = true;
  }
  if (changed) {
    b.slot = null;
    b.offers = null;
  }
  return changed;
}

function continueBooking(s, ctx, lead = '') {
  const b = s.data.book;
  const { now } = ctx;
  if (!b.serviceId) {
    return ask(s, 'book_service', lead, b.walkin
      ? "What service are you looking for?"
      : 'What service would you like to book? For example, a haircut, color, or a blowout.');
  }
  const svc = salon.service(b.serviceId);
  const sname = salon.spokenName(svc);

  if (svc.consultationRequired && !b.consultAck && !b.rescheduleId) {
    return ask(s, 'book_consult',
      join(lead, `${svc.name} ${salon.priceText(svc)}${svc.note ? `, ${svc.note}` : ''}. Because every ${sname} is customized, new ${sname} clients start with a free 15-minute consultation.`),
      `Would you like me to book the consultation? If you've had ${sname} with us before, just let me know and I'll book the full appointment.`);
  }

  if (b.stylist && b.stylist !== 'any') {
    const st = salon.stylist(b.stylist);
    if (!st.services.includes(svc.id)) {
      const others = sch.stylistsFor(svc.id).map((x) => x.name);
      b.stylist = undefined;
      return ask(s, 'book_stylist',
        join(lead, `${st.name} doesn't do ${sname} appointments, but ${list(others)} ${others.length > 1 ? 'do' : 'does'}.`),
        others.length > 1 ? 'Would you like one of them, or is anyone fine?' : `Would ${others[0]} work for you?`);
    }
  }

  if (!b.date) {
    return ask(s, 'book_date', lead, b.rescheduleId ? 'What day would you like to move it to?' : 'What day works best for you?');
  }

  if (b.stylist == null) {
    if (sch.stylistsFor(svc.id).length <= 1) b.stylist = 'any';
    else return ask(s, 'book_stylist', lead, 'Do you have a preferred stylist?');
  }

  if (!b.slot) return offerTimes(s, ctx, lead);

  if (!b.name) {
    if (s.knownName) b.name = s.knownName;
    else return ask(s, 'book_name', lead, 'Can I get your first and last name for the booking?');
  }
  if (!b.phone) {
    if (s.phone) b.phone = s.phone;
    else return ask(s, 'book_phone', lead, 'What mobile number should I text the confirmation to?');
  }
  return ask(s, 'book_confirm', lead, confirmQuestion(b));
}

function confirmQuestion(b) {
  const svc = salon.service(b.serviceId);
  const st = salon.stylist(b.slot.stylistId);
  const when = `${D.fmtDate(b.slot.date)} at ${D.fmtTime(b.slot.start)}`;
  if (b.rescheduleId) {
    return `Just to confirm: I'll move your ${salon.spokenName(svc)} from ${D.fmtDate(b.from.date)} at ${D.fmtTime(b.from.start)} to ${when} with ${st.name}. Shall I make that change?`;
  }
  return `Just to confirm: ${withArticle(svc)} with ${st.name} on ${when}, under the name ${b.name}. Shall I book it?`;
}

function describeRequest(b, now) {
  const svc = b.serviceId ? salon.service(b.serviceId) : null;
  const parts = [svc ? withArticle(svc) : 'an appointment'];
  if (b.slot) parts.push(`${onDay(b.slot.date, now)} at ${D.fmtTime(b.slot.start)} with ${salon.stylist(b.slot.stylistId).name}`);
  else {
    if (b.date) parts.push(onDay(b.date, now));
    if (b.timeLabel) parts.push(b.timeLabel);
    if (b.stylist && b.stylist !== 'any') parts.push(`with ${salon.stylist(b.stylist).name}`);
  }
  return parts.join(' ');
}

function offerTimes(s, ctx, lead = '') {
  const b = s.data.book;
  const { now } = ctx;
  const svc = salon.service(b.serviceId);

  if (!store.settings().calendarOnline) return calendarDown(s, ctx, lead);

  const appts = store.appointments();
  const stylistId = b.stylist && b.stylist !== 'any' ? b.stylist : null;
  const base = { serviceId: svc.id, date: b.date, excludeId: b.rescheduleId };
  const hasWindow = b.after != null || b.before != null;
  let anyStylist = !stylistId;
  let note = '';

  let slots = sch.findSlots(appts, { ...base, stylistId, after: b.after, before: b.before }, now);

  if (!slots.length && stylistId) {
    const others = sch.findSlots(appts, { ...base, stylistId: null, after: b.after, before: b.before }, now);
    if (others.length) {
      slots = others;
      anyStylist = true;
      note = `${salon.stylist(stylistId).name} is booked then, but`;
    }
  }
  if (!slots.length && hasWindow) {
    let sameDay = sch.findSlots(appts, { ...base, stylistId }, now);
    if (!sameDay.length && stylistId) {
      sameDay = sch.findSlots(appts, { ...base, stylistId: null }, now);
      anyStylist = true;
    }
    if (sameDay.length) {
      slots = sameDay;
      note = `I don't have anything ${b.timeLabel} ${onDay(b.date, now)}, but`;
    }
  }
  if (!slots.length) {
    let nx = sch.nextAvailable(appts, { ...base, stylistId }, now);
    if (!nx && stylistId) {
      nx = sch.nextAvailable(appts, { ...base, stylistId: null }, now);
      anyStylist = true;
    }
    if (nx) {
      slots = nx.slots;
      const today = D.ymd(now);
      const why = !sch.hoursFor(b.date)
        ? `We're closed ${onDay(b.date, now)}.`
        : b.date === today && !sch.todayHasTime(now)
          ? "We don't have any more openings today."
          : `I don't have any openings for ${withArticle(svc)} ${onDay(b.date, now)}.`;
      note = `${why} The next available day is ${D.fmtDay(nx.date, now)}.`;
    }
  }
  if (!slots.length) return noAvailability(s, ctx, lead);

  const offers = sch.pickOffers(slots, { at: b.at, anyStylist });
  b.offers = offers;
  const desc = (o) => `${D.fmtTime(o.start)} with ${salon.stylist(o.stylistId).name}`;
  const options = offers.length === 2 ? `${desc(offers[0])} or ${desc(offers[1])}` : desc(offers[0]);
  return ask(s, 'book_pick', join(lead, note, `I have ${options}.`), offers.length === 2 ? 'Which works better?' : 'Does that work for you?');
}

function commitBooking(s, ctx) {
  const b = s.data.book;
  const { now } = ctx;
  const svc = salon.service(b.serviceId);
  const slot = b.slot;
  const st = salon.stylist(slot.stylistId);
  try {
    if (b.rescheduleId) {
      const a = store.rescheduleAppointment(b.rescheduleId, { date: slot.date, start: slot.start, stylistId: slot.stylistId }, BY, now);
      sms.sendAppointment('rescheduled', a);
      addAction(s, 'rescheduled', `Moved ${a.customerName}'s ${svc.name} to ${shortWhen(a)} with ${st.name}`, { appointmentId: a.id });
      return ask(s, 'idle',
        `Done. Your ${salon.spokenName(svc)} is now ${onDay(a.date, now)} at ${D.fmtTime(a.start)} with ${st.name}, and I've texted you the updated details.`,
        ANYTHING_ELSE);
    }
    const a = store.createAppointment({
      customerName: b.name, phone: b.phone, serviceId: svc.id, stylistId: slot.stylistId,
      date: slot.date, start: slot.start, source: BY, callId: s.id,
    }, now);
    s.knownName = b.name;
    s.givenPhone = s.givenPhone || store.normPhone(b.phone);
    sms.sendAppointment('booked', a);
    addAction(s, 'booked', `Booked ${a.customerName}: ${svc.name} with ${st.name}, ${shortWhen(a)}`, { appointmentId: a.id });
    const where = b.phone === s.phone ? 'the number you provided' : 'that number';
    return ask(s, 'idle',
      `You're booked for ${withArticle(svc)} ${onDay(a.date, now)} at ${D.fmtTime(a.start)} with ${st.name}. I'll text the confirmation to ${where}, ending in ${last4(b.phone)}.`,
      ANYTHING_ELSE);
  } catch (e) {
    if (e.code === 'SLOT_TAKEN') {
      b.slot = null;
      b.offers = null;
      return offerTimes(s, ctx, "I'm sorry, that time was just taken by another booking.");
    }
    if (e.code === 'CALENDAR_DOWN') {
      const request = describeRequest(b, now);
      createFollowup(s, {
        type: 'booking_callback',
        title: b.rescheduleId ? 'Reschedule request (calendar offline)' : 'Booking request (calendar offline)',
        callerName: b.name,
        phone: b.phone,
        summary: `Wants ${request}. The booking system was unavailable, so nothing was saved. Call back to confirm.`,
        details: { request },
      });
      return ask(s, 'idle',
        `I'm sorry, our booking system isn't responding right now, so I wasn't able to save that appointment. I've sent your request for ${request} to the salon team, and they'll call you back at the number ending in ${last4(b.phone)} to confirm.`,
        ANYTHING_ELSE);
    }
    throw e;
  }
}

function calendarDown(s, ctx, lead) {
  const b = s.data.book;
  const request = describeRequest(b, ctx.now);
  return startForm(s, ctx, {
    type: 'booking_callback',
    title: 'Booking request (calendar offline)',
    intro: join(lead, `I'm sorry, I can't reach our booking calendar right now, so I can't confirm a time. I'll take your details and the team will call you back to book ${request}.`),
    fields: ['name', 'phone'],
    done: (v) => {
      createFollowup(s, {
        type: 'booking_callback', title: 'Booking request (calendar offline)', callerName: v.name, phone: v.phone,
        summary: `Wants ${request}. The booking calendar was unavailable during the call. Call back to book.`, details: { request },
      });
      return ask(s, 'idle', `Thank you, ${firstName(v.name)}. The team will call you back at the number ending in ${last4(v.phone)} to book your appointment.`, ANYTHING_ELSE);
    },
  });
}

function noAvailability(s, ctx, lead) {
  const b = s.data.book;
  const request = describeRequest(b, ctx.now);
  return startForm(s, ctx, {
    type: 'booking_callback',
    title: 'No availability found',
    intro: join(lead, "I'm sorry, I couldn't find an opening in the next few weeks. I'll pass your request to the team so they can try to fit you in."),
    fields: ['name', 'phone'],
    done: (v) => {
      createFollowup(s, {
        type: 'booking_callback', title: 'No availability found', callerName: v.name, phone: v.phone,
        summary: `Wants ${request}, but no openings were found in the next 3 weeks. Call back to fit them in.`, details: { request },
      });
      return ask(s, 'idle', `Thank you, ${firstName(v.name)}. Someone will call you back at the number ending in ${last4(v.phone)}.`, ANYTHING_ELSE);
    },
  });
}

// ---------- reschedule & cancel ----------
function startManage(s, ctx, action) {
  const verb = action === 'cancel' ? 'cancel' : 'reschedule';
  if (!store.settings().calendarOnline) {
    return startForm(s, ctx, {
      type: 'manage_callback',
      title: `${action === 'cancel' ? 'Cancellation' : 'Reschedule'} request (calendar offline)`,
      intro: `I'm sorry, I can't reach our booking calendar right now, so I can't ${verb} it myself. I'll pass your request to the team.`,
      fields: ['name', 'details', 'phone'],
      asks: { details: `Which appointment would you like to ${verb}, and ${action === 'cancel' ? 'is there anything we should know' : 'what day or time would you prefer'}?` },
      done: (v) => {
        createFollowup(s, {
          type: 'manage_callback', title: `${action === 'cancel' ? 'Cancellation' : 'Reschedule'} request (calendar offline)`,
          callerName: v.name, phone: v.phone, summary: `Wants to ${verb}: "${v.details}". Calendar was unavailable.`, details: { request: v.details },
        });
        return ask(s, 'idle', `Thank you, ${firstName(v.name)}. The team will take care of it and call you back at the number ending in ${last4(v.phone)} to confirm.`, ANYTHING_ELSE);
      },
    });
  }
  s.data = { manage: { action, verb, attempts: 0, firstCtx: ctx } };
  if (s.phone) {
    const appts = store.upcomingByPhone(s.phone, ctx.now);
    if (appts.length) {
      s.data.manage.appts = appts;
      return ask(s, 'manage_name', `I can help you ${verb} your appointment.`, 'To verify, can you tell me the name the appointment is under?');
    }
    return ask(s, 'manage_phone', "I can help with that. I don't see an upcoming appointment under the number you're calling from.", 'What phone number was the appointment booked under?');
  }
  return ask(s, 'manage_phone', 'I can help with that.', 'What phone number was the appointment booked under?');
}

function selectAppt(s, ctx, a, lead = '') {
  const m = s.data.manage;
  m.appt = a;
  const { noticeHours: N, lateChangeFee: fee } = salon.policies;
  const hrs = (D.toDateTime(a.date, a.start) - ctx.now) / 3600000;
  const policy = hrs < N
    ? `Just so you know, we ask for ${N} hours' notice, and since this appointment is less than ${N} hours away, a $${fee} late-change fee may apply.`
    : `Since it's more than ${N} hours away, there's no fee to change it.`;
  const desc = `I see your ${describeAppt(a, ctx.now, { article: false })}.`;
  if (m.action === 'cancel') return ask(s, 'cancel_confirm', join(lead, desc, policy), 'Would you like me to cancel it?');

  s.data.book = {
    serviceId: a.serviceId, stylist: a.stylistId, name: a.customerName, phone: a.phone, rescheduleId: a.id,
    from: { date: a.date, start: a.start, stylistId: a.stylistId }, consultAck: true,
  };
  if (m.firstCtx) absorbBooking(s, m.firstCtx); // "move my appointment to Friday"
  m.firstCtx = null;
  return continueBooking(s, ctx, join(lead, desc, policy));
}

function cannotFind(s, ctx, phone) {
  return startForm(s, ctx, {
    type: 'manage_callback',
    title: 'Could not find appointment',
    intro: "I'm sorry, I still can't find an upcoming appointment under that number. I'll have the team look into it and call you back.",
    fields: ['name', 'details', 'phone'],
    asks: { details: `Which appointment would you like to ${s.data.manage.verb}?` },
    done: (v) => {
      createFollowup(s, {
        type: 'manage_callback', title: 'Could not find appointment', callerName: v.name, phone: v.phone,
        summary: `Wants to ${s.data.manage ? s.data.manage.verb : 'change'} an appointment ("${v.details}"), but none was found under ${nlu.fmtPhone(phone)}.`,
        details: { request: v.details, searchedPhone: phone },
      });
      return ask(s, 'idle', `Thank you, ${firstName(v.name)}. The team will call you back at the number ending in ${last4(v.phone)}.`, ANYTHING_ELSE);
    },
  });
}

// ---------- staff handoff ----------
const HANDOFF = {
  speak_to_staff: {
    title: 'Caller asked to speak with staff',
    intro: 'Of course.',
    detailsAsk: 'What would you like to speak with them about?',
  },
  complaint: {
    title: 'Complaint',
    intro: "I'm really sorry to hear that. I want to make sure the right person helps you.",
    detailsAsk: 'Could you tell me briefly what happened, so I can pass it along?',
  },
  price_exception: {
    title: 'Price exception request',
    intro: 'Price exceptions need approval from our salon team.',
    detailsAsk: 'Which service and price are you asking about?',
  },
  confusion: {
    title: 'Caller needed help the AI could not give',
    intro: "I'm sorry, I'm having trouble understanding.",
    detailsAsk: 'Could you tell me in a few words what you need help with?',
  },
};

function transfer(s, reply, title) {
  addAction(s, 'transferred', `Transferred to staff: ${title}`);
  return { reply, ended: true, transfer: true, transferTo: process.env.SALON_STAFF_PHONE || null };
}

function startHandoff(s, ctx, type) {
  const h = HANDOFF[type];
  if (store.settings().staffAvailable) {
    return transfer(s, `${h.intro} Let me transfer you to a member of our team now. Please hold for a moment.`, h.title);
  }
  const prefill = {};
  if (type !== 'confusion' && ctx.raw.split(/\s+/).length >= 8) prefill.details = ctx.raw;
  return startForm(s, ctx, {
    type,
    title: h.title,
    intro: `${h.intro} Our team is with clients right now, so I'll take a message and have someone call you back.`,
    fields: ['name', 'details', 'phone'],
    asks: { details: h.detailsAsk },
    prefill,
    done: (v) => {
      createFollowup(s, {
        type, title: h.title, callerName: v.name, phone: v.phone,
        summary: `${h.title}. Caller said: "${v.details}"`, details: { request: v.details },
      });
      return ask(s, 'idle',
        `Thank you, ${firstName(v.name)}. I've passed your message to the team with a summary, and someone will call you back at the number ending in ${last4(v.phone)} as soon as they're free.`,
        ANYTHING_ELSE);
    },
  });
}

// ---------- group & bridal bookings ----------
function startGroup(s, ctx) {
  const bridal = /\b(bridal|bride|wedding|bridesmaid)/.test(ctx.t);
  const kind = bridal ? 'bridal party' : 'group';
  const title = bridal ? 'Bridal party booking' : 'Group booking';
  const prefill = {};
  const d = nlu.parseDate(ctx.t, ctx.now);
  if (d) prefill.eventDate = D.fmtDate(d);
  const c = nlu.parseCount(ctx.n);
  if (c) prefill.groupSize = c;
  const svcs = nlu.parseServices(ctx.t).filter((x) => x !== 'consultation');
  if (svcs.length) prefill.groupServices = list(svcs.map((id) => salon.spokenName(salon.service(id))));

  return startForm(s, ctx, {
    type: 'group_booking',
    title,
    intro: `I'd be happy to help with your ${kind}. I'll take a few details and pass them to our team so they can plan the appointments with you.`,
    fields: ['eventDate', 'groupSize', 'groupServices', 'name', 'phone'],
    prefill,
    done: (v) => {
      const summary = `${title}: ${v.groupSize} people on ${v.eventDate}. Services: ${v.groupServices}.`;
      createFollowup(s, {
        type: 'group_booking', title, callerName: v.name, phone: v.phone, summary,
        details: { eventDate: v.eventDate, groupSize: v.groupSize, services: v.groupServices },
      });
      if (store.settings().staffAvailable) {
        return transfer(s, `Thank you, ${firstName(v.name)}. A team member is free right now, so I'll transfer you and pass along these details. Please hold.`, title);
      }
      return ask(s, 'idle',
        `Thank you, ${firstName(v.name)}. I've sent the details to our team: ${v.groupSize} people on ${v.eventDate} for ${v.groupServices}. Someone will call you back at the number ending in ${last4(v.phone)} within one business day to plan the appointments.`,
        ANYTHING_ELSE);
    },
  });
}

function createFollowup(s, data) {
  const f = store.createFollowup({ ...data, callId: s.id });
  if (data.callerName) s.knownName = s.knownName || data.callerName;
  if (data.phone) s.givenPhone = s.givenPhone || store.normPhone(data.phone);
  addAction(s, 'followup', `Passed to the team: ${data.summary || data.title}`, { followupId: f.id });
  return f;
}

// ---------- generic "collect a few details" form ----------
const FIELDS = {
  name: { ask: 'Can I get your first and last name?', parse: (s, c) => nlu.parseName(c.raw, { loose: true }) },
  details: { ask: 'What is it regarding?', parse: (s, c) => (c.raw.length >= 2 ? c.raw : null) },
  eventDate: {
    ask: "What's the date of the event?",
    parse: (s, c) => {
      const d = nlu.parseDate(c.t, c.now);
      if (d) return D.fmtDate(d);
      return /\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|week|month/.test(c.t) ? c.raw : null;
    },
  },
  groupSize: { ask: 'How many people will need appointments?', parse: (s, c) => nlu.parseCount(c.n, { answering: true }) },
  groupServices: {
    ask: 'Which services does the group need? For example updos, blowouts, or haircuts.',
    // Keep the caller's own words ("updos and blowouts, plus a trim for mom").
    parse: (s, c) => (c.raw.length >= 3 ? c.raw.replace(/[.!?]+$/, '') : null),
  },
};

function startForm(s, ctx, cfg) {
  s.data = { form: { ...cfg, values: { ...(cfg.prefill || {}) }, phoneMode: null, current: null } };
  if (s.knownName && cfg.fields.includes('name') && !s.data.form.values.name) s.data.form.values.name = s.knownName;
  return formNext(s, ctx, cfg.intro);
}

function formNext(s, ctx, lead = '') {
  const f = s.data.form;
  for (const key of f.fields) {
    if (f.values[key] != null) continue;
    f.current = key;
    if (key === 'phone') {
      if (s.phone && f.phoneMode !== 'ask') {
        f.phoneMode = 'confirm';
        return ask(s, 'form', lead, `Is the number ending in ${last4(s.phone)} the best number to reach you?`);
      }
      f.phoneMode = 'ask';
      return ask(s, 'form', lead, "What's the best phone number to reach you?");
    }
    return ask(s, 'form', lead, (f.asks && f.asks[key]) || FIELDS[key].ask);
  }
  return f.done(f.values);
}

// ---------- step handlers (return null when the reply didn't fit) ----------
const HANDLERS = {
  idle: (s, ctx) => topLevel(s, ctx),

  offer: (s, ctx) => {
    const o = s.data.offer;
    if (nlu.isYes(ctx.t)) return o.yes(ctx);
    if (nlu.isNo(ctx.t)) return ask(s, 'idle', 'No problem.', ANYTHING_ELSE);
    if (o.yesIfDetails && (nlu.parseDate(ctx.t, ctx.now) || nlu.parseTimePref(ctx.n) || ctx.I.book)) return o.yes(ctx);
    return null;
  },

  price_service: (s, ctx) => {
    const id = nlu.parseService(ctx.t);
    return id ? priceAnswer(s, id) : null;
  },

  book_service: (s, ctx) => {
    if (!nlu.parseService(ctx.t)) return null;
    absorbBooking(s, ctx);
    return continueBooking(s, ctx);
  },

  book_consult: (s, ctx) => {
    const b = s.data.book;
    if (/\b(before|existing|returning|had it|had one|have had|regular|been here|already|done it|done that)\b/.test(ctx.t)) {
      b.consultAck = true;
      return continueBooking(s, ctx, 'Perfect.');
    }
    if (nlu.isYes(ctx.t)) {
      b.serviceId = 'consultation';
      b.consultAck = true;
      absorbBooking(s, ctx);
      b.serviceId = 'consultation';
      return continueBooking(s, ctx, 'Great.');
    }
    if (nlu.isNo(ctx.t)) return ask(s, 'idle', 'No problem. I can book the consultation anytime you like.', ANYTHING_ELSE);
    return null;
  },

  book_date: (s, ctx) => {
    const changed = absorbBooking(s, ctx);
    if (!changed) return null;
    return continueBooking(s, ctx);
  },

  book_stylist: (s, ctx) => {
    const b = s.data.book;
    const st = nlu.parseStylist(ctx.t, { answeringPreference: true });
    const changed = absorbBooking(s, ctx);
    if (st) {
      b.stylist = st;
      b.slot = null;
    }
    return st || changed ? continueBooking(s, ctx) : null;
  },

  book_pick: (s, ctx) => {
    const b = s.data.book;
    let pick = nlu.pickOffer(ctx.t, ctx.n, b.offers, ctx.now);
    if (pick < 0 && b.offers.length === 1 && nlu.isYes(ctx.t)) pick = 0;
    if (pick >= 0) {
      b.slot = b.offers[pick];
      return continueBooking(s, ctx);
    }
    if (nlu.wantsLater(ctx.t)) {
      b.after = Math.max(...b.offers.map((o) => o.start)) + 30;
      b.before = null;
      b.at = null;
      b.timeLabel = `after ${D.fmtHour(b.after)}`;
      b.date = b.offers[0].date;
      return offerTimes(s, ctx);
    }
    if (nlu.wantsEarlier(ctx.t)) {
      b.before = Math.min(...b.offers.map((o) => o.start));
      b.after = null;
      b.at = null;
      b.timeLabel = `before ${D.fmtHour(b.before)}`;
      b.date = b.offers[0].date;
      return offerTimes(s, ctx);
    }
    if (absorbBooking(s, ctx)) return continueBooking(s, ctx);
    if (nlu.isNo(ctx.t)) return ask(s, 'book_date', 'No problem.', 'What other day or time would work for you?');
    return null;
  },

  book_name: (s, ctx) => {
    const name = nlu.parseName(ctx.raw, { loose: true });
    if (!name) return null;
    s.data.book.name = name;
    return continueBooking(s, ctx, `Thanks, ${firstName(name)}.`);
  },

  book_phone: (s, ctx) => {
    const p = nlu.parsePhone(ctx.n);
    if (!p) return null;
    s.data.book.phone = p;
    return continueBooking(s, ctx);
  },

  book_confirm: (s, ctx) => {
    if (absorbBooking(s, ctx)) return continueBooking(s, ctx, 'Sure.');
    if (nlu.isYes(ctx.t)) return commitBooking(s, ctx);
    if (nlu.isNo(ctx.t)) return ask(s, 'book_change', 'No problem.', 'What would you like to change: the day, the time, or the stylist?');
    return null;
  },

  book_change: (s, ctx) => {
    const b = s.data.book;
    if (absorbBooking(s, ctx)) return continueBooking(s, ctx);
    if (/\b(nothing|never ?mind|don'?t book|forget it|leave it)\b/.test(ctx.t)) return ask(s, 'idle', "Okay, I won't book it.", ANYTHING_ELSE);
    if (/\b(day|date)\b/.test(ctx.t)) {
      b.date = null;
      b.slot = null;
      return continueBooking(s, ctx);
    }
    if (/\btime\b/.test(ctx.t)) {
      b.slot = null;
      return ask(s, 'book_date', '', 'What time would work better?');
    }
    if (/\b(stylist|person|hairdresser)\b/.test(ctx.t)) {
      b.stylist = null;
      b.slot = null;
      return continueBooking(s, ctx);
    }
    return null;
  },

  manage_phone: (s, ctx) => {
    const p = nlu.parsePhone(ctx.n);
    if (!p) return null;
    const m = s.data.manage;
    const appts = store.upcomingByPhone(p, ctx.now);
    if (!appts.length) {
      m.attempts += 1;
      if (m.attempts >= 2) return cannotFind(s, ctx, p);
      return ask(s, 'manage_phone', `I don't see an upcoming appointment under ${nlu.fmtPhone(p)}.`, 'Could you double-check the number for me?');
    }
    m.appts = appts;
    m.attempts = 0;
    return ask(s, 'manage_name', 'Thanks.', 'To verify, can you tell me the name the appointment is under?');
  },

  manage_name: (s, ctx) => {
    const name = nlu.parseName(ctx.raw, { loose: true });
    if (!name) return null;
    const m = s.data.manage;
    const matched = m.appts.filter((a) => nlu.nameMatches(name, a.customerName));
    if (!matched.length) {
      m.attempts += 1;
      if (m.attempts >= 2) {
        return startForm(s, ctx, {
          type: 'verification_failed',
          title: 'Could not verify caller',
          intro: "I'm sorry, I can't verify the booking with that name, so I can't change it over the phone. I'll ask the team to call you back.",
          fields: ['phone'],
          prefill: { name },
          done: (v) => {
            createFollowup(s, {
              type: 'verification_failed', title: 'Could not verify caller', callerName: name, phone: v.phone,
              summary: `Caller gave the name "${name}" when trying to ${m.verb} an appointment, but it did not match the booking. Please verify and help them.`,
            });
            return ask(s, 'idle', `Thank you. The team will call you back at the number ending in ${last4(v.phone)}.`, ANYTHING_ELSE);
          },
        });
      }
      return ask(s, 'manage_name', "I'm sorry, that name doesn't match the booking.", 'Could you give me the full name the appointment was booked under?');
    }
    m.appts = matched;
    s.knownName = matched[0].customerName;
    const thanks = `Thanks, ${firstName(matched[0].customerName)}.`;
    if (matched.length > 1) {
      const items = matched.slice(0, 3).map((a) => describeAppt(a, ctx.now));
      return ask(s, 'manage_choose', `${thanks} I see ${matched.length} upcoming appointments: ${list(items)}.`, `Which one would you like to ${m.verb}?`);
    }
    return selectAppt(s, ctx, matched[0], thanks);
  },

  manage_choose: (s, ctx) => {
    const ms = s.data.manage.appts;
    const svc = nlu.parseService(ctx.t);
    const d = nlu.parseDate(ctx.t, ctx.now);
    const names = nlu.stylistsMentioned(ctx.t);
    const times = nlu.extractTimes(ctx.n);
    if (svc || d || names.length || times.length) {
      const hit = ms.find((a) => (!svc || a.serviceId === svc) && (!d || a.date === d) &&
        (!names.length || names.includes(a.stylistId)) && (!times.length || times.includes(a.start)));
      if (hit) return selectAppt(s, ctx, hit);
    }
    if (/\b(first|earlier|next|sooner|1st)\b/.test(ctx.t)) return selectAppt(s, ctx, ms[0]);
    if (/\b(second|later|last|2nd)\b/.test(ctx.t)) return selectAppt(s, ctx, ms[Math.min(1, ms.length - 1)]);
    return null;
  },

  cancel_confirm: (s, ctx) => {
    const m = s.data.manage;
    if (nlu.isYes(ctx.t)) {
      let a;
      try {
        a = store.cancelAppointment(m.appt.id, BY, ctx.now);
      } catch (e) {
        if (e.code !== 'CALENDAR_DOWN') throw e;
        createFollowup(s, {
          type: 'manage_callback', title: 'Cancellation request (calendar offline)', callerName: m.appt.customerName, phone: m.appt.phone,
          summary: `Wants to cancel ${describeAppt(m.appt, ctx.now)}. The booking system was unavailable, so it is NOT cancelled yet.`,
        });
        return ask(s, 'idle', "I'm sorry, our booking system isn't responding, so I couldn't cancel it. I've sent your cancellation request to the team, and they'll confirm with you.", ANYTHING_ELSE);
      }
      sms.sendAppointment('cancelled', a);
      const svc = salon.service(a.serviceId);
      addAction(s, 'cancelled', `Cancelled ${a.customerName}'s ${svc.name} (${shortWhen(a)})`, { appointmentId: a.id });
      const preset = { serviceId: a.serviceId, name: a.customerName, phone: a.phone, consultAck: true };
      const reply = ask(s, 'offer', `Your ${salon.spokenName(svc)} ${onDay(a.date, ctx.now)} is cancelled, and I've texted you a confirmation.`, 'Would you like to book a new time instead?');
      s.data = { offer: { yes: (c) => startBooking(s, c, preset), yesIfDetails: true } };
      return reply;
    }
    if (nlu.isNo(ctx.t)) return ask(s, 'idle', "Okay, I'll keep your appointment as it is.", ANYTHING_ELSE);
    return null;
  },

  form: (s, ctx) => {
    const f = s.data.form;
    const key = f.current;
    if (key === 'phone') {
      const p = nlu.parsePhone(ctx.n);
      if (p) {
        f.values.phone = p;
        return formNext(s, ctx);
      }
      if (f.phoneMode === 'confirm') {
        if (nlu.isYes(ctx.t)) {
          f.values.phone = s.phone;
          return formNext(s, ctx);
        }
        if (nlu.isNo(ctx.t)) {
          f.phoneMode = 'ask';
          return formNext(s, ctx);
        }
      }
      return null;
    }
    const v = FIELDS[key].parse(s, ctx);
    if (v == null || v === '') return null;
    f.values[key] = v;
    if (key === 'name') s.knownName = s.knownName || v;
    return formNext(s, ctx, key === 'name' ? `Thanks, ${firstName(v)}.` : '');
  },
};

module.exports = { startCall, handleTurn, endCall, greetingMode, sessions };
