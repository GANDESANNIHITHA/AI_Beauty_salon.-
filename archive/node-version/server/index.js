// Web server: the salon's customer website (/public), the public API it uses
// (services, availability, online booking, AI chat, contact form), the owner's
// login and the login-protected owner dashboard API. Twilio webhooks live under /twilio.

const path = require('path');
const express = require('express');
const store = require('./store');
const salon = require('./salon');
const sch = require('./scheduler');
const D = require('./dates');
const receptionist = require('./receptionist');
const sms = require('./sms');
const auth = require('./auth');

const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.urlencoded({ extended: false }));

// Owner pages need a login; everything else in /public is the customer website.
app.get(['/dashboard.html', '/demo.html'], auth.ownerPage);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/twilio', require('./twilio'));

const localDay = (iso) => D.ymd(new Date(iso));
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

function enrich(a) {
  const svc = salon.service(a.serviceId);
  const st = salon.stylist(a.stylistId);
  return {
    ...a,
    serviceName: svc ? svc.name : a.serviceId,
    stylistName: st ? st.name : a.stylistId,
    price: svc ? svc.price : null,
    timeText: D.fmtTime(a.start),
    endText: D.fmtTime(a.start + a.duration),
    dateText: D.fmtDate(a.date),
  };
}

const ERRORS = {
  CALENDAR_DOWN: [503, 'Our booking calendar is unavailable right now. Please call the salon or try again shortly.'],
  SLOT_TAKEN: [409, 'Sorry, that time was just taken. Please pick another time.'],
  NOT_FOUND: [404, 'That appointment was not found or is no longer booked.'],
  BAD_SERVICE: [400, 'Please choose a service.'],
};
function sendError(res, e) {
  const [status, message] = ERRORS[e.code] || [500, 'Something went wrong. Please try again.'];
  if (status === 500) console.error(e);
  res.status(status).json({ error: message, code: e.code || 'ERROR' });
}

// ====================== public: customer website ======================

app.get('/api/salon', (req, res) => {
  res.json({
    name: salon.name,
    phone: salon.phone,
    address: salon.address,
    landmark: salon.landmark,
    parking: salon.parking,
    hoursText: sch.weeklyHoursText(),
    hours: [1, 2, 3, 4, 5, 6, 0].map((d) => {
      const h = salon.hours[d];
      return { day: D.WEEKDAYS[d], open: h ? D.fmtHour(D.hhmmToMin(h.open)) : null, close: h ? D.fmtHour(D.hhmmToMin(h.close)) : null };
    }),
    openNow: sch.isOpenNow(new Date()),
    policies: salon.policies,
    services: salon.services.map((s) => ({ ...s, priceText: salon.priceText(s) })),
    stylists: salon.stylists.map(({ id, name, title, color, days, services }) => ({ id, name, title, color, days, services })),
  });
});

// Open times for one service on one day (optionally with one stylist).
app.get('/api/availability', (req, res) => {
  const { serviceId, date } = req.query;
  const stylistId = req.query.stylistId || null;
  const svc = salon.service(serviceId);
  if (!svc) return res.status(400).json({ error: 'Please choose a service.' });
  if (!isYmd(date)) return res.status(400).json({ error: 'Please choose a date.' });
  if (stylistId && !salon.stylist(stylistId)) return res.status(400).json({ error: 'Unknown stylist.' });
  const now = new Date();
  const db = store.raw();
  const toSlot = (s) => ({ ...s, stylistName: salon.stylist(s.stylistId).name, timeText: D.fmtTime(s.start) });
  // excludeId lets the owner move an appointment into time that overlaps its current slot.
  const excludeId = typeof req.query.excludeId === 'string' ? req.query.excludeId : undefined;
  const slots = sch.findSlots(db.appointments, { serviceId: svc.id, date, stylistId, excludeId }, now).map(toSlot);
  let next = null;
  if (!slots.length) {
    const n = sch.nextAvailable(db.appointments, { serviceId: svc.id, date, stylistId }, now, 21);
    if (n) next = { date: n.date, dateText: D.fmtDate(n.date) };
  }
  res.json({
    date,
    dateText: D.fmtDate(date),
    closed: !sch.hoursFor(date),
    calendarOnline: store.settings().calendarOnline,
    consultationRequired: !!svc.consultationRequired,
    slots,
    next,
  });
});

