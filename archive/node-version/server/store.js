// Small JSON-file database for the demo: appointments (the salon calendar),
// calls, follow-ups, text messages, settings and website leads.
// Every change is saved to data/db.json and broadcast to open dashboards.

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const scheduler = require('./scheduler');
const salon = require('./salon');
const D = require('./dates');
const { buildSeed, buildHistory } = require('./seed');

const DB_VERSION = 4; // bump to rebuild old demo databases with the new sample history

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const events = new EventEmitter();
events.setMaxListeners(100);

const DEFAULT_SETTINGS = {
  greetingMode: 'auto', // auto | busy | after_hours
  staffAvailable: false, // can the AI transfer callers to a person right now?
  calendarOnline: true, // simulate the booking system being unreachable
};

let db = null;

function fresh(now = new Date()) {
  const past = buildHistory(now);
  return {
    version: DB_VERSION,
    appointments: [...buildSeed(now), ...past.appointments],
    calls: past.calls,
    followups: past.followups,
    sms: past.sms,
    leads: [],
    settings: { ...DEFAULT_SETTINGS },
    counters: { A: 1000, C: 1000, F: 1000, S: 1000, L: 1000 },
  };
}

function load() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (db.version !== DB_VERSION) throw new Error('old demo data');
    db.settings = { ...DEFAULT_SETTINGS, ...db.settings };
  } catch {
    db = fresh();
    save();
  }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function nextId(prefix) {
  db.counters[prefix] = (db.counters[prefix] || 1000) + 1;
  return `${prefix}${db.counters[prefix]}`;
}

function emit(type, data) {
  events.emit('change', { type, data, at: new Date().toISOString() });
}

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function normPhone(p) {
  if (!p) return null;
  let d = String(p).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length >= 7 ? d : null;
}

// ---------- settings ----------
function settings() {
  return db.settings;
}
function updateSettings(patch) {
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in patch) db.settings[k] = patch[k];
  save();
  emit('settings', db.settings);
  return db.settings;
}

// ---------- appointments ----------
function appointments() {
  return db.appointments;
}
function getAppointment(id) {
  return db.appointments.find((a) => a.id === id) || null;
}

function createAppointment(input, now = new Date()) {
  if (!db.settings.calendarOnline) throw err('CALENDAR_DOWN', 'Booking calendar is unavailable');
  const svc = salon.service(input.serviceId);
  if (!svc) throw err('BAD_SERVICE');
  // Re-check the slot at save time: someone else may have taken it during the call.
  if (!scheduler.isSlotValid(db.appointments, input, now)) throw err('SLOT_TAKEN', 'That time is no longer available');
  const at = now.toISOString();
  const appt = {
    id: nextId('A'),
    customerName: input.customerName,
    phone: normPhone(input.phone),
    serviceId: svc.id,
    stylistId: input.stylistId,
    date: input.date,
    start: input.start,
    duration: svc.duration,
    status: 'booked',
    source: input.source || 'staff',
    callId: input.callId || null,
    notes: input.notes || '',
    createdAt: at,
    updatedAt: at,
    history: [{ at, action: 'booked', by: input.source || 'staff' }],
  };
  db.appointments.push(appt);
  save();
  emit('appointment.created', appt);
  return appt;
}

function rescheduleAppointment(id, { date, start, stylistId }, by, now = new Date()) {
  if (!db.settings.calendarOnline) throw err('CALENDAR_DOWN');
  const appt = getAppointment(id);
  if (!appt || appt.status !== 'booked') throw err('NOT_FOUND');
  const query = { serviceId: appt.serviceId, stylistId, date, start, excludeId: id };
  if (!scheduler.isSlotValid(db.appointments, query, now)) throw err('SLOT_TAKEN');
  const at = now.toISOString();
  const from = { date: appt.date, start: appt.start, stylistId: appt.stylistId };
  Object.assign(appt, { date, start, stylistId, updatedAt: at });
  appt.history.push({ at, action: 'rescheduled', by, from });
  save();
  emit('appointment.rescheduled', appt);
  return appt;
}

function cancelAppointment(id, by, now = new Date()) {
  if (!db.settings.calendarOnline) throw err('CALENDAR_DOWN');
  const appt = getAppointment(id);
  if (!appt || appt.status !== 'booked') throw err('NOT_FOUND');
  const at = now.toISOString();
  appt.status = 'cancelled';
  appt.updatedAt = at;
  appt.history.push({ at, action: 'cancelled', by });
  save();
  emit('appointment.cancelled', appt);
  return appt;
}

