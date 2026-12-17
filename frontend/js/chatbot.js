// Website chat with a salon's AI receptionist (chatbot.html?salon=<slug>). Uses the same
// conversation engine as the phone line (channel "chat"); type, or talk with the microphone in Chrome/Edge.

const $ = (id) => document.getElementById(id);
const transcriptEl = $("transcript");
const input = $("messageInput");

const state = { chatId: null, busy: false, voiceMode: false, listening: false, queued: null, salon: null, salons: [] };

const CHIPS = {
    hair: ["Can I get a haircut Saturday after 2?", "How much is a balayage?"],
    barber: ["Can I get a fade on Friday?", "How much is a beard trim?"],
    skin: ["Can I book a facial tomorrow afternoon?", "How much is a HydraFacial?"],
    spa: ["Can I book a massage on Saturday?", "Do you do couples massages?"],
    nails: ["Can I get a gel manicure tomorrow?", "How much is a pedicure?"],
    beauty: ["Can I book lash extensions?", "How much is eyebrow threading?"],
    events: ["I need bridal makeup for my wedding.", "How much is henna?"],
};

function renderChips() {
    const cats = state.salon ? state.salon.categories : ["hair"];
    const asks = [...new Set(cats.flatMap((c) => CHIPS[c] || []))].slice(0, 4).concat(
        ["What time do you close?", "Where can I park?", "I need to move my appointment.", "Can I speak to someone?"]);
    $("chips").innerHTML = asks.map((t) => `<button class="chip">${esc(t)}</button>`).join("");
}

function addBubble(from, text) {
    const empty = transcriptEl.querySelector(".transcript-empty");
    if (empty) empty.remove();
    const el = document.createElement("div");
    el.className = `bubble ${from}`;
    el.innerHTML = `<span class="who">${from === "ai" ? `${esc(state.salon ? state.salon.name : "Salon")} · AI receptionist` : "You"}</span>${esc(text)}`;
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
    $("chatStatusText").textContent = text;
    $("chatStatus").classList.toggle("on", !!on);
}

function setActive(on) {
    input.disabled = !on;
    $("sendBtn").disabled = !on;
    $("micBtn").disabled = !on || !Recognition;
    if (on) input.focus();
}

// ---------- speech (optional) ----------
const synth = window.speechSynthesis;
let voice = null;
function pickVoice() {
    if (!synth) return;
    const voices = synth.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
    voice = voices.find((v) => /female|samantha|aria|jenny|zira|google us english/i.test(v.name)) || voices[0] || null;
}
if (synth) { pickVoice(); synth.onvoiceschanged = pickVoice; }

function speak(text, done) {
    if (!synth || !$("speakToggle").checked) return done && done();
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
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
    recog.onstart = () => { state.listening = true; $("micBtn").classList.add("listening"); input.placeholder = "Listening… speak now"; };
    recog.onend = () => { state.listening = false; $("micBtn").classList.remove("listening"); input.placeholder = "Type your message…"; };
    recog.onerror = (e) => {
        if (e.error === "not-allowed") { state.voiceMode = false; $("micBtn").classList.remove("voice-on"); addNote("Microphone access was blocked, so you can type instead."); }
    };
    recog.onresult = (e) => {
        const r = e.results[e.results.length - 1];
        input.value = r[0].transcript;
        if (r.isFinal) {
            const text = input.value.trim();
            input.value = "";
            if (text) send(text);
        }
    };
} else {
    $("micBtn").title = "Voice input needs Chrome or Edge. You can type instead.";
}

function listen() {
    if (!recog || !state.chatId || state.listening || state.busy) return;
    try { recog.start(); } catch { /* already listening */ }
}

$("micBtn").addEventListener("click", () => {
    state.voiceMode = !state.voiceMode;
    $("micBtn").classList.toggle("voice-on", state.voiceMode);
    if (state.voiceMode) {
        $("speakToggle").checked = true;
        if (synth) synth.cancel();
        listen();
    } else if (state.listening) recog.stop();
});