// Online booking from the website.
app.post('/api/bookings', (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 100);
  const phone = store.normPhone(b.phone);
  const start = Number(b.start);
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.' });
  if (!phone || phone.length < 10) return res.status(400).json({ error: 'Please enter a mobile number so we can text your confirmation.' });
  if (!salon.service(b.serviceId) || !salon.stylist(b.stylistId) || !isYmd(b.date) || !Number.isInteger(start)) {
    return res.status(400).json({ error: 'Please choose a service, a date and a time.' });
  }
  try {
    const appt = store.createAppointment({
      customerName: name, phone, serviceId: b.serviceId, stylistId: b.stylistId, date: b.date, start,
      source: 'website', notes: clean(b.notes, 500),
    });
    const text = sms.sendAppointment('booked', appt);
    res.json({ ok: true, appointment: enrich(appt), smsStatus: text ? text.status : null });
  } catch (e) {
    sendError(res, e);
  }
});

// AI receptionist: the website chat (channel "chat") and the owner's test-call page.
app.post('/api/calls', (req, res) => {
  const channel = req.body.channel === 'chat' ? 'chat' : 'web';
  res.json(receptionist.startCall({ callerPhone: req.body.callerPhone, channel }));
});

app.post('/api/calls/:id/message', (req, res) => {
  const text = typeof req.body.text === 'string' ? req.body.text : '';
  res.json(receptionist.handleTurn(req.params.id, text));
});

app.post('/api/calls/:id/end', (req, res) => {
  receptionist.endCall(req.params.id);
  res.json({ ok: true });
});

// Contact form: saved and added to the owner's follow-ups.
app.post('/api/contact', (req, res) => {
  const msg = {
    name: clean(req.body.name, 100),
    email: clean(req.body.email, 120),
    phone: clean(req.body.phone, 40),
    topic: clean(req.body.topic, 60) || 'General question',
    message: clean(req.body.message, 2000),
  };
  if (!msg.name || !/^\S+@\S+\.\S+$/.test(msg.email) || !msg.message) {
    return res.status(400).json({ error: 'Please enter your name, a valid email address and a message.' });
  }
  store.addLead(msg);
  store.createFollowup({
    type: 'website_message',
    title: `${msg.topic} (website)`,
    summary: msg.message,
    callerName: msg.name,
    phone: msg.phone,
    details: { email: msg.email },
  });
  res.json({ ok: true });
});

// ====================== owner login ======================

app.post('/api/auth/login', auth.login);
app.post('/api/auth/logout', auth.logout);
app.get('/api/auth/status', auth.status);

// ====================== owner dashboard (login required) ======================

const owner = express.Router();
owner.use(auth.requireOwner);

function callDuration(c) {
  if (!c.endedAt) return null;
  return Math.max(0, Math.round((new Date(c.endedAt) - new Date(c.startedAt)) / 1000));
}

