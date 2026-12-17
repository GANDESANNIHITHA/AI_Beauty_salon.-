// Demo calendar: a realistic week of existing bookings, generated relative
// to today so the demo always works. The coming Saturday is set up so that
// "a haircut Saturday after 2" offers 2:30 PM with Maya or 4:00 PM with Jordan.

const salon = require('./salon');
const scheduler = require('./scheduler');
const D = require('./dates');

// Next date with the given weekday that still has bookable time.
function upcomingWeekday(weekday, now) {
  const today = D.ymd(now);
  let diff = (weekday - now.getDay() + 7) % 7;
  if (diff === 0 && !scheduler.todayHasTime(now)) diff = 7;
  return D.addDays(today, diff);
}

const t = (hhmm) => D.hhmmToMin(hhmm);

function buildSeed(now = new Date()) {
  const sat = upcomingWeekday(6, now);
  const wed = upcomingWeekday(3, now);
  const thu = upcomingWeekday(4, now);
  const fri = upcomingWeekday(5, now);
  const tue = upcomingWeekday(2, now);

  const rows = [
    // Saturday
    [sat, 'maya', 'haircut', '09:00', 'Olivia Brown', '5552310044'],
    [sat, 'maya', 'highlights', '10:00', 'Emma Wilson', '5552310187'],
    [sat, 'maya', 'color', '12:30', 'Ava Martinez', '5552310922'],
    [sat, 'jordan', 'mens', '10:00', 'Liam Johnson', '5552310311'],
    [sat, 'jordan', 'blowout', '11:00', 'Chloe Davis', '5552310650'],
    [sat, 'jordan', 'blowout', '14:00', 'Grace Lee', '5552310733'],
    [sat, 'jordan', 'haircut', '15:00', 'Noah Garcia', '5552310819'],
    [sat, 'priya', 'balayage', '09:30', 'Mia Thompson', '5552310276'],
    [sat, 'priya', 'color', '14:00', 'Zoe Clark', '5552310455'],
    // Weekdays
    [tue, 'maya', 'color', '10:00', 'Hannah Scott', '5552310508'],
    [tue, 'jordan', 'haircut', '13:00', 'Ethan Wright', '5552310962'],
    [tue, 'alex', 'mens', '09:30', 'Lucas Hill', '5552310134'],
    [wed, 'priya', 'color', '11:00', 'Sarah Lee', '5552014477'], // returning client used in the demo
    [wed, 'maya', 'blowout', '15:00', 'Isla Adams', '5552310271'],
    [wed, 'alex', 'kids', '16:00', 'Ben Turner', '5552310399'],
    [thu, 'jordan', 'updo', '17:00', 'Lily Baker', '5552310640'],
    [thu, 'maya', 'haircut', '12:00', 'Sophia King', '5552310588'],
    [fri, 'priya', 'highlights', '10:00', 'Ella Young', '5552310742'],
    [fri, 'alex', 'haircut', '14:30', 'Jack Allen', '5552310826'],
  ];

  const upcoming = rows.map(([date, stylistId, serviceId, time, customerName, phone], i) => {
    // Spread when these were booked over the past week so analytics look natural.
    const created = new Date(now.getTime() - (1 + (i % 7)) * 86400000 - (i % 5) * 3600000).toISOString();
    return {
    id: `A${100 + i}`,
    customerName,
    phone,
    serviceId,
    stylistId,
    date,
    start: t(time),
    duration: salon.service(serviceId).duration,
    status: 'booked',
    source: 'staff',
    callId: null,
    notes: '',
    createdAt: created,
    updatedAt: created,
    history: [{ at: created, action: 'booked', by: 'staff' }],
    };
  });
  return upcoming;
}

// ---------- the last three weeks (for call history, customers and analytics) ----------

// Small deterministic random generator so the sample history is the same every reset.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CUSTOMERS = [
  ['Sarah Lee', '5552014477'], ['Olivia Brown', '5552310044'], ['Emma Wilson', '5552310187'],
  ['Ava Martinez', '5552310922'], ['Liam Johnson', '5552310311'], ['Chloe Davis', '5552310650'],
  ['Grace Lee', '5552310733'], ['Noah Garcia', '5552310819'], ['Mia Thompson', '5552310276'],
  ['Hannah Scott', '5552310508'], ['Ethan Wright', '5552310962'], ['Lucas Hill', '5552310134'],
  ['Isla Adams', '5552310271'], ['Sophia King', '5552310588'], ['Ella Young', '5552310742'],
  ['Jack Allen', '5552310826'], ['Nora Patel', '5552311090'], ['Ruby Evans', '5552311145'],
  ['Leo Brooks', '5552311218'], ['Maya Cohen', '5552311367'], ['Owen Price', '5552311402'],
  ['Aria Nguyen', '5552311556'], ['Caleb Ross', '5552311613'], ['Layla Reed', '5552311789'],
];

