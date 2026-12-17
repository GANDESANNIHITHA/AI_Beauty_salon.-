// Text messages. With Twilio keys in .env the message is really sent;
// otherwise it is recorded as "simulated" and shown on the dashboard and
// on the caller's phone in the demo.

const store = require('./store');
const salon = require('./salon');
const D = require('./dates');

const SID = process.env.TWILIO_ACCOUNT_SID;
const TOKEN = process.env.TWILIO_AUTH_TOKEN;
const FROM = process.env.TWILIO_PHONE_NUMBER;
const twilioReady = () => !!(SID && TOKEN && FROM);

function e164(phone) {
  const d = String(phone).replace(/\D/g, '');
  return d.length === 10 ? `+1${d}` : `+${d}`;
}

function send(to, body, meta = {}) {
  if (!to) return null;
  const rec = store.addSms({
    to,
    body,
    kind: meta.kind,
    appointmentId: meta.appointmentId,
    status: twilioReady() ? 'sending' : 'simulated',
    provider: twilioReady() ? 'twilio' : 'simulated',
  });
  if (twilioReady()) {
    fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: e164(to), From: FROM, Body: body }),
    })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        store.updateSms(rec.id, res.ok ? { status: 'sent', providerId: j.sid } : { status: 'failed', error: j.message || res.statusText });
      })
      .catch((e) => store.updateSms(rec.id, { status: 'failed', error: e.message }));
  }
  return rec;
}

function details(appt) {
  const svc = salon.service(appt.serviceId);
  const st = salon.stylist(appt.stylistId);
  return `${svc.name} with ${st.name} on ${D.fmtDateShort(appt.date)} at ${D.fmtTime(appt.start)}`;
}

const templates = {
  booked: (a) =>
    `${salon.name}: You're booked! ${details(a)}. ${salon.address}. ` +
    `Need to change it? Call ${salon.phone}. ${salon.policies.noticeHours} hours' notice please.`,
  rescheduled: (a) =>
    `${salon.name}: Your appointment has been moved. New time: ${details(a)}. ${salon.address}. ` +
    `Questions? Call ${salon.phone}.`,
  cancelled: (a) =>
    `${salon.name}: Your ${details(a)} has been cancelled. We'd love to see you soon. Call ${salon.phone} to rebook.`,
};

function sendAppointment(kind, appt) {
  return send(appt.phone, templates[kind](appt), { kind, appointmentId: appt.id });
}

module.exports = { send, sendAppointment, twilioReady };