// Everyone who booked, called or wrote in, grouped by phone number.
function buildCustomers(db, today) {
  const map = new Map();
  const get = (phone, name) => {
    const key = String(phone).slice(-10);
    if (!map.has(key)) {
      map.set(key, {
        phone: key, name: null, appointments: 0, visits: 0, upcoming: 0, cancelled: 0, spend: 0,
        lastVisit: null, nextVisit: null, firstSeen: null, calls: 0, lastCall: null, openFollowups: 0,
        services: {}, stylists: {}, sources: {},
      });
    }
    const c = map.get(key);
    if (name && !c.name) c.name = name;
    return c;
  };
  const seen = (c, iso) => { if (iso && (!c.firstSeen || iso < c.firstSeen)) c.firstSeen = iso; };

  const appts = [...db.appointments].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const a of appts) {
    if (!a.phone) continue;
    const c = get(a.phone, a.customerName);
    c.appointments++;
    c.sources[a.source] = (c.sources[a.source] || 0) + 1;
    seen(c, a.createdAt);
    if (a.status === 'cancelled') { c.cancelled++; continue; }
    const svc = salon.service(a.serviceId);
    if (a.date < today) {
      c.visits++;
      c.spend += svc && svc.price.from ? svc.price.from : 0;
      if (!c.lastVisit || a.date > c.lastVisit) c.lastVisit = a.date;
      c.services[a.serviceId] = (c.services[a.serviceId] || 0) + 1;
      c.stylists[a.stylistId] = (c.stylists[a.stylistId] || 0) + 1;
    } else {
      c.upcoming++;
      const when = `${a.date} ${String(a.start).padStart(4, '0')}`;
      if (!c.nextVisit || when < c.nextVisit.key) c.nextVisit = { key: when, id: a.id, date: a.date, timeText: D.fmtTime(a.start), serviceName: svc ? svc.name : a.serviceId };
    }
  }
  for (const call of db.calls) {
    if (!call.callerPhone) continue;
    const c = get(call.callerPhone, call.callerName);
    c.calls++;
    seen(c, call.startedAt);
    if (!c.lastCall || call.startedAt > c.lastCall) c.lastCall = call.startedAt;
  }
  for (const f of db.followups) {
    if (!f.phone) continue;
    const c = get(f.phone, f.callerName);
    seen(c, f.createdAt);
    if (f.status === 'open') c.openFollowups++;
  }
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return [...map.values()].map((c) => {
    const svc = salon.service(top(c.services));
    const st = salon.stylist(top(c.stylists));
    return {
      ...c,
      name: c.name || 'Unknown caller',
      favoriteService: svc ? svc.name : null,
      favoriteStylist: st ? st.name : null,
      nextVisit: c.nextVisit ? { ...c.nextVisit, key: undefined } : null,
      services: undefined,
      stylists: undefined,
    };
  }).sort((a, b) => (b.lastCall || b.lastVisit || '').localeCompare(a.lastCall || a.lastVisit || ''));
}

owner.get('/dashboard', (req, res) => {
  const now = new Date();
  const today = D.ymd(now);
  const date = isYmd(req.query.date) ? req.query.date : today;
  const db = store.raw();
  const callsToday = db.calls.filter((c) => localDay(c.startedAt) === today);
  const aiBooked = db.appointments.filter((a) => a.source === 'ai-receptionist');
  const changesToday = db.appointments.filter((a) =>
    a.history.some((h) => h.by === 'ai-receptionist' && (h.action === 'rescheduled' || h.action === 'cancelled') && localDay(h.at) === today)
  );
  const upcomingToday = db.appointments.filter((a) => a.date === today && a.status === 'booked');

  res.json({
    now: now.toISOString(),
    today,
    date,
    dateText: D.fmtDate(date),
    hours: sch.hoursFor(date),
    salon: {
      name: salon.name,
      address: salon.address,
      services: salon.services.map((s) => ({ id: s.id, name: s.name, duration: s.duration, price: s.price })),
      stylists: salon.stylists.map(({ id, name, title, color, days, services }) => ({ id, name, title, color, days, services })),
    },
    settings: store.settings(),
    activeGreeting: receptionist.greetingMode(now),
    smsProvider: sms.twilioReady() ? 'twilio' : 'simulated',
    stats: {
      callsToday: callsToday.length,
      bookedToday: aiBooked.filter((a) => localDay(a.createdAt) === today).length,
      changedToday: changesToday.length,
      followupsOpen: db.followups.filter((f) => f.status === 'open').length,
      transfersToday: callsToday.filter((c) => c.status === 'transferred').length,
      appointmentsToday: upcomingToday.length,
      callsTotal: db.calls.length,
      bookedTotal: aiBooked.length,
    },
    dayStylists: salon.stylists
      .filter((st) => st.days.includes(D.dow(date)))
      .map(({ id, name, title, color }) => ({ id, name, title, color })),
    appointments: db.appointments.map(enrich),
    calls: [...db.calls].reverse().map((c) => ({ ...c, duration: callDuration(c) })),
    followups: [...db.followups].sort((a, b) => (a.status === b.status ? b.createdAt.localeCompare(a.createdAt) : a.status === 'open' ? -1 : 1)),
    customers: buildCustomers(db, today),
    sms: [...db.sms].reverse().slice(0, 60),
  });
});