const CALL_SCRIPTS = {
  info: [
    ['What time do you close tonight?', 'We are open until 7 PM today. Is there anything else I can help with?', 'Answered questions about hours'],
    ['Where can I park?', 'Free parking is in the lot behind the salon; enter from Oak Street.', 'Answered questions about parking'],
    ['How much is a balayage?', 'A balayage runs $180 to $300 depending on hair length and thickness, and it starts with a free color consultation.', 'Answered questions about prices'],
    ['Do you take walk-ins?', 'We welcome walk-ins whenever a stylist is free, but booking ahead guarantees your spot.', 'Answered questions about walk-ins'],
  ],
  followup: [
    ['complaint', 'Complaint about a color result', 'My highlights came out brassier than I wanted.', 'Caller unhappy with highlights from last week; wants a toner appointment at no charge. Asked for a call back from the owner.'],
    ['group_booking', 'Bridal party: 5 people', 'I need hair for a bridal party of five in June.', 'Bridal party of 5 on June 6. Services: updos and blowouts. Wants a quote and a trial date.'],
    ['price_exception', 'Asked for a student discount', 'Do you have a student discount on haircuts?', 'Student asked for a discount on a haircut. No discount is listed; needs an owner decision.'],
  ],
};

const MEN = new Set(['Liam Johnson', 'Noah Garcia', 'Ethan Wright', 'Lucas Hill', 'Jack Allen', 'Leo Brooks', 'Owen Price', 'Caleb Ross']);
// Sample visits that make sense for the person: men's cuts for men, color and styling for the others.
function customersFor(serviceId) {
  if (serviceId === 'mens') return CUSTOMERS.filter(([n]) => MEN.has(n));
  if (serviceId === 'haircut' || serviceId === 'kids') return CUSTOMERS;
  return CUSTOMERS.filter(([n]) => !MEN.has(n));
}

