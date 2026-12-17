// Online booking at one salon (booking.html?salon=<slug>): service -> who -> day and time -> details -> confirm.
// Times come from /api/salons/<slug>/availability, which uses the same rules as the AI receptionist.
// Without ?salon=, the page shows the salons to choose from.

const $ = (id) => document.getElementById(id);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const longDate = (s) => parse(s).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

const SLUG = new URLSearchParams(location.search).get("salon");
const base = () => `/api/salons/${encodeURIComponent(SLUG)}`;
const CAT_NAMES = { hair: "Hair", skin: "Facials & Skin", spa: "Spa & Massage", nails: "Nails", beauty: "Makeup & Beauty", events: "Bridal & Events", barber: "Barber & Grooming" };

const state = {
    salon: null,
    user: null,
    serviceId: null,
    stylistId: "", // "" = any stylist
    weekStart: ymd(new Date()),
    date: null,
    slot: null,
    loadToken: 0,
    booked: false,
};

const svc = () => state.salon.services.find((s) => s.id === state.serviceId);
const stylist = (id) => state.salon.stylists.find((s) => s.id === id);

function renderServices() {
    const groups = {};
    state.salon.services.forEach((s) => (groups[s.category] ||= []).push(s));
    const many = Object.keys(groups).length > 1;
    $("serviceChoices").innerHTML = Object.entries(groups).map(([cat, list]) => `
        ${many ? `<h4 class="small" style="margin:14px 0 8px;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">${esc(CAT_NAMES[cat] || cat)}</h4>` : ""}
        <div class="choice-grid">${list.map((s) => `
        <button type="button" class="choice ${s.id === state.serviceId ? "selected" : ""}" data-service="${esc(s.id)}">
            <b>${esc(s.name)}</b>
            <span>${Salon.priceLabel(s)} · ${Salon.durationLabel(s.duration)}</span>
        </button>`).join("")}</div>`).join("");
}

function renderStylists() {
    if (!state.serviceId) return;
    const able = state.salon.stylists.filter((st) => st.services.includes(state.serviceId));
    if (state.stylistId && !able.some((st) => st.id === state.stylistId)) state.stylistId = "";
    $("stylistChoices").innerHTML = [
        `<button type="button" class="choice ${state.stylistId === "" ? "selected" : ""}" data-stylist=""><b>Anyone</b><span>First available</span></button>`,
        ...able.map((st) => `
            <button type="button" class="choice ${st.id === state.stylistId ? "selected" : ""}" data-stylist="${esc(st.id)}">
                <b>${esc(st.name)}</b><span>${esc(st.title)} · ${st.days.map((d) => DAYS[d]).join(" ")}</span>
            </button>`),
    ].join("");
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Is the salon open that day, with a stylist who does this service working?
function dayOpen(date) {
    const dow = parse(date).getDay();
    const hours = state.salon.hours.find((h) => h.day === WEEKDAY_NAMES[dow]);
    if (!hours || !hours.open) return false;
    if (!state.serviceId) return true;
    return state.salon.stylists.some((st) =>
        st.services.includes(state.serviceId) && (!state.stylistId || st.id === state.stylistId) && st.days.includes(dow));
}

function renderDays() {
    const today = ymd(new Date());
    const days = Array.from({ length: 7 }, (_, i) => addDays(state.weekStart, i));
    $("weekLabel").textContent = `${parse(days[0]).toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${parse(days[6]).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
    $("prevWeek").disabled = state.weekStart <= today;
    $("days").innerHTML = days.map((d) => {
        const dt = parse(d);
        const open = dayOpen(d);
        return `<button type="button" class="day ${d === state.date ? "selected" : ""} ${open ? "" : "closed"}" data-day="${d}" ${open ? "" : 'title="No stylist for this service works this day"'}>
            <small>${DAYS[dt.getDay()]}</small><b>${dt.getDate()}</b></button>`;
    }).join("");
}

async function loadSlots() {
    const box = $("slots");
    state.slot = null;
    renderSummary();
    if (!state.serviceId) {
        box.innerHTML = '<p class="muted small">Choose a service to see open times.</p>';
        return;
    }
    if (!state.date) {
        box.innerHTML = '<p class="muted small">Choose a day above.</p>';
        return;
    }
    const token = ++state.loadToken;
    box.innerHTML = '<p class="muted small">Checking the calendar…</p>';
    const q = new URLSearchParams({ serviceId: state.serviceId, date: state.date });
    if (state.stylistId) q.set("stylistId", state.stylistId);
    try {
        const d = await api.get(`${base()}/availability?${q}`);
        if (token !== state.loadToken) return;
        if (!d.calendarOnline) {
            box.innerHTML = `<p class="notice err">This salon's booking calendar is unavailable right now. Please try again shortly, or <a class="text-link" href="chatbot.html?salon=${encodeURIComponent(SLUG)}">leave a request with the AI receptionist</a>.</p>`;
            return;
        }
        if (!d.slots.length) {
            box.innerHTML = `<p class="notice">${d.closed ? "The salon is closed that day." : `No open times on ${esc(d.dateText)}${state.stylistId ? ` with ${esc(stylist(state.stylistId).name)}` : ""}.`}
                ${d.next ? ` The next opening is <a href="#" class="text-link" data-jump="${esc(d.next.date)}">${esc(d.next.dateText)}</a>.` : ""}</p>`;
            return;
        }
        const groups = {};
        d.slots.forEach((s) => (groups[s.stylistId] ||= []).push(s));
        const notice = d.consultationRequired
            ? '<p class="notice" style="margin-bottom:12px">This service usually starts with a free consultation. You can book the consultation first, or book this and the salon will confirm the price with you.</p>'
            : "";
        box.innerHTML = notice + Object.entries(groups).map(([id, slots]) => {
            const st = stylist(id);
            return `<div class="slot-group"><h4><i style="background:${esc(st.color)}"></i>${esc(st.name)} <span class="muted small">${esc(st.title)}</span></h4>
                <div class="slots">${slots.map((s) => `<button type="button" class="slot" data-slot="${esc(s.stylistId)}|${s.start}">${esc(s.timeText)}</button>`).join("")}</div></div>`;
        }).join("");
    } catch (e) {
        box.innerHTML = `<p class="notice err">Couldn't load times (${esc(e.message)}). Please try again.</p>`;
    }
}