owner.post('/appointments', (req, res) => {
  const b = req.body || {};
  const name = clean(b.customerName, 100);
  const start = Number(b.start);
  if (name.length < 2) return res.status(400).json({ error: "Please enter the customer's name." });
  if (!salon.service(b.serviceId) || !salon.stylist(b.stylistId) || !isYmd(b.date) || !Number.isInteger(start)) {
    return res.status(400).json({ error: 'Please choose a service, stylist, date and time.' });
  }
  try {
    const appt = store.createAppointment({
      customerName: name, phone: b.phone, serviceId: b.serviceId, stylistId: b.stylistId, date: b.date, start,
      source: 'staff', notes: clean(b.notes, 500),
    });
    if (b.notify && appt.phone) sms.sendAppointment('booked', appt);
    res.json(enrich(appt));
  } catch (e) {
    sendError(res, e);
  }
});

owner.patch('/appointments/:id', (req, res) => {
  const b = req.body || {};
  const start = Number(b.start);
  if (!salon.stylist(b.stylistId) || !isYmd(b.date) || !Number.isInteger(start)) {
    return res.status(400).json({ error: 'Please choose a stylist, date and time.' });
  }
  try {
    const appt = store.rescheduleAppointment(req.params.id, { date: b.date, start, stylistId: b.stylistId }, 'owner');
    if (b.notify && appt.phone) sms.sendAppointment('rescheduled', appt);
    res.json(enrich(appt));
  } catch (e) {
    sendError(res, e);
  }
});

owner.post('/appointments/:id/cancel', (req, res) => {
  try {
    const appt = store.cancelAppointment(req.params.id, 'owner');
    if (req.body && req.body.notify && appt.phone) sms.sendAppointment('cancelled', appt);
    res.json(enrich(appt));
  } catch (e) {
    sendError(res, e);
  }
});

owner.patch('/settings', (req, res) => {
  const patch = {};
  if (['auto', 'busy', 'after_hours'].includes(req.body.greetingMode)) patch.greetingMode = req.body.greetingMode;
  if (typeof req.body.staffAvailable === 'boolean') patch.staffAvailable = req.body.staffAvailable;
  if (typeof req.body.calendarOnline === 'boolean') patch.calendarOnline = req.body.calendarOnline;
  res.json(store.updateSettings(patch));
});

owner.patch('/followups/:id', (req, res) => {
  const f = store.updateFollowup(req.params.id, { status: req.body.status });
  if (!f) return res.status(404).json({ error: 'Not found' });
  res.json(f);
});

// Texts sent to one number (the test-call page shows them on the caller's phone).
owner.get('/sms', (req, res) => {
  const p = store.normPhone(req.query.phone);
  if (!p) return res.json([]);
  res.json(store.raw().sms.filter((m) => m.to && m.to.slice(-10) === p.slice(-10)));
});

owner.post('/reset', (req, res) => {
  receptionist.sessions.clear();
  store.reset();
  res.json({ ok: true });
});

// Live updates (Server-Sent Events).
owner.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const send = (evt) => {
    const data = evt.type.startsWith('appointment') ? enrich(evt.data) : evt.data;
    res.write(`data: ${JSON.stringify({ ...evt, data })}\n\n`);
  };
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  store.events.on('change', send);
  req.on('close', () => {
    clearInterval(ping);
    store.events.off('change', send);
  });
});

app.use('/api/owner', owner);

const PORT = Number(process.env.PORT) || 8080;
app.listen(PORT, () => {
  console.log(`\n  ${salon.name} website running at http://localhost:${PORT}`);
  console.log(`  Book online:      http://localhost:${PORT}/book.html`);
  console.log(`  AI chat:          http://localhost:${PORT}/chat.html`);
  console.log(`  Owner login:      http://localhost:${PORT}/login.html`);
  if (auth.usingDefault) console.log('  Owner password:   using the demo login from .env.example (set OWNER_PASSWORD in .env)');
  console.log(`  Text messages:    ${sms.twilioReady() ? 'sent with Twilio' : 'simulated (add Twilio keys to .env to send real texts)'}\n`);
});
