// Browser call simulator: talk (speech recognition) or type to the AI
// receptionist, hear its replies (speech synthesis), and watch texts and
// the owner's feed update live.

const $ = (id) => document.getElementById(id);

const state = {
    callId: null,
    busy: false,
    voiceMode: false,
    listening: false,
    startedAt: null,
    timer: null,
    callerPhone: "",
    pendingChip: null,
};

const transcriptEl = $("transcript");
const input = $("messageInput");

// ---------- transcript ----------
function addBubble(from, text) {
    const empty = transcriptEl.querySelector(".transcript-empty");
    if (empty) empty.remove();
    const el = document.createElement("div");
    el.className = `bubble ${from}`;
    el.innerHTML = `<span class="who">${from === "ai" ? "AI receptionist" : "You"}</span>${esc(text)}`;
    transcriptEl.appendChild(el);
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
    return el;
}

function addNote(text) {
    const el = document.createElement("div");
    el.className = "sys-note";
    el.textContent = text;
    transcriptEl.appendChild(el);
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function setStatus(text, on) {
    $("callStatusText").textContent = text;
    $("callStatus").classList.toggle("on", !!on);
}

function setInCall(on) {
    input.disabled = !on;
    $("sendBtn").disabled = !on;
    $("hangupBtn").disabled = !on;
    $("micBtn").disabled = !on || !Recognition;
    $("callBtn").disabled = on;
    $("callerSelect").disabled = on;
    input.placeholder = on ? "Type what you'd say on the phone…" : "Start a call to talk to the receptionist";
    if (on) input.focus();
}

function tick() {
    const s = Math.floor((Date.now() - state.startedAt) / 1000);
    setStatus(`On call · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`, true);
}

// ---------- speech ----------
const synth = window.speechSynthesis;
let voice = null;
function pickVoice() {
    if (!synth) return;
    const voices = synth.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
    voice = voices.find((v) => /female|samantha|aria|jenny|zira|google us english/i.test(v.name)) || voices[0] || null;
}
if (synth) {
    pickVoice();
    synth.onvoiceschanged = pickVoice;
}

function speak(text, done) {
    if (!synth || !$("speakToggle").checked) return done && done();
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.rate = 1.03;
    u.onend = () => done && done();
    u.onerror = () => done && done();
    synth.speak(u);
}

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
if (Recognition) {
    recog = new Recognition();
    recog.lang = "en-US";
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    recog.onstart = () => { state.listening = true; $("micBtn").classList.add("listening"); input.placeholder = "Listening… speak now"; };
    recog.onend = () => { state.listening = false; $("micBtn").classList.remove("listening"); if (state.callId) input.placeholder = "Type what you'd say on the phone…"; };
    recog.onerror = (e) => {
        if (e.error === "not-allowed") { state.voiceMode = false; $("micBtn").classList.remove("voice-on"); addNote("Microphone access was blocked, so you can type instead."); }
    };
    recog.onresult = (e) => {
        const r = e.results[e.results.length - 1];
        input.value = r[0].transcript;
        if (r.isFinal) {
            const text = input.value.trim();
            input.value = "";
            if (text) sendMessage(text);
        }
    };
} else {
    $("micBtn").title = "Voice input needs Chrome or Edge. You can type instead.";
}

function listen() {
    if (!recog || !state.callId || state.listening || state.busy) return;
    try { recog.start(); } catch { /* already started */ }
}

$("micBtn").addEventListener("click", () => {
    state.voiceMode = !state.voiceMode;
    $("micBtn").classList.toggle("voice-on", state.voiceMode);
    if (state.voiceMode) {
        if (synth) synth.cancel();
        listen();
    } else if (state.listening) recog.stop();
});

// After the AI finishes talking, keep listening in voice mode.
function afterReply(text) {
    speak(text, () => { if (state.voiceMode && state.callId) listen(); });
}

// ---------- call flow ----------
async function startCall() {
    if (state.callId) return;
    if (synth) synth.cancel();
    transcriptEl.innerHTML = "";
    state.callerPhone = $("callerSelect").value;
    setStatus("Ringing…", true);
    $("callBtn").disabled = true;
    try {
        const out = await api.send("POST", "/api/calls", { callerPhone: state.callerPhone });
        state.callId = out.callId;
        state.startedAt = Date.now();
        state.timer = setInterval(tick, 1000);
        tick();
        addNote(out.greetingMode === "after_hours" ? "Call forwarded: salon is closed" : "Call forwarded: all stylists are busy");
        addBubble("ai", out.reply);
        setInCall(true);
        loadSms();
        if (state.pendingChip) {
            const text = state.pendingChip;
            state.pendingChip = null;
            speak(out.reply);
            setTimeout(() => sendMessage(text), 400);
        } else afterReply(out.reply);
    } catch (e) {
        setStatus("Couldn't connect", false);
        $("callBtn").disabled = false;
        addNote(`Could not reach the server (${e.message}). Is it running?`);
    }
}

async function sendMessage(text) {
    if (!state.callId || state.busy || !text) return;
    state.busy = true;
    if (state.listening) recog.stop();
    addBubble("caller", text);
    const typing = addBubble("ai", "…");
    typing.classList.add("typing");
    try {
        const out = await api.send("POST", `/api/calls/${state.callId}/message`, { text });
        typing.remove();
        addBubble("ai", out.reply);
        state.busy = false;
        if (out.ended) {
            speak(out.reply);
            endCallUi(out.transfer ? "Transferred to a salon team member" : "The receptionist ended the call");
        } else afterReply(out.reply);
    } catch (e) {
        typing.remove();
        state.busy = false;
        addNote(`Message failed: ${e.message}`);
    }
}

function endCallUi(note) {
    addNote(note);
    clearInterval(state.timer);
    state.callId = null;
    state.voiceMode = false;
    $("micBtn").classList.remove("voice-on");
    if (state.listening) recog.stop();
    setInCall(false);
    setStatus("Call ended", false);
    $("callBtn").textContent = "Call again";
}

async function hangUp() {
    if (!state.callId) return;
    const id = state.callId;
    if (synth) synth.cancel();
    endCallUi("You hung up");
    api.send("POST", `/api/calls/${id}/end`).catch(() => {});
}

$("callBtn").addEventListener("click", startCall);
$("hangupBtn").addEventListener("click", hangUp);
$("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    input.value = "";
    sendMessage(text);
});