function renderSummary() {
    const s = state.serviceId ? svc() : null;
    $("sumService").textContent = s ? s.name : "–";
    $("sumStylist").textContent = state.slot ? stylist(state.slot.stylistId).name : state.stylistId ? stylist(state.stylistId).name : s ? "Anyone" : "–";
    $("sumDate").textContent = state.date ? longDate(state.date) : "–";
    $("sumTime").textContent = state.slot ? state.slot.timeText : "–";
    $("sumLength").textContent = s ? Salon.durationLabel(s.duration) : "–";
    $("sumPrice").textContent = s ? Salon.priceLabel(s) : "–";
    $("bookBtn").disabled = !state.slot || state.booked;
}

function fmtMin(m) {
    const h = Math.floor(m / 60);
    return `${h % 12 || 12}:${pad(m % 60)} ${h >= 12 ? "PM" : "AM"}`;
}

function pickFirstOpenDay() {
    for (let i = 0; i < 7; i++) {
        const d = addDays(state.weekStart, i);
        if (dayOpen(d)) return d;
    }
    return null;
}

// ---------- events ----------
document.addEventListener("click", (e) => {
    const sv = e.target.closest("[data-service]");
    if (sv) {
        state.serviceId = sv.dataset.service;
        renderServices();
        renderStylists();
        if (!state.date || !dayOpen(state.date)) state.date = pickFirstOpenDay();
        renderDays();
        loadSlots();
        return;
    }
    const st = e.target.closest("[data-stylist]");
    if (st) {
        state.stylistId = st.dataset.stylist;
        renderStylists();
        if (state.date && !dayOpen(state.date)) state.date = pickFirstOpenDay();
        renderDays();
        loadSlots();
        return;
    }
    const day = e.target.closest("[data-day]");
    if (day) {
        state.date = day.dataset.day;
        renderDays();
        loadSlots();
        return;
    }
    const jump = e.target.closest("[data-jump]");
    if (jump) {
        e.preventDefault();
        state.date = jump.dataset.jump;
        state.weekStart = state.date;
        renderDays();
        loadSlots();
        return;
    }
    const slot = e.target.closest("[data-slot]");
    if (slot) {
        const [stylistId, start] = slot.dataset.slot.split("|");
        state.slot = { stylistId, start: Number(start), timeText: fmtMin(Number(start)) };
        document.querySelectorAll(".slot").forEach((b) => b.classList.toggle("selected", b === slot));
        renderSummary();
        if (window.matchMedia("(max-width: 1100px)").matches) $("detailsForm").scrollIntoView({ behavior: "smooth", block: "start" });
    }
});

$("prevWeek").onclick = () => {
    const today = ymd(new Date());
    const prev = addDays(state.weekStart, -7);
    state.weekStart = prev < today ? today : prev;
    renderDays();
};
$("nextWeek").onclick = () => {
    state.weekStart = addDays(state.weekStart, 7);
    renderDays();
};