function upcomingByPhone(phone, now = new Date()) {
  const p = normPhone(phone);
  if (!p) return [];
  return db.appointments
    .filter((a) => a.status === 'booked' && a.phone && a.phone.slice(-10) === p.slice(-10))
    .filter((a) => D.toDateTime(a.date, a.start) >= now)
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}

function findCustomerByPhone(phone) {
  const p = normPhone(phone);
  if (!p) return null;
  const match = [...db.appointments].reverse().find((a) => a.phone && a.phone.slice(-10) === p.slice(-10));
  return match ? { name: match.customerName, phone: match.phone } : null;
}

// ---------- calls ----------
function createCall({ callerPhone, channel, externalId, greetingMode, callerName }) {
  const call = {
    id: nextId('C'),
    callerPhone: normPhone(callerPhone),
    callerName: callerName || null,
    channel: channel || 'web',
    externalId: externalId || null,
    greetingMode,
    status: 'active',
    outcome: 'in progress',
    summary: '',
    actions: [],
    transcript: [],
    startedAt: new Date().toISOString(),
    endedAt: null,
  };
  db.calls.push(call);
  if (db.calls.length > 500) db.calls.splice(0, db.calls.length - 500);
  save();
  emit('call.started', call);
  return call;
}

function getCall(id) {
  return db.calls.find((c) => c.id === id) || null;
}

function findCallByExternalId(externalId) {
  return db.calls.find((c) => c.externalId === externalId) || null;
}

function addTurn(callId, from, text) {
  const call = getCall(callId);
  if (!call) return;
  call.transcript.push({ from, text, at: new Date().toISOString() });
  save();
  emit('call.updated', { id: call.id });
}

function updateCall(callId, patch) {
  const call = getCall(callId);
  if (!call) return null;
  Object.assign(call, patch);
  save();
  emit('call.updated', { id: call.id });
  return call;
}

// ---------- follow-ups (requests for the salon team) ----------
function createFollowup(input) {
  const f = {
    id: nextId('F'),
    type: input.type,
    title: input.title,
    summary: input.summary,
    callerName: input.callerName || null,
    phone: normPhone(input.phone),
    details: input.details || {},
    callId: input.callId || null,
    status: 'open',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  };
  db.followups.push(f);
  save();
  emit('followup.created', f);
  return f;
}

function updateFollowup(id, patch) {
  const f = db.followups.find((x) => x.id === id);
  if (!f) return null;
  if (patch.status) {
    f.status = patch.status === 'done' ? 'done' : 'open';
    f.resolvedAt = f.status === 'done' ? new Date().toISOString() : null;
  }
  save();
  emit('followup.updated', f);
  return f;
}

// ---------- text messages ----------
function addSms(input) {
  const rec = {
    id: nextId('S'),
    to: normPhone(input.to),
    body: input.body,
    kind: input.kind || 'info',
    status: input.status || 'simulated',
    provider: input.provider || 'simulated',
    appointmentId: input.appointmentId || null,
    error: null,
    createdAt: new Date().toISOString(),
  };
  db.sms.push(rec);
  if (db.sms.length > 500) db.sms.splice(0, db.sms.length - 500);
  save();
  emit('sms.created', rec);
  return rec;
}

function updateSms(id, patch) {
  const rec = db.sms.find((s) => s.id === id);
  if (!rec) return;
  Object.assign(rec, patch);
  save();
  emit('sms.updated', rec);
}

// ---------- website leads ----------
function addLead(input) {
  const lead = { id: nextId('L'), ...input, createdAt: new Date().toISOString() };
  db.leads.push(lead);
  save();
  return lead;
}

function reset() {
  const keepSettings = { ...DEFAULT_SETTINGS };
  db = fresh();
  db.settings = keepSettings;
  save();
  emit('reset', {});
}

function raw() {
  return db;
}

load();

module.exports = {
  events, normPhone, settings, updateSettings,
  appointments, getAppointment, createAppointment, rescheduleAppointment, cancelAppointment,
  upcomingByPhone, findCustomerByPhone,
  createCall, getCall, findCallByExternalId, addTurn, updateCall,
  createFollowup, updateFollowup, addSms, updateSms, addLead, reset, raw,
};