function buildHistory(now = new Date()) {
  const rand = rng(20261213);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const today = D.ymd(now);
  const appointments = [];
  const calls = [];
  const followups = [];
  const sms = [];
  let a = 1;
  let c = 1;
  const iso = (date, min) => D.toDateTime(date, min).toISOString();

  for (let back = 21; back >= 1; back--) {
    const date = D.addDays(today, -back);
    const h = scheduler.hoursFor(date);
    if (!h) continue;
    for (const st of salon.stylists.filter((s) => s.days.includes(D.dow(date)))) {
      let t = h.open + 30 * Math.floor(rand() * 3);
      while (true) {
        const svc = salon.service(pick(st.services.filter((x) => x !== 'consultation')));
        if (t + svc.duration > h.close) break;
        if (rand() < 0.62) {
          const [customerName, phone] = pick(customersFor(svc.id));
          const r = rand();
          const source = r < 0.42 ? 'ai-receptionist' : r < 0.62 ? 'website' : 'staff';
          const bookedAt = iso(D.addDays(date, -1 - Math.floor(rand() * 5)), 9 * 60 + Math.floor(rand() * 600));
          const cancelled = rand() < 0.08;
          const id = `A0${String(a++).padStart(3, '0')}`;
          let callId = null;
          if (source === 'ai-receptionist') {
            const channel = rand() < 0.7 ? 'phone' : 'chat';
            callId = `C0${String(c++).padStart(3, '0')}`;
            const when = `${D.fmtDate(date)} at ${D.fmtTime(t)}`;
            const ask = `Can I book a ${salon.spokenName(svc)} with ${st.name}?`;
            const offer = `I have ${when} with ${st.name}. Would you like that?`;
            const done = `You're booked for ${salon.spokenName(svc)} on ${when} with ${st.name}. I'll text you the confirmation.`;
            const startedAt = bookedAt;
            calls.push({
              id: callId, callerPhone: phone, callerName: customerName, channel, externalId: null,
              greetingMode: rand() < 0.5 ? 'busy' : 'after_hours', status: 'completed', outcome: 'booked',
              summary: `Booked ${svc.name} with ${st.name} on ${D.fmtDateShort(date)} at ${D.fmtTime(t)}`,
              actions: [{ type: 'booked', text: `Booked ${svc.name} with ${st.name} on ${D.fmtDateShort(date)} at ${D.fmtTime(t)}`, at: startedAt, appointmentId: id }],
              transcript: [
                { from: 'ai', text: `Thanks for calling ${salon.name}. How can I help?`, at: startedAt },
                { from: 'caller', text: ask, at: startedAt },
                { from: 'ai', text: offer, at: startedAt },
                { from: 'caller', text: 'Yes please.', at: startedAt },
                { from: 'ai', text: done, at: startedAt },
              ],
              startedAt,
              endedAt: new Date(new Date(startedAt).getTime() + (90 + Math.floor(rand() * 150)) * 1000).toISOString(),
              seed: true,
            });
          }
          const history = [{ at: bookedAt, action: 'booked', by: source }];
          if (cancelled) history.push({ at: iso(D.addDays(date, -1), 11 * 60), action: 'cancelled', by: rand() < 0.5 ? 'ai-receptionist' : 'staff' });
          appointments.push({
            id, customerName, phone, serviceId: svc.id, stylistId: st.id, date, start: t, duration: svc.duration,
            status: cancelled ? 'cancelled' : 'booked', source, callId, notes: '',
            createdAt: bookedAt, updatedAt: history[history.length - 1].at, history, seed: true,
          });
          if (source !== 'staff') {
            sms.push({
              id: `S0${String(sms.length + 1).padStart(3, '0')}`, to: phone, kind: 'booked', status: 'simulated', provider: 'simulated',
              appointmentId: id, error: null, createdAt: bookedAt,
              body: `${salon.name}: You're booked! ${svc.name} with ${st.name} on ${D.fmtDateShort(date)} at ${D.fmtTime(t)}. ${salon.address}.`,
            });
          }
        }
        t += svc.duration + salon.bufferMinutes + 30 * Math.floor(rand() * 3);
      }
    }

    // Calls that did not end in a booking.
    const extra = Math.floor(rand() * 3);
    for (let i = 0; i < extra; i++) {
      const [q, ans, summary] = pick(CALL_SCRIPTS.info);
      const startedAt = iso(date, 8 * 60 + Math.floor(rand() * 720));
      const known = rand() < 0.5 ? pick(CUSTOMERS) : null;
      calls.push({
        id: `C0${String(c++).padStart(3, '0')}`, callerPhone: known ? known[1] : `55539${String(10000 + Math.floor(rand() * 89999))}`,
        callerName: known ? known[0] : null, channel: rand() < 0.75 ? 'phone' : 'chat', externalId: null,
        greetingMode: 'busy', status: 'completed', outcome: 'answered questions', summary, actions: [],
        transcript: [
          { from: 'ai', text: `Thanks for calling ${salon.name}. How can I help?`, at: startedAt },
          { from: 'caller', text: q, at: startedAt },
          { from: 'ai', text: ans, at: startedAt },
          { from: 'caller', text: "That's all, thanks.", at: startedAt },
        ],
        startedAt, endedAt: new Date(new Date(startedAt).getTime() + 70000).toISOString(), seed: true,
      });
    }
  }

  // A few requests the AI passed to the team; the most recent ones are still open.
  CALL_SCRIPTS.followup.forEach(([type, title, said, summary], i) => {
    const [name, phone] = CUSTOMERS[16 + i];
    const startedAt = iso(D.addDays(today, -(1 + i * 2)), 13 * 60 + i * 47);
    const callId = `C0${String(c++).padStart(3, '0')}`;
    calls.push({
      id: callId, callerPhone: phone, callerName: name, channel: 'phone', externalId: null, greetingMode: 'busy',
      status: 'completed', outcome: 'followup', summary: `${title}. ${summary}`,
      actions: [{ type: 'followup', text: `Passed to the team: ${title}`, at: startedAt }],
      transcript: [
        { from: 'ai', text: `Thanks for calling ${salon.name}. How can I help?`, at: startedAt },
        { from: 'caller', text: said, at: startedAt },
        { from: 'ai', text: "I'll pass this to the team with a summary, and someone will call you back as soon as they're free.", at: startedAt },
      ],
      startedAt, endedAt: new Date(new Date(startedAt).getTime() + 150000).toISOString(), seed: true,
    });
    followups.push({
      id: `F0${String(i + 1).padStart(3, '0')}`, type, title, summary, callerName: name, phone, details: {},
      callId, status: i === 2 ? 'done' : 'open', createdAt: startedAt,
      resolvedAt: i === 2 ? new Date(new Date(startedAt).getTime() + 3 * 3600000).toISOString() : null, seed: true,
    });
  });

  calls.sort((x, y) => x.startedAt.localeCompare(y.startedAt));
  sms.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  return { appointments, calls, followups, sms };
}

module.exports = { buildSeed, buildHistory, upcomingWeekday };