$("bookBtn").onclick = async () => {
    const form = $("detailsForm");
    const msg = $("bookMsg");
    const name = form.name.value.trim();
    const phone = form.phone.value.replace(/\D/g, "");
    msg.className = "form-msg";
    if (name.length < 2 || phone.length < 10) {
        msg.className = "form-msg err";
        msg.textContent = "Please enter your full name and a mobile number so we can send your WhatsApp confirmation.";
        form.scrollIntoView({ behavior: "smooth", block: "center" });
        (name.length < 2 ? form.name : form.phone).focus();
        return;
    }
    $("bookBtn").disabled = true;
    $("bookBtn").textContent = "Booking…";
    try {
        const out = await api.send("POST", `${base()}/bookings`, {
            serviceId: state.serviceId,
            stylistId: state.slot.stylistId,
            date: state.date,
            start: state.slot.start,
            name,
            phone,
            notes: form.notes.value,
            whatsapp: form.whatsapp.checked,
        });
        state.booked = true;
        const a = out.appointment;
        $("summary").innerHTML = `
            <div class="confirm-box">
                <div class="tick">✓</div>
                <h3>You're booked, ${esc(name.split(" ")[0])}!</h3>
                <p class="muted" style="margin:8px 0 14px">${esc(a.serviceName)} with ${esc(a.stylistName)}<br><b>${esc(a.dateText)} at ${esc(a.timeText)}</b></p>
                <p class="small muted">${out.message ? `We've sent your confirmation on WhatsApp to ${esc(fmtPhone(phone))}${out.whatsappStatus === "simulated" ? " (demo: simulated)" : ""}:` : "Your booking is saved."}</p>
                ${out.message ? `<div class="wa-head" style="margin-top:12px;text-align:left"><i>✆</i>${esc(a.salonName)}</div><div class="wa-thread" style="text-align:left">${waBubble(out.message, fmtClock(new Date().toISOString()))}</div>` : ""}
                <p class="small muted" style="margin-top:12px">To change or cancel, ${state.user ? '<a class="text-link" href="account.html">open My bookings</a>, ' : ""}<a class="text-link" href="chatbot.html?salon=${encodeURIComponent(SLUG)}">chat with the receptionist</a> or call ${esc(state.salon.phone)}.</p>
                <p style="margin-top:16px"><a class="button ghost" href="booking.html?salon=${encodeURIComponent(SLUG)}">Book another</a></p>
            </div>`;
        document.querySelectorAll(".book-step").forEach((el) => (el.style.opacity = 0.55));
        $("summary").scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (e) {
        msg.className = "form-msg err";
        msg.textContent = e.message;
        $("bookBtn").textContent = "Confirm Booking";
        if (/taken/i.test(e.message)) loadSlots();
        else $("bookBtn").disabled = false;
    }
};

// ---------- start ----------
async function showPicker() {
    $("bookLayout").classList.add("hidden");
    $("pickSalon").classList.remove("hidden");
    const r = await api.get("/api/salons");
    $("salonPicker").innerHTML = r.salons.map((s) => `
        <a class="panel" href="booking.html?salon=${encodeURIComponent(s.slug)}" style="display:block">
            <h3>${esc(s.name)}</h3>
            <p class="small muted">${esc(s.address)}, ${esc(s.city)}</p>
            <p class="small" style="margin-top:6px">${esc(s.description)}</p>
            <p class="text-link small" style="margin-top:8px">Book here →</p>
        </a>`).join("");
}

(async () => {
    if (!SLUG) return showPicker();
    try {
        state.salon = await Salon.load(SLUG);
    } catch {
        $("serviceChoices").innerHTML = '<p class="notice err">We could not load this salon\'s booking calendar. <a class="text-link" href="booking.html">Choose another salon</a>.</p>';
        return;
    }
    document.title = `Book at ${state.salon.name} | Applettek Beauty`;
    $("bookSalonLine").innerHTML = `BOOKING AT <a class="text-link" href="${Salon.pageUrl(state.salon)}">${esc(state.salon.name.toUpperCase())}</a>`;
    $("sumSalon").textContent = state.salon.name;
    $("helpChat").href = `chatbot.html?salon=${encodeURIComponent(SLUG)}`;
    const me = await Auth.me();
    if (me.loggedIn && me.user.role === "customer") {
        state.user = me.user;
        const form = $("detailsForm");
        form.name.value = me.user.name;
        form.phone.value = fmtPhone(me.user.phone);
        form.whatsapp.checked = me.user.whatsappOptIn;
        $("loginHint").innerHTML = `Booking as <b>${esc(me.user.name)}</b>. It will appear in <a class="text-link" href="account.html">My bookings</a>.`;
    }
    const params = new URLSearchParams(location.search);
    const wantService = params.get("service");
    const wantStylist = params.get("stylist");
    if (state.salon.services.some((s) => s.id === wantService)) state.serviceId = wantService;
    if (state.salon.stylists.some((s) => s.id === wantStylist)) {
        state.stylistId = wantStylist;
        if (!state.serviceId) state.serviceId = stylist(wantStylist).services[0];
    }
    $("policyNote").textContent = state.salon.policies.cancellation;
    renderServices();
    renderStylists();
    if (state.serviceId) state.date = pickFirstOpenDay();
    renderDays();
    loadSlots();
})();