document.querySelectorAll("#chips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
        const text = chip.textContent.trim();
        if (!state.callId) {
            const needsSarah = /move|cancel/i.test(text);
            if (needsSarah) $("callerSelect").value = "5552014477";
            state.pendingChip = text;
            startCall();
        } else sendMessage(text);
    });
});

function updateHint() {
    const v = $("callerSelect").value;
    $("callerHint").textContent =
        v === "5552014477" ? "Sarah Lee has a color appointment with Priya. Try moving or cancelling it (the AI will ask her name to verify)."
        : v === "" ? "With no caller ID, the receptionist asks for a mobile number to text."
        : "A first-time caller. Try booking a haircut, asking prices, or a bridal party.";
}
$("callerSelect").addEventListener("change", updateHint);
updateHint();

window.addEventListener("beforeunload", () => {
    if (state.callId) navigator.sendBeacon(`/api/calls/${state.callId}/end`);
});

// ---------- caller's phone (texts) ----------
async function loadSms() {
    const phone = state.callerPhone || $("callerSelect").value;
    const box = $("smsList");
    if (!phone) {
        box.innerHTML = '<div class="empty">No caller ID: texts go to the number the caller gives.</div>';
        return;
    }
    const msgs = await api.get(`/api/owner/sms?phone=${encodeURIComponent(phone)}`).catch(() => []);
    box.innerHTML = msgs.length
        ? msgs.map((m) => `<div class="sms-msg">${esc(m.body)}<small>${fmtClock(m.createdAt)} · ${m.status === "simulated" ? "simulated text" : esc(m.status)}</small></div>`).join("")
        : `<div class="empty">No texts to ${esc(fmtPhone(phone))} yet.</div>`;
    box.scrollTop = box.scrollHeight;
}
$("callerSelect").addEventListener("change", () => { state.callerPhone = $("callerSelect").value; loadSms(); });

// ---------- owner feed ----------
function addFeed(evt) {
    const d = describeEvent(evt);
    if (!d) return;
    const feed = $("feed");
    const empty = feed.querySelector(".empty");
    if (empty) empty.remove();
    const li = document.createElement("li");
    li.innerHTML = `<span class="badge ${d.badge}">${esc(d.label)}</span><span>${esc(d.text)}</span><time>${fmtClock(evt.at)}</time>`;
    feed.prepend(li);
    while (feed.children.length > 25) feed.lastChild.remove();
}

subscribe((evt) => {
    if (evt.type === "reset") {
        $("feed").innerHTML = '<li class="empty">Demo data reset. The calendar is back to the sample week.</li>';
        loadSms();
        return;
    }
    if (evt.type === "settings") return applySettings(evt.data);
    addFeed(evt);
    if (evt.type.startsWith("sms")) loadSms();
});

// ---------- demo controls ----------
function applySettings(s) {
    $("greetingMode").value = s.greetingMode;
    $("staffAvailable").checked = s.staffAvailable;
    $("calendarOnline").checked = s.calendarOnline;
}

async function loadSettings() {
    const d = await api.get("/api/owner/dashboard");
    applySettings(d.settings);
    $("smsProvider").textContent = d.smsProvider === "twilio" ? "Real SMS via Twilio" : "Simulated texts";
}

$("greetingMode").addEventListener("change", (e) => api.send("PATCH", "/api/owner/settings", { greetingMode: e.target.value }));
$("staffAvailable").addEventListener("change", (e) => api.send("PATCH", "/api/owner/settings", { staffAvailable: e.target.checked }));
$("calendarOnline").addEventListener("change", (e) => api.send("PATCH", "/api/owner/settings", { calendarOnline: e.target.checked }));
$("resetBtn").addEventListener("click", async () => {
    if (!confirm("Reset the demo? This restores the sample calendar and clears calls, texts and follow-ups.")) return;
    if (state.callId) await hangUp();
    await api.send("POST", "/api/owner/reset");
});

loadSettings().catch(() => setStatus("Server offline", false));
loadSms();
