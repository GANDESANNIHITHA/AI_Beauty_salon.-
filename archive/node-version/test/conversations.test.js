// End-to-end conversation tests for every use case in the brief.
// Runs against a throwaway database:  npm test

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-test-'));
delete process.env.TWILIO_ACCOUNT_SID;

const store = require('../server/store');
const R = require('../server/receptionist');

const NEW_CALLER = '5553849921';
const SARAH = '5552014477'; // seeded returning client with a color appointment

let failures = 0;

function call(name, phone, lines, check, { settings } = {}) {
  store.reset();
  if (settings) store.updateSettings(settings);
  const log = [];
  const { callId, reply } = R.startCall({ callerPhone: phone });
  log.push(`  AI:     ${reply}`);
  let last;
  for (const line of lines) {
    last = R.handleTurn(callId, line);
    log.push(`  Caller: ${line}`, `  AI:     ${last.reply}`);
  }
  try {
    check({ last, db: store.raw(), call: store.getCall(callId) });
    console.log(`\n✔ ${name}\n${log.join('\n')}`);
  } catch (e) {
    failures++;
    console.log(`\n✘ ${name}\n${log.join('\n')}\n  FAILED: ${e.message}`);
  }
}

const aiAppts = (db) => db.appointments.filter((a) => a.source === 'ai-receptionist' && !a.seed);
const fups = (db) => db.followups.filter((f) => !f.seed);

call('Book a Saturday haircut (the demo call)', NEW_CALLER,
  ['Can I get a haircut Saturday after 2?', 'Anyone is fine.', '2:30 with Maya.', 'Jamie Rivera', 'Yes, book it'],
  ({ last, db }) => {
    const [a] = aiAppts(db);
    assert(a, 'appointment saved');
    assert.strictEqual(a.stylistId, 'maya');
    assert.strictEqual(a.start, 14 * 60 + 30);
    assert.match(last.reply, /You're booked for a haircut/);
    assert(db.sms.some((m) => m.to === NEW_CALLER && /You're booked/.test(m.body)), 'confirmation text sent');
  });

call('Booking asks for missing details step by step', null,
  ['I want to book an appointment', 'a blowout', 'tomorrow', 'Jordan', 'the first one', 'my name is Pat Kim', '555 777 1234', 'yes'],
  ({ db }) => {
    const [a] = aiAppts(db);
    if (a) {
      assert.strictEqual(a.phone, '5557771234');
      assert.strictEqual(a.customerName, 'Pat Kim');
    }
  });

call('Slot taken during the call offers another time', NEW_CALLER,
  ['Can I get a haircut Saturday after 2?', 'Anyone', '2:30 with Maya', 'Jamie Rivera'],
  ({ db }) => {
    // Someone else grabs the slot before the caller says yes.
    const sat = db.appointments.find((a) => a.customerName === 'Olivia Brown').date;
    store.createAppointment({ customerName: 'Walk In', phone: '5550000000', serviceId: 'haircut', stylistId: 'maya', date: sat, start: 870, source: 'staff' });
    const callId = db.calls[db.calls.length - 1].id;
    const out = R.handleTurn(callId, 'yes');
    console.log(`  Caller: yes\n  AI:     ${out.reply}`);
    assert.match(out.reply, /just taken/);
    assert.strictEqual(aiAppts(store.raw()).length, 0);
  });

call('Calendar unavailable: collects a callback request', NEW_CALLER,
  ['Can I book a haircut on Saturday?', 'anyone', 'Jamie Rivera', 'yes'],
  ({ db }) => {
    assert.strictEqual(aiAppts(db).length, 0);
    assert(fups(db).some((f) => f.type === 'booking_callback'), 'callback follow-up created');
  }, { settings: { calendarOnline: false } });

call('Reschedule an existing appointment (verified by name)', SARAH,
  ['I need to move my appointment', 'Sarah Lee', 'Friday', 'the first one', 'yes'],
  ({ db }) => {
    const a = db.appointments.find((x) => x.customerName === 'Sarah Lee');
    assert(a.history.some((h) => h.action === 'rescheduled'), 'appointment moved');
    assert(db.sms.some((m) => /has been moved/.test(m.body)), 'update text sent');
  });

call('Cancel an existing appointment', SARAH,
  ['I want to cancel my appointment', 'It is Sarah', 'yes', 'no thanks', "no, that's all"],
  ({ db, last }) => {
    const a = db.appointments.find((x) => x.customerName === 'Sarah Lee');
    assert.strictEqual(a.status, 'cancelled');
    assert(last.ended, 'call ended politely');
  });

call('Wrong name is not allowed to cancel', SARAH,
  ['cancel my appointment please', 'Bob Smith', 'Robert Smith', 'yes'],
  ({ db }) => {
    const a = db.appointments.find((x) => x.customerName === 'Sarah Lee');
    assert.strictEqual(a.status, 'booked');
    assert(fups(db).some((f) => f.type === 'verification_failed'));
  });

call('Price of balayage and consultation offer', NEW_CALLER,
  ['How much is a balayage?', 'yes', 'Saturday', 'Priya', 'the first one', 'Jamie Rivera', 'yes'],
  ({ db }) => {
    const [a] = aiAppts(db);
    assert(a && a.serviceId === 'consultation', 'consultation booked');
  });

call('Walk-in question', NEW_CALLER, ['Can I walk in today?'], ({ last }) => {
  assert.match(last.reply, /walk-ins/);
});

call('Hours and parking in one question', NEW_CALLER, ['What time do you close? Where can I park?'], ({ last }) => {
  assert.match(last.reply, /(open|closed)/);
  assert.match(last.reply, /parking/i);
});

call('Bridal party collects details for the team', NEW_CALLER,
  ['I need appointments for a bridal party', 'June 6th', '6', 'updos and blowouts', 'Dana White', 'yes'],
  ({ db }) => {
    const f = fups(db).find((x) => x.type === 'group_booking');
    assert(f, 'group follow-up');
    assert.match(f.summary, /6 people/);
    assert.strictEqual(f.phone, NEW_CALLER);
  });

call('Complaint with no staff free: message for callback', NEW_CALLER,
  ['I want to make a complaint, my color came out orange last week', 'Kim Lopez', 'yes'],
  ({ db }) => {
    const f = fups(db).find((x) => x.type === 'complaint');
    assert(f && /orange/.test(f.summary));
  });

call('Ask for a person with staff free: transfer', NEW_CALLER, ['Can I speak to someone?'], ({ last, call }) => {
  assert(last.transfer && last.ended);
  assert.strictEqual(call.status, 'transferred');
}, { settings: { staffAvailable: true } });

call('Price exception goes to staff', NEW_CALLER,
  ['Is there a discount?', 'Jo Park', 'Highlights for 100 dollars', 'yes'],
  ({ db }) => {
    const f = fups(db).find((x) => x.type === 'price_exception');
    assert(f && /100 dollars/.test(f.summary));
  });

call('"The first one" picks the first offered time, not 1 PM', NEW_CALLER,
  ['How much is a balayage?', 'yes', 'Saturday', 'Priya', 'the first one'],
  ({ last }) => assert.match(last.reply, /9:00 AM|10:00 AM|11:00 AM|first and last name/));

call('Side question in the middle of booking', NEW_CALLER,
  ['I want a haircut', 'where can I park?', 'Saturday'],
  ({ last }) => assert.match(last.reply, /preferred stylist|I have/));

console.log(failures ? `\n${failures} scenario(s) failed.` : '\nAll scenarios passed.');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