function afterReply(text) {
    speak(text, () => { if (state.voiceMode && state.chatId) listen(); });
}

// ---------- conversation ----------
async function start() {
    if (synth) synth.cancel();
    transcriptEl.innerHTML = '<div class="transcript-empty"><span class="big">✦</span>Starting the chat…</div>';
    setStatus("Connecting…", false);
    try {
        const out = await api.send("POST", `/api/salons/${encodeURIComponent(state.salon.slug)}/chat`, {});
        state.chatId = out.callId;
        setStatus("Online", true);
        addBubble("ai", out.reply);
        setActive(true);
        if (state.queued) {
            const text = state.queued;
            state.queued = null;
            send(text);
        } else afterReply(out.reply);
    } catch (e) {
        setStatus("Offline", false);
        transcriptEl.innerHTML = "";
        addNote(`The chat couldn't connect (${e.message}). Please try again, or call the salon.`);
    }
}

async function send(text) {
    if (!text) return;
    if (!state.chatId) { state.queued = text; return start(); }
    if (state.busy) return;
    state.busy = true;
    if (state.listening) recog.stop();
    addBubble("caller", text);
    const typing = addBubble("ai", "…");
    typing.classList.add("typing");
    try {
        const out = await api.send("POST", `/api/calls/${state.chatId}/message`, { text });
        typing.remove();
        addBubble("ai", out.reply);
        state.busy = false;
        if (out.ended) {
            speak(out.reply);
            finish(out.transfer ? "A team member will take it from here." : "Chat ended. Start a new chat any time.");
        } else afterReply(out.reply);
    } catch (e) {
        typing.remove();
        state.busy = false;
        addNote(`Message not sent (${e.message}). Please try again.`);
    }
}

function finish(note) {
    addNote(note);
    state.chatId = null;
    state.voiceMode = false;
    $("micBtn").classList.remove("voice-on");
    if (state.listening) recog.stop();
    setActive(false);
    input.disabled = false;
    $("sendBtn").disabled = false;
    input.placeholder = "Type to start a new chat…";
    setStatus("Ended", false);
}

function endChat() {
    if (state.chatId) navigator.sendBeacon(`/api/calls/${state.chatId}/end`);
}

$("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    input.value = "";
    send(text);
});

$("chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (chip) send(chip.textContent.trim());
});

$("restartBtn").addEventListener("click", () => {
    endChat();
    state.chatId = null;
    state.busy = false;
    start();
});

window.addEventListener("pagehide", endChat);

function useSalon(slug) {
    state.salon = state.salons.find((s) => s.slug === slug) || state.salons[0];
    $("salonSelect").value = state.salon.slug;
    $("bookLink").href = `booking.html?salon=${encodeURIComponent(state.salon.slug)}`;
    $("callLink").textContent = state.salon.phone;
    $("callLink").href = `tel:${state.salon.phone.replace(/[^\d+]/g, "")}`;
    history.replaceState(null, "", `chatbot.html?salon=${encodeURIComponent(state.salon.slug)}`);
    renderChips();
}

$("salonSelect").addEventListener("change", (e) => {
    endChat();
    state.chatId = null;
    state.busy = false;
    useSalon(e.target.value);
    start();
});

(async () => {
    try {
        const r = await api.get("/api/salons");
        state.salons = r.salons;
    } catch (e) {
        setStatus("Offline", false);
        addNote(`The chat couldn't connect (${e.message}).`);
        return;
    }
    $("salonSelect").innerHTML = state.salons.map((s) => `<option value="${esc(s.slug)}">${esc(s.name)}</option>`).join("");
    useSalon(new URLSearchParams(location.search).get("salon"));
    const me = await Auth.me();
    if (me.loggedIn && me.user.role === "customer") {
        $("chatLoginNote").textContent = `You're logged in as ${me.user.name}, so chat bookings appear in My bookings.`;
    }
    start();
})();
