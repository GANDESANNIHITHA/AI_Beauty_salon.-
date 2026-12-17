// Real phone line through Twilio. Point your Twilio number's "A call comes in"
// webhook at  https://<your-server>/twilio/voice  (HTTP POST), and set your
// salon's existing number to forward busy / unanswered / after-hours calls to
// that Twilio number. The same receptionist brain handles the conversation.

const express = require('express');
const receptionist = require('./receptionist');
const store = require('./store');

const router = express.Router();
const VOICE = process.env.TWILIO_VOICE || 'Polly.Joanna';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Read "ending in 4477" as digits rather than "four thousand...".
const speakable = (text) => text.replace(/ending in (\d{4})/g, (_, d) => `ending in ${d.split('').join(' ')}`);

function say(text) {
  return `<Say voice="${VOICE}">${esc(speakable(text))}</Say>`;
}

function gather(text) {
  return (
    `<Gather input="speech" action="/twilio/gather" method="POST" speechTimeout="auto" language="en-US" actionOnEmptyResult="true">` +
    `${say(text)}</Gather>` +
    `<Redirect method="POST">/twilio/gather</Redirect>`
  );
}

function twiml(res, body) {
  res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`);
}

const silence = new Map(); // CallSid -> consecutive silent turns

router.post('/voice', (req, res) => {
  const { CallSid, From } = req.body;
  const { reply } = receptionist.startCall({ callerPhone: From, channel: 'phone', externalId: CallSid });
  twiml(res, gather(reply));
});

router.post('/gather', (req, res) => {
  const { CallSid, SpeechResult } = req.body;
  const call = store.findCallByExternalId(CallSid);
  if (!call) return twiml(res, `${say('Sorry, something went wrong. Please call again.')}<Hangup/>`);

  if (!SpeechResult) {
    const n = (silence.get(CallSid) || 0) + 1;
    silence.set(CallSid, n);
    if (n >= 3) {
      receptionist.endCall(call.id);
      return twiml(res, `${say("I haven't heard anything, so I'll end the call. Please call back anytime. Goodbye!")}<Hangup/>`);
    }
    return twiml(res, gather("Sorry, I didn't hear anything. How can I help?"));
  }
  silence.delete(CallSid);

  const out = receptionist.handleTurn(call.id, SpeechResult);
  if (out.transfer && out.transferTo) return twiml(res, `${say(out.reply)}<Dial>${esc(out.transferTo)}</Dial>`);
  if (out.ended) return twiml(res, `${say(out.reply)}<Hangup/>`);
  return twiml(res, gather(out.reply));
});

// Optional: set as the number's "Call status changes" webhook.
router.post('/status', (req, res) => {
  const { CallSid, CallStatus } = req.body;
  if (['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(CallStatus)) {
    const call = store.findCallByExternalId(CallSid);
    if (call) receptionist.endCall(call.id);
    silence.delete(CallSid);
  }
  res.sendStatus(204);
});

module.exports = router;
