// Owner dashboard: overview, booking alerts, appointment management, call history, AI call
// summaries, customers, follow-ups, booking analytics, salon settings and receptionist settings.
// One API call loads everything; live server events trigger a refresh.
// After login: the site admin sees salon approvals (site-admin.js), an owner without a salon
// sees the setup (salon-editor.js), and an owner with a salon sees the dashboard.

const $ = (id) => document.getElementById(id);

// ---------- live updates & notifications ----------
// Live updates for the owner (login required); calls onEvent({type, data}) and reconnects automatically.
function subscribe(onEvent) {
    const es = new EventSource("/api/owner/events");
    es.onmessage = (m) => {
        try { onEvent(JSON.parse(m.data)); } catch (e) { console.error(e); }
    };
    return es;
}

function toast(title, text, action) {
    let box = document.getElementById("toast");
    if (!box) {
        box = document.createElement("div");
        box.id = "toast";
        document.body.appendChild(box);
    }
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML = `<b>${esc(title)}</b>${esc(text)}`;
    if (action) {
        const btn = document.createElement("button");
        btn.textContent = action.label;
        btn.onclick = () => { action.onClick(); el.remove(); };
        el.appendChild(btn);
    }
    box.appendChild(el);
    setTimeout(() => el.remove(), 7000);
}

const PX_PER_MIN = 1.15;

const SOURCE = {
    "ai-receptionist": ["AI receptionist", "ai"],
    website: ["Website", "website"],
    staff: ["Staff", "staff"],
    owner: ["Owner", "owner"],
};
const CHANNEL = { phone: "Phone line", chat: "Website chat", web: "Test call" };
const FOLLOW_LABEL = {
    group_booking: "Group booking",
    complaint: "Complaint",
    price_exception: "Price exception",
    speak_to_staff: "Wants a person",
    booking_callback: "Callback to book",
    manage_callback: "Change request",
    verification_failed: "Verify caller",
    confusion: "Needs help",
    website_message: "Website message",
};
const OUTCOME_BADGE = {
    booked: "booked", rescheduled: "rescheduled", cancelled: "cancelled", followup: "followup",
    transferred: "transferred", "answered questions": "done", "no action": "", "in progress": "live",
};
// Categorical series for "who took the booking" (validated palette, fixed order).
const SERIES = [
    { key: "ai-phone", label: "AI receptionist · phone", color: "#257de0" },
    { key: "ai-chat", label: "AI receptionist · chat", color: "#f47230" },
    { key: "website", label: "Website booking", color: "#00b894" },
    { key: "staff", label: "Staff", color: "#f2a600" },
];

const state = {
    data: null,
    date: null,
    view: "overview",
    apptMode: "calendar",
    followTab: "open",
    selectedCall: null,
    selectedCustomer: null,
    sumFilter: "",
    sumLimit: 20,
    rangeDays: 14,
    showDailyTable: false,
    fresh: new Map(),
};

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, "0");
function shiftDate(ymd, n) {
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(y, m - 1, d + n);
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
const localYmd = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hhmm = (min) => { const h = Math.floor(min / 60); return `${h % 12 || 12} ${h >= 12 ? "PM" : "AM"}`; };
const fmtMin = (m) => { const h = Math.floor(m / 60); return `${h % 12 || 12}:${pad(m % 60)} ${h >= 12 ? "PM" : "AM"}`; };
const money = (n) => `$${Math.round(n).toLocaleString()}`;
const dateTime = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtDur = (s) => (s == null ? "–" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${pad(s % 60)}s`);
const nowMinutes = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const phoneKey = (p) => String(p || "").slice(-10);
const sourceBadge = (src) => { const [label, cls] = SOURCE[src] || [src, ""]; return `<span class="badge ${cls}">${esc(label)}</span>`; };
const priceOf = (a) => (a.price && a.price.from ? a.price.from : 0);

function seriesOf(a, callsById) {
    if (a.source === "ai-receptionist") {
        const c = callsById.get(a.callId);
        return c && c.channel === "chat" ? "ai-chat" : "ai-phone";
    }
    return a.source === "website" ? "website" : "staff";
}

// ---------- navigation ----------
const VIEWS = ["overview", "alerts", "appointments", "calls", "summaries", "customers", "followups", "analytics", "salon", "settings"];
function showView(name) {
    if (!VIEWS.includes(name)) name = "overview";
    state.view = name;
    document.querySelectorAll("[data-view]").forEach((v) => v.classList.toggle("hidden", v.dataset.view !== name));
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === name));
    if (state.data) renderView();
    window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => showView(location.hash.slice(1)));

function renderView() {
    const d = state.data;
    renderChrome(d);
    ({
        overview: renderOverview,
        alerts: renderAlerts,
        salon: renderSalonSettings,
        appointments: renderAppointments,
        calls: renderCalls,
        summaries: renderSummaries,
        customers: renderCustomers,
        followups: renderFollowups,
        analytics: renderAnalytics,
        settings: renderSettings,
    })[state.view](d);
}

// ---------- chrome / overview ----------
function renderChrome(d) {
    const open = d.stats.followupsOpen;
    $("navFollowCount").textContent = open;
    $("navFollowCount").classList.toggle("hidden", !open);
    const unread = d.stats.unreadAlerts;
    ["bellCount", "navAlertCount"].forEach((id) => { $(id).textContent = unread; $(id).classList.toggle("hidden", !unread); });
    const words = d.salon.name.split(" ");
    $("salonLogo").innerHTML = `${esc(words[0])}<span> ${esc(words.slice(1).join(" "))}</span>`;
    document.title = `${d.salon.name} | Owner Dashboard`;
    $("tryChat").href = `/chatbot.html?salon=${encodeURIComponent(d.salon.slug)}`;
    $("viewSite").href = `/salon/${encodeURIComponent(d.salon.slug)}`;
    const b = $("statusBanner");
    const st = d.salon.status;
    b.className = `status-banner ${st === "approved" ? "hidden" : st === "pending" ? "" : "bad"}`;
    if (st === "pending") b.innerHTML = "<b>Your salon is waiting for approval.</b>We're reviewing your details; you'll get a WhatsApp message when it's listed. Meanwhile you can finish your services, team and hours in Salon settings.";
    if (st === "rejected") b.innerHTML = `<b>Your salon wasn't approved yet.</b>${esc(d.salon.statusNote || "Please check your details in Salon settings and contact us.")}`;
    if (st === "suspended") b.innerHTML = `<b>Your listing is paused.</b>${esc(d.salon.statusNote || "Customers can't book online right now. Please contact us.")}`;
}

// ---------- booking alerts ----------
const ALERT_ICON = { booking: "🗓️", rescheduled: "🔁", cancelled: "❌", followup: "📌", status: "⭐" };
function renderAlerts(d) {
    $("alertWa").textContent = d.salon.whatsapp ? fmtPhone(d.salon.whatsapp) : "add your WhatsApp number in Salon settings";
    $("alertList").innerHTML = d.notifications.length ? d.notifications.map((n) => `
        <li class="item alert-item ${n.readAt ? "" : "unread"}">
            <div class="item-top"><strong><span class="alert-ico">${ALERT_ICON[n.type] || "🔔"}</span>${esc(n.title)}</strong><span class="muted small">${timeAgo(n.createdAt)}</span></div>
            <p>${esc(n.body)}</p>
            ${n.link ? `<div class="meta"><a href="${esc(n.link.split("?")[0])}" data-alert-link="${esc(n.link)}">Open</a></div>` : ""}
        </li>`).join("") : '<li class="empty">No alerts yet. New bookings will appear here.</li>';
    const wa = d.sms.filter((m) => m.audience === "owner");
    $("ownerWa").innerHTML = wa.length ? wa.slice(0, 40).reverse().map((m) => waBubble(m.body, `${timeAgo(m.createdAt)}${m.status === "simulated" ? " · demo" : ""}`).replace("wa-bubble", "wa-bubble in")).join("")
        : '<p class="muted small">WhatsApp alerts to you will appear here.</p>';
    $("ownerWa").scrollTop = $("ownerWa").scrollHeight;
}

$("alertList").addEventListener("click", (e) => {
    const a = e.target.closest("[data-alert-link]");
    if (!a) return;
    const date = new URLSearchParams(a.dataset.alertLink.split("?")[1] || "").get("date");
    if (date) { state.date = date; state.apptMode = "calendar"; load(); }
});

$("markRead").onclick = async () => {
    await api.send("POST", "/api/owner/notifications/read").catch(() => {});
    load();
};

// ---------- salon settings ----------
let editorMounted = false;
async function renderSalonSettings() {
    if (editorMounted) return;
    editorMounted = true;
    $("salonEditor").innerHTML = '<p class="muted">Loading…</p>';
    try {
        const r = await api.get("/api/owner/salon");
        SalonEditor.mount($("salonEditor"), { salon: r.salon, catalog: r.catalog, categories: r.categories, setup: false, onSaved: () => refreshSoon() });
    } catch (e) {
        editorMounted = false;
        $("salonEditor").innerHTML = `<p class="notice err">${esc(e.message)}</p>`;
    }
}

function renderOverview(d) {
    const s = d.stats;
    const h = new Date().getHours();
    $("greet").textContent = h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
    const greet = d.activeGreeting === "busy" ? "answering with the busy-hours greeting" : "answering with the after-hours greeting";
    $("receptionistState").textContent = `The AI receptionist is on and ${greet}. ${d.settings.calendarOnline ? "" : "The booking calendar is OFFLINE. "}${d.settings.staffAvailable ? "Staff can take transfers." : "Staff are busy, so it takes messages."} ${d.aiEngine === "gemini" ? `Conversations run on Google Gemini (${d.aiModel}).` : "Conversations use the built-in rules (add GEMINI_API_KEY to .env to use Gemini)."}`;
    $("sCalls").textContent = s.callsToday;
    $("sCallsSub").textContent = `${s.callsTotal} all time${s.transfersToday ? ` · ${s.transfersToday} transferred` : ""}`;
    $("sBooked").textContent = s.bookedToday;
    $("sBookedSub").textContent = `${s.onlineToday} booked online today · ${s.bookedTotal} by AI all time`;
    $("sToday").textContent = s.appointmentsToday;
    $("sChangedSub").textContent = s.changedToday ? `${s.changedToday} changed or cancelled by AI today` : "on the calendar";
    $("sFollow").textContent = s.followupsOpen;
    $("sFollowCard").classList.toggle("attention", s.followupsOpen > 0);

    const todays = d.appointments.filter((a) => a.date === d.today && a.status === "booked").sort((a, b) => a.start - b.start);
    const nm = nowMinutes();
    $("ovToday").innerHTML = todays.length ? todays.map((a) => `
        <li class="item" style="${a.start + a.duration < nm ? "opacity:.55" : ""}">
            <div class="item-top"><strong>${esc(a.timeText)} · ${esc(a.customerName)}</strong>${sourceBadge(a.source)}</div>
            <p>${esc(a.serviceName)} with ${esc(a.stylistName)} · until ${esc(a.endText)}</p>
            ${a.phone ? `<div class="meta"><a href="tel:${esc(a.phone)}">${esc(fmtPhone(a.phone))}</a>${a.notes ? `<span>${esc(a.notes)}</span>` : ""}</div>` : ""}
        </li>`).join("") : '<li class="empty">No appointments today.</li>';

    const open = d.followups.filter((f) => f.status === "open").slice(0, 3);
    $("ovFollow").innerHTML = open.length ? open.map(followItem).join("") : '<li class="empty">Nothing waiting. Nice.</li>';

    const recent = d.calls.filter((c) => c.status !== "active").slice(0, 3);
    $("ovSummaries").innerHTML = recent.length ? recent.map((c) => `
        <li class="item">
            <div class="item-top"><strong>${esc(c.callerName || fmtPhone(c.callerPhone))}</strong><span class="badge ${OUTCOME_BADGE[c.outcome] ?? ""}">${esc(c.outcome)}</span></div>
            <p>${esc(c.summary)}</p>
            <div class="meta"><span>${esc(CHANNEL[c.channel] || c.channel)} · ${timeAgo(c.startedAt)}</span><a href="#" data-open-call="${esc(c.id)}">Transcript</a></div>
        </li>`).join("") : '<li class="empty">No calls yet.</li>';
}

// ---------- appointments ----------
function renderAppointments(d) {
    $("apptCalendar").classList.toggle("hidden", state.apptMode !== "calendar");
    $("apptList").classList.toggle("hidden", state.apptMode !== "list");
    document.querySelectorAll("#apptMode .tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === state.apptMode));
    if (state.apptMode === "calendar") renderCalendar(d);
    else renderApptList(d);
}

function renderCalendar(d) {
    const box = $("calendar");
    const dayAppts = d.appointments.filter((a) => a.date === d.date && a.status === "booked");
    $("calTitle").textContent = `${d.dateText}${d.date === d.today ? " (today)" : ""}`;
    $("calSub").textContent = d.hours ? `Open ${hhmm(d.hours.open)} to ${hhmm(d.hours.close)} · ${dayAppts.length} appointment${dayAppts.length === 1 ? "" : "s"}` : "Closed";
    $("datePick").value = d.date;
    if (!d.hours) {
        box.innerHTML = '<div class="cal-closed">The salon is closed on this day.</div>';
        return;
    }
    const { open, close } = d.hours;
    const height = (close - open) * PX_PER_MIN;
    const cols = d.dayStylists;
    let hours = "";
    let lines = "";
    for (let m = Math.ceil(open / 60) * 60; m < close; m += 60) {
        hours += `<div class="cal-hour" style="top:${(m - open) * PX_PER_MIN}px">${hhmm(m)}</div>`;
        lines += `<div class="cal-hour" style="top:${(m - open) * PX_PER_MIN}px"></div>`;
    }
    let nowLine = "";
    if (d.date === d.today) {
        const nm = nowMinutes();
        if (nm > open && nm < close) nowLine = `<div class="cal-now" style="top:${(nm - open) * PX_PER_MIN}px" title="Now"></div>`;
    }
    const colHtml = cols.map((st) => {
        const appts = dayAppts.filter((a) => a.stylistId === st.id).map((a) => {
            const ai = a.source === "ai-receptionist";
            const fresh = state.fresh.has(a.id) && Date.now() - state.fresh.get(a.id) < 15000;
            const h = Math.max(a.duration * PX_PER_MIN - 2, 22);
            return `<div class="appt ${ai ? "ai" : ""} ${fresh ? "fresh" : ""}" data-appt="${esc(a.id)}" role="button" tabindex="0" style="top:${(a.start - open) * PX_PER_MIN}px;height:${h}px;cursor:pointer"
                title="${esc(`${a.customerName} · ${a.serviceName} · ${a.timeText}–${a.endText}${a.phone ? ` · ${fmtPhone(a.phone)}` : ""} · booked by ${(SOURCE[a.source] || [a.source])[0]}`)}">
                <b>${esc(a.timeText)} · ${esc(a.customerName)}</b>${esc(a.serviceName)}${ai ? " · AI" : a.source === "website" ? " · online" : ""}</div>`;
        }).join("");
        return `<div class="cal-col" style="height:${height}px">${lines}${appts}${nowLine}</div>`;
    }).join("");
    box.innerHTML = `
        <div class="cal" style="grid-template-columns: 62px repeat(${cols.length}, minmax(130px, 1fr))">
            <div class="cal-head">&nbsp;</div>
            ${cols.map((st) => `<div class="cal-head">${esc(st.name)}<small>${esc(st.title)}</small></div>`).join("")}
            <div class="cal-times" style="height:${height}px">${hours}</div>
            ${colHtml}
        </div>`;
}

function renderApptList(d) {
    const q = $("apptSearch").value.trim().toLowerCase();
    const range = $("apptRange").value;
    const status = $("apptStatus").value;
    const source = $("apptSource").value;
    let rows = d.appointments.filter((a) => {
        if (status && a.status !== status) return false;
        if (source && a.source !== source) return false;
        if (range === "upcoming" && a.date < d.today) return false;
        if (range === "today" && a.date !== d.today) return false;
        if (range === "past" && a.date >= d.today) return false;
        if (q && !`${a.customerName} ${a.phone} ${a.serviceName} ${a.stylistName}`.toLowerCase().includes(q)) return false;
        return true;
    });
    const asc = range === "upcoming" || range === "today";
    rows.sort((a, b) => (asc ? 1 : -1) * (a.date.localeCompare(b.date) || a.start - b.start));
    const total = rows.length;
    rows = rows.slice(0, 200);
    $("apptCount").textContent = `${total} appointment${total === 1 ? "" : "s"}${total > 200 ? " (showing 200)" : ""}`;
    const nm = nowMinutes();
    $("apptRows").innerHTML = rows.length ? rows.map((a) => {
        const future = a.date > d.today || (a.date === d.today && a.start > nm);
        const canEdit = a.status === "booked" && future;
        return `<tr>
            <td><b>${esc(fmtDateShort(a.date))}</b><span class="sub">${esc(a.timeText)} – ${esc(a.endText)}</span></td>
            <td><a href="#" class="text-link" data-customer="${esc(phoneKey(a.phone))}">${esc(a.customerName)}</a><span class="sub">${esc(fmtPhone(a.phone))}</span></td>
            <td>${esc(a.serviceName)}${a.notes ? `<span class="sub">${esc(a.notes)}</span>` : ""}</td>
            <td>${esc(a.stylistName)}</td>
            <td>${sourceBadge(a.source)}</td>
            <td><span class="badge ${a.status === "cancelled" ? "cancelled" : future ? "booked" : "past"}">${a.status === "cancelled" ? "cancelled" : future ? "booked" : "completed"}</span></td>
            <td>${canEdit ? `<div class="row-actions"><button class="btn" data-move="${esc(a.id)}">Move</button><button class="btn btn-danger" data-cancel="${esc(a.id)}">Cancel</button></div>` : ""}</td>
        </tr>`;
    }).join("") : '<tr><td colspan="7" class="empty">No appointments match.</td></tr>';
}

// ---------- appointment modal (new / move / cancel) ----------
const modal = { mode: "new", appt: null, slot: null, token: 0 };

function fillServiceSelect(selected) {
    $("mService").innerHTML = state.data.salon.services.map((s) => `<option value="${esc(s.id)}" ${s.id === selected ? "selected" : ""}>${esc(s.name)} (${s.duration} min)</option>`).join("");
}
function fillStylistSelect(serviceId, selected) {
    const able = state.data.salon.stylists.filter((st) => st.services.includes(serviceId));
    $("mStylist").innerHTML = `<option value="">Any ${esc(state.data.salon.staffWord || "stylist")}</option>` +
        able.map((st) => `<option value="${esc(st.id)}" ${st.id === selected ? "selected" : ""}>${esc(st.name)}</option>`).join("");
}

function openNewAppt(prefill = {}) {
    modal.mode = "new";
    modal.appt = null;
    const f = $("apptForm");
    f.reset();
    $("modalTitle").textContent = "New appointment";
    $("customerFields").classList.remove("hidden");
    $("notesField").classList.remove("hidden");
    $("mService").disabled = false;
    $("modalCancelAppt").classList.add("hidden");
    f.customerName.value = prefill.name || "";
    f.phone.value = prefill.phone ? fmtPhone(prefill.phone) : "";
    fillServiceSelect(prefill.serviceId || state.data.salon.services[0].id);
    fillStylistSelect($("mService").value, "");
    $("mDate").min = state.data.today;
    $("mDate").value = state.date >= state.data.today ? state.date : state.data.today;
    $("modalSave").textContent = "Book appointment";
    $("modalMsg").className = "form-msg";
    $("apptModal").showModal();
    loadModalSlots();
}

function openMoveAppt(id) {
    const a = state.data.appointments.find((x) => x.id === id);
    if (!a) return;
    modal.mode = "move";
    modal.appt = a;
    const f = $("apptForm");
    f.reset();
    $("modalTitle").textContent = `${a.customerName} · ${a.serviceName}`;
    $("customerFields").classList.add("hidden");
    $("notesField").classList.add("hidden");
    fillServiceSelect(a.serviceId);
    $("mService").disabled = true;
    fillStylistSelect(a.serviceId, a.stylistId);
    $("mDate").min = state.data.today;
    $("mDate").value = a.date;
    const future = a.date > state.data.today || (a.date === state.data.today && a.start > nowMinutes());
    $("modalCancelAppt").classList.toggle("hidden", !(a.status === "booked" && future));
    $("modalSave").textContent = "Move appointment";
    $("modalMsg").className = "form-msg";
    $("modalMsg").textContent = "";
    if (a.status === "booked" && future) {
        $("modalMsg").className = "form-msg ok";
        $("modalMsg").textContent = `Currently ${a.dateText} at ${a.timeText} with ${a.stylistName}${a.phone ? ` · ${fmtPhone(a.phone)}` : ""}. Pick a new time to move it.`;
    } else {
        $("modalMsg").className = "form-msg err";
        $("modalMsg").textContent = a.status === "cancelled" ? "This appointment was cancelled." : "This appointment has already happened.";
    }
    $("apptModal").showModal();
    loadModalSlots();
}

async function loadModalSlots() {
    modal.slot = null;
    $("modalSave").disabled = true;
    const box = $("mSlots");
    const date = $("mDate").value;
    if (!date) { box.innerHTML = '<span class="muted small">Choose a date.</span>'; return; }
    if (modal.mode === "move" && $("modalCancelAppt").classList.contains("hidden")) { box.innerHTML = ""; return; }
    const token = ++modal.token;
    box.innerHTML = '<span class="muted small">Checking the calendar…</span>';
    const q = new URLSearchParams({ serviceId: $("mService").value, date });
    if ($("mStylist").value) q.set("stylistId", $("mStylist").value);
    if (modal.appt) q.set("excludeId", modal.appt.id);
    try {
        const r = await api.get(`/api/owner/availability?${q}`);
        if (token !== modal.token) return;
        if (!r.calendarOnline) { box.innerHTML = '<span class="notice err">The booking calendar is offline (see Receptionist settings).</span>'; return; }
        if (!r.slots.length) {
            box.innerHTML = `<span class="muted small">${r.closed ? "Closed that day." : "No open times that day."}${r.next ? ` Next opening: <a href="#" class="text-link" data-mjump="${esc(r.next.date)}">${esc(r.next.dateText)}</a>` : ""}</span>`;
            return;
        }
        const multi = !$("mStylist").value;
        box.innerHTML = r.slots.map((s) => `<button type="button" class="slot" data-mslot="${esc(s.stylistId)}|${s.start}">${esc(s.timeText)}${multi ? ` · ${esc(s.stylistName)}` : ""}</button>`).join("");
    } catch (e) {
        box.innerHTML = `<span class="notice err">${esc(e.message)}</span>`;
    }
}

$("mService").onchange = () => { fillStylistSelect($("mService").value, $("mStylist").value); loadModalSlots(); };
$("mStylist").onchange = loadModalSlots;
$("mDate").onchange = loadModalSlots;
$("modalCancel").onclick = () => $("apptModal").close();
$("mSlots").addEventListener("click", (e) => {
    const jump = e.target.closest("[data-mjump]");
    if (jump) { e.preventDefault(); $("mDate").value = jump.dataset.mjump; loadModalSlots(); return; }
    const b = e.target.closest("[data-mslot]");
    if (!b) return;
    const [stylistId, start] = b.dataset.mslot.split("|");
    modal.slot = { stylistId, start: Number(start) };
    $("mSlots").querySelectorAll(".slot").forEach((x) => x.classList.toggle("selected", x === b));
    $("modalSave").disabled = false;
});

$("apptForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = $("apptForm");
    const msg = $("modalMsg");
    if (!modal.slot) return;
    $("modalSave").disabled = true;
    try {
        let a;
        if (modal.mode === "new") {
            if (f.customerName.value.trim().length < 2) throw new Error("Please enter the customer's name.");
            a = await api.send("POST", "/api/owner/appointments", {
                customerName: f.customerName.value, phone: f.phone.value, serviceId: $("mService").value,
                stylistId: modal.slot.stylistId, date: $("mDate").value, start: modal.slot.start,
                notes: f.notes.value, notify: f.notify.checked,
            });
            toast("Appointment booked", `${a.customerName}: ${a.serviceName} with ${a.stylistName}, ${fmtDateShort(a.date)} at ${a.timeText}`);
        } else {
            a = await api.send("PATCH", `/api/owner/appointments/${modal.appt.id}`, {
                stylistId: modal.slot.stylistId, date: $("mDate").value, start: modal.slot.start, notify: f.notify.checked,
            });
        }
        state.fresh.set(a.id, Date.now());
        state.date = a.date;
        $("apptModal").close();
        await load();
    } catch (err) {
        msg.className = "form-msg err";
        msg.textContent = err.message;
        $("modalSave").disabled = false;
        if (/taken/i.test(err.message)) loadModalSlots();
    }
});

async function cancelAppt(id, notify) {
    const a = state.data.appointments.find((x) => x.id === id);
    if (!a) return;
    if (!confirm(`Cancel ${a.customerName}'s ${a.serviceName} on ${a.dateText} at ${a.timeText}?${notify && a.phone ? "\n\nThey'll get a text saying it's cancelled." : ""}`)) return;
    try {
        await api.send("POST", `/api/owner/appointments/${id}/cancel`, { notify });
        $("apptModal").close();
        await load();
    } catch (e) {
        toast("Couldn't cancel", e.message);
    }
}
$("modalCancelAppt").onclick = () => cancelAppt(modal.appt.id, $("apptForm").notify.checked);

// ---------- calls ----------
function filteredCalls(d) {
    const q = $("callSearch").value.trim().toLowerCase();
    const ch = $("callChannel").value;
    const out = $("callOutcome").value;
    return d.calls.filter((c) =>
        (!ch || c.channel === ch) &&
        (!out || c.outcome === out) &&
        (!q || `${c.callerName || ""} ${c.callerPhone || ""} ${c.summary}`.toLowerCase().includes(q)));
}

function renderCalls(d) {
    const rows = filteredCalls(d);
    $("callCount").textContent = `${rows.length} conversation${rows.length === 1 ? "" : "s"}${rows.length > 150 ? " (showing the latest 150)" : ""}`;
    $("callRows").innerHTML = rows.length ? rows.slice(0, 150).map((c) => `
        <tr class="clickable ${c.id === state.selectedCall ? "selected" : ""}" data-call="${esc(c.id)}">
            <td><b>${esc(dateTime(c.startedAt))}</b><span class="sub">${timeAgo(c.startedAt)}</span></td>
            <td>${esc(c.callerName || "Unknown caller")}<span class="sub">${esc(fmtPhone(c.callerPhone))}</span></td>
            <td><span class="badge ${c.channel === "chat" ? "chat" : "phone"}">${esc(CHANNEL[c.channel] || c.channel)}</span></td>
            <td>${c.status === "active" ? "live" : fmtDur(c.duration)}</td>
            <td><span class="badge ${OUTCOME_BADGE[c.status === "active" ? "in progress" : c.outcome] ?? ""}">${esc(c.status === "active" ? "on the line" : c.outcome)}</span></td>
        </tr>`).join("") : '<tr><td colspan="5" class="empty">No calls match.</td></tr>';
    renderCallDetail(d);
}

function renderCallDetail(d) {
    const c = d.calls.find((x) => x.id === state.selectedCall);
    const box = $("callDetail");
    if (!c) { box.innerHTML = '<div class="detail-empty">Select a call to see its summary and transcript.</div>'; return; }
    box.innerHTML = `
        <div class="panel-head" style="margin-bottom:4px"><h2>${esc(c.callerName || "Unknown caller")}</h2><span class="badge ${OUTCOME_BADGE[c.outcome] ?? ""}">${esc(c.status === "active" ? "on the line" : c.outcome)}</span></div>
        <dl class="kv">
            <dt>Number</dt><dd>${c.callerPhone ? `<a class="text-link" href="#" data-customer="${esc(phoneKey(c.callerPhone))}">${esc(fmtPhone(c.callerPhone))}</a>` : "No caller ID"}</dd>
            <dt>When</dt><dd>${esc(dateTime(c.startedAt))}</dd>
            <dt>Channel</dt><dd>${esc(CHANNEL[c.channel] || c.channel)}${c.greetingMode && c.channel !== "chat" ? ` · ${c.greetingMode === "busy" ? "busy-hours greeting" : "after-hours greeting"}` : ""}</dd>
            <dt>Length</dt><dd>${c.status === "active" ? "in progress" : fmtDur(c.duration)}</dd>
        </dl>
        <div class="item summary-card-ai" style="background:#fdfaf4">
            <div class="ai-label">AI summary</div>
            <p class="summary-text" style="margin:4px 0">${esc(c.summary || "Call in progress…")}</p>
            ${c.actions && c.actions.length ? `<ul class="action-list">${c.actions.map((x) => `<li>${esc(x.text)}</li>`).join("")}</ul>` : ""}
        </div>
        <h3 style="margin-top:16px">Transcript</h3>
        <div class="mini-transcript" style="max-height:420px;overflow-y:auto">
            ${c.transcript.map((t) => `<div class="${t.from}"><b>${t.from === "ai" ? "AI" : "Caller"}</b>${esc(t.text)}</div>`).join("")}
        </div>`;
}

// ---------- AI call summaries ----------
function renderSummaries(d) {
    const f = state.sumFilter;
    const acted = ["booked", "rescheduled", "cancelled", "transferred"];
    const list = d.calls.filter((c) => c.status !== "active" && (
        !f || (f === "action" ? acted.includes(c.outcome) : c.outcome === f)));
    const shown = list.slice(0, state.sumLimit);
    $("summaryList").innerHTML = shown.length ? shown.map((c) => `
        <article class="panel summary-card-ai">
            <div class="item-top">
                <div><span class="ai-label">AI summary</span> <span class="muted small">· ${esc(dateTime(c.startedAt))} · ${esc(CHANNEL[c.channel] || c.channel)} · ${fmtDur(c.duration)}</span></div>
                <span class="badge ${OUTCOME_BADGE[c.outcome] ?? ""}">${esc(c.outcome)}</span>
            </div>
            <h3 style="margin-top:6px">${esc(c.callerName || "Unknown caller")} <span class="muted small" style="font-family:'DM Sans',sans-serif;font-weight:400">${esc(c.callerPhone ? fmtPhone(c.callerPhone) : "")}</span></h3>
            <p class="summary-text">${esc(c.summary)}</p>
            ${c.actions && c.actions.length ? `<ul class="action-list">${c.actions.map((x) => `<li>${esc(x.text)}</li>`).join("")}</ul>` : ""}
            <div class="item"><div class="meta" style="gap:16px">
                <a href="#" data-open-call="${esc(c.id)}">Read transcript</a>
                ${c.callerPhone ? `<a href="#" data-customer="${esc(phoneKey(c.callerPhone))}">Customer profile</a>` : ""}
            </div></div>
        </article>`).join("") : '<div class="panel empty">No summaries match.</div>';
    $("moreSummaries").classList.toggle("hidden", list.length <= state.sumLimit);
}

// ---------- customers ----------
function renderCustomers(d) {
    const q = $("custSearch").value.trim().toLowerCase();
    const sort = $("custSort").value;
    let rows = d.customers.filter((c) => !q || `${c.name} ${c.phone}`.toLowerCase().includes(q));
    const by = {
        recent: (a, b) => (b.lastCall || b.lastVisit || b.firstSeen || "").localeCompare(a.lastCall || a.lastVisit || a.firstSeen || ""),
        visits: (a, b) => b.visits - a.visits,
        spend: (a, b) => b.spend - a.spend,
        name: (a, b) => a.name.localeCompare(b.name),
    };
    rows = [...rows].sort(by[sort]);
    $("custCount").textContent = `${rows.length} customer${rows.length === 1 ? "" : "s"}`;
    $("custRows").innerHTML = rows.length ? rows.map((c) => `
        <tr class="clickable ${c.phone === state.selectedCustomer ? "selected" : ""}" data-customer-row="${esc(c.phone)}">
            <td><b>${esc(c.name)}</b><span class="sub">${esc(fmtPhone(c.phone))}${c.openFollowups ? ` · <span style="color:#b0731a">${c.openFollowups} open request</span>` : ""}</span></td>
            <td>${c.visits}</td>
            <td>${c.nextVisit ? `${esc(fmtDateShort(c.nextVisit.date))}<span class="sub">${esc(c.nextVisit.serviceName)}</span>` : '<span class="muted">–</span>'}</td>
            <td>${c.lastVisit ? esc(fmtDateShort(c.lastVisit)) : '<span class="muted">–</span>'}</td>
            <td>${c.spend ? money(c.spend) : '<span class="muted">–</span>'}</td>
        </tr>`).join("") : '<tr><td colspan="5" class="empty">No customers match.</td></tr>';
    renderCustomerDetail(d);
}

function renderCustomerDetail(d) {
    const box = $("custDetail");
    const c = d.customers.find((x) => x.phone === state.selectedCustomer);
    if (!c) { box.innerHTML = '<div class="detail-empty">Select a customer to see their visits, calls and requests.</div>'; return; }
    const appts = d.appointments.filter((a) => phoneKey(a.phone) === c.phone).sort((a, b) => b.date.localeCompare(a.date) || b.start - a.start);
    const calls = d.calls.filter((x) => phoneKey(x.callerPhone) === c.phone);
    const fups = d.followups.filter((f) => phoneKey(f.phone) === c.phone);
    const sources = Object.entries(c.sources).map(([k, n]) => `${(SOURCE[k] || [k])[0]} ${n}`).join(" · ");
    box.innerHTML = `
        <div class="panel-head" style="margin-bottom:0">
            <h2>${esc(c.name)}</h2>
            <button class="btn btn-gold" data-book-for="${esc(c.phone)}">Book for ${esc(c.name.split(" ")[0])}</button>
        </div>
        <dl class="kv">
            <dt>Mobile</dt><dd><a class="text-link" href="tel:${esc(c.phone)}">${esc(fmtPhone(c.phone))}</a></dd>
            <dt>Customer since</dt><dd>${c.firstSeen ? esc(new Date(c.firstSeen).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })) : "–"}</dd>
            <dt>Visits</dt><dd>${c.visits} completed · ${c.upcoming} upcoming · ${c.cancelled} cancelled</dd>
            <dt>Est. spend</dt><dd>${money(c.spend)}</dd>
            <dt>Usually books</dt><dd>${esc(c.favoriteService || "–")}${c.favoriteStylist ? ` with ${esc(c.favoriteStylist)}` : ""}</dd>
            <dt>Booked via</dt><dd>${esc(sources || "–")}</dd>
            <dt>Calls &amp; chats</dt><dd>${c.calls}${c.lastCall ? ` · last ${timeAgo(c.lastCall)}` : ""}</dd>
        </dl>
        ${fups.length ? `<h3>Requests</h3><ul class="list" style="margin:8px 0 16px">${fups.map(followItem).join("")}</ul>` : ""}
        <h3>Appointments</h3>
        <ul class="list" style="margin:8px 0 16px;max-height:300px">${appts.length ? appts.map((a) => {
            const future = a.date >= d.today;
            return `<li class="item"><div class="item-top"><strong>${esc(fmtDateShort(a.date))} · ${esc(a.timeText)}</strong>
                <span class="badge ${a.status === "cancelled" ? "cancelled" : future ? "booked" : "past"}">${a.status === "cancelled" ? "cancelled" : future ? "upcoming" : "completed"}</span></div>
                <p>${esc(a.serviceName)} with ${esc(a.stylistName)} · booked by ${esc((SOURCE[a.source] || [a.source])[0])}</p>
                ${a.status === "booked" && future ? `<div class="meta"><a href="#" data-move="${esc(a.id)}">Move</a><a href="#" data-cancel="${esc(a.id)}">Cancel</a></div>` : ""}</li>`;
        }).join("") : '<li class="empty">No appointments.</li>'}</ul>
        <h3>Calls &amp; chats</h3>
        <ul class="list" style="margin-top:8px;max-height:260px">${calls.length ? calls.map((x) => `
            <li class="item"><div class="item-top"><strong>${esc(dateTime(x.startedAt))}</strong><span class="badge ${OUTCOME_BADGE[x.outcome] ?? ""}">${esc(x.outcome)}</span></div>
            <p>${esc(x.summary)}</p><div class="meta"><span>${esc(CHANNEL[x.channel] || x.channel)}</span><a href="#" data-open-call="${esc(x.id)}">Transcript</a></div></li>`).join("") : '<li class="empty">No calls.</li>'}</ul>`;
}

// ---------- follow-ups ----------
function followItem(f) {
    const email = f.details && f.details.email;
    return `
        <li class="item ${f.status}">
            <div class="item-top">
                <strong>${esc(f.title)}</strong>
                <span class="badge ${f.status === "open" ? "open" : "done"}">${esc(FOLLOW_LABEL[f.type] || f.type)}</span>
            </div>
            <p>${esc(f.summary)}</p>
            <div class="meta">
                <span>${esc(f.callerName || "Unknown caller")}</span>
                ${f.phone ? `<a href="tel:${esc(f.phone)}">${esc(fmtPhone(f.phone))}</a>` : ""}
                ${email ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : ""}
                <span>${timeAgo(f.createdAt)}</span>
                ${f.callId ? `<a href="#" data-open-call="${esc(f.callId)}">Call transcript</a>` : ""}
                <button class="btn" data-follow="${esc(f.id)}" data-status="${f.status === "open" ? "done" : "open"}" style="margin-left:auto">${f.status === "open" ? "Mark done" : "Reopen"}</button>
            </div>
        </li>`;
}

function renderFollowups(d) {
    const sel = $("followType");
    const types = [...new Set(d.followups.map((f) => f.type))];
    const cur = sel.value;
    sel.innerHTML = '<option value="">All types</option>' + types.map((t) => `<option value="${esc(t)}">${esc(FOLLOW_LABEL[t] || t)}</option>`).join("");
    sel.value = types.includes(cur) ? cur : "";
    document.querySelectorAll("#followTabs .tab").forEach((t) => {
        const n = d.followups.filter((f) => f.status === t.dataset.tab).length;
        t.textContent = `${t.dataset.tab === "open" ? "Open" : "Done"} (${n})`;
        t.classList.toggle("active", t.dataset.tab === state.followTab);
    });
    const items = d.followups.filter((f) => f.status === state.followTab && (!sel.value || f.type === sel.value));
    $("followups").innerHTML = items.length ? items.map(followItem).join("")
        : `<li class="empty">${state.followTab === "open" ? "Nothing waiting. The AI adds requests here when a person is needed." : "No completed follow-ups yet."}</li>`;
}

// ---------- analytics ----------
function renderAnalytics(d) {
    const N = state.rangeDays;
    document.querySelectorAll("#rangeTabs .tab").forEach((t) => t.classList.toggle("active", Number(t.dataset.days) === N));
    const from = shiftDate(d.today, -(N - 1));
    const days = Array.from({ length: N }, (_, i) => shiftDate(from, i));
    const callsById = new Map(d.calls.map((c) => [c.id, c]));

    const made = d.appointments.filter((a) => { const day = localYmd(a.createdAt); return day >= from && day <= d.today; });
    const kept = made.filter((a) => a.status === "booked");
    const byAi = made.filter((a) => a.source === "ai-receptionist");
    const calls = d.calls.filter((c) => { const day = localYmd(c.startedAt); return day >= from && day <= d.today; });
    const callsBooked = calls.filter((c) => c.outcome === "booked").length;
    const visits = d.appointments.filter((a) => a.status === "booked" && a.date >= from && a.date < d.today);
    const revenue = visits.reduce((s, a) => s + priceOf(a), 0);
    const pct = (n, of) => (of ? Math.round((n / of) * 100) : 0);

    $("kpis").innerHTML = [
        ["Bookings made", made.length, `${made.length - kept.length} since cancelled`],
        ["Booked by AI receptionist", `${pct(byAi.length, made.length)}%`, `${byAi.length} booked with no one on the phone`],
        ["Calls & chats answered", calls.length, `${pct(callsBooked, calls.length)}% ended in a booking`],
        ["Est. revenue from visits", money(revenue), `${visits.length} completed visits, at starting prices`],
    ].map(([label, value, sub]) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(String(value))}</div><div class="sub">${esc(sub)}</div></div>`).join("");

    // Bookings made per day, stacked by who took the booking.
    const perDay = days.map((day) => {
        const row = { day };
        SERIES.forEach((s) => (row[s.key] = 0));
        made.filter((a) => localYmd(a.createdAt) === day).forEach((a) => row[seriesOf(a, callsById)]++);
        row.total = SERIES.reduce((n, s) => n + row[s.key], 0);
        return row;
    });
    const max = Math.max(1, ...perDay.map((r) => r.total));
    const step = N > 14 ? 3 : 1;
    $("dailyLegend").innerHTML = SERIES.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("");
    $("dailyChart").innerHTML = `
        <div class="cols">${perDay.map((r) => `
            <div class="col" data-tipday="${esc(r.day)}" tabindex="0" aria-label="${esc(fmtDateShort(r.day))}: ${r.total} bookings">
                ${N <= 14 && r.total ? `<div class="small" style="text-align:center;font-weight:700;font-variant-numeric:tabular-nums">${r.total}</div>` : ""}
                <div class="stack" style="height:${(r.total / max) * 140}px">
                    ${SERIES.filter((s) => r[s.key]).map((s) => `<div class="seg" style="height:${(r[s.key] / r.total) * 100}%;background:${s.color}"></div>`).join("")}
                </div>
            </div>`).join("")}</div>
        <div class="col-labels">${perDay.map((r, i) => `<span>${i % step === 0 ? esc(new Date(r.day + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" })) : ""}</span>`).join("")}</div>`;
    state.perDay = perDay;
    $("dailyTable").innerHTML = `<table class="table"><thead><tr><th>Day</th>${SERIES.map((s) => `<th>${esc(s.label)}</th>`).join("")}<th>Total</th></tr></thead>
        <tbody>${perDay.map((r) => `<tr><td>${esc(fmtDateShort(r.day))}</td>${SERIES.map((s) => `<td>${r[s.key]}</td>`).join("")}<td><b>${r.total}</b></td></tr>`).join("")}</tbody></table>`;
    $("dailyChart").classList.toggle("hidden", state.showDailyTable);
    $("dailyLegend").classList.toggle("hidden", state.showDailyTable);
    $("dailyTable").classList.toggle("hidden", !state.showDailyTable);
    $("dailyTableBtn").textContent = state.showDailyTable ? "Show as chart" : "Show as table";

    const count = (list, keyFn) => {
        const m = new Map();
        list.forEach((x) => { const k = keyFn(x); m.set(k, (m.get(k) || 0) + 1); });
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    };
    const bars = (el, entries, unit) => {
        const top = Math.max(1, ...entries.map((e) => e[1]));
        $(el).innerHTML = entries.length ? entries.map(([label, n]) => `
            <div class="bar-row" data-tip="${esc(label)}: ${n} ${unit}${n === 1 ? "" : "s"}">
                <span>${esc(label)}</span>
                <div class="track"><div class="fill" style="width:${(n / top) * 100}%"></div></div>
                <span class="num">${n}</span>
            </div>`).join("") : '<p class="empty">No data in this period.</p>';
    };
    bars("bySvc", count(kept, (a) => a.serviceName), "booking");
    bars("bySty", count(kept, (a) => a.stylistName), "booking");
    bars("byOutcome", count(calls, (c) => c.outcome.charAt(0).toUpperCase() + c.outcome.slice(1)), "conversation");
    const DOW = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const inPeriod = d.appointments.filter((a) => a.status === "booked" && a.date >= from && a.date <= d.today);
    const dowCounts = new Map(DOW.map((x) => [x, 0]));
    inPeriod.forEach((a) => { const k = new Date(a.date + "T12:00").toLocaleDateString("en-US", { weekday: "long" }); dowCounts.set(k, dowCounts.get(k) + 1); });
    bars("byDow", [...dowCounts.entries()].filter(([k, n]) => n || k !== "Sunday"), "appointment");
}

// Hover/focus tooltip for the analytics charts.
const tip = $("chartTip");
function showTip(target, x, y) {
    const day = target.closest("[data-tipday]");
    const bar = target.closest("[data-tip]");
    tip.textContent = "";
    if (day && state.perDay) {
        const r = state.perDay.find((p) => p.day === day.dataset.tipday);
        const head = document.createElement("div");
        head.style.cssText = "font-weight:700;margin-bottom:4px";
        head.textContent = `${fmtDateShort(r.day)} · ${r.total} booking${r.total === 1 ? "" : "s"}`;
        tip.appendChild(head);
        SERIES.forEach((s) => {
            const row = document.createElement("div");
            row.style.cssText = "display:flex;align-items:center;gap:8px";
            const key = document.createElement("span");
            key.style.cssText = `width:12px;height:2px;background:${s.color};display:inline-block`;
            const val = document.createElement("b");
            val.textContent = r[s.key];
            const name = document.createElement("span");
            name.style.opacity = ".8";
            name.textContent = s.label;
            row.append(key, val, name);
            tip.appendChild(row);
        });
    } else if (bar) {
        tip.textContent = bar.dataset.tip;
    } else {
        tip.style.display = "none";
        return;
    }
    tip.style.display = "block";
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(x + 14, window.innerWidth - w - 8)}px`;
    tip.style.top = `${y + 14}px`;
}
document.addEventListener("pointermove", (e) => {
    if (state.view !== "analytics") return;
    showTip(e.target, e.clientX, e.clientY);
});
document.addEventListener("focusin", (e) => {
    if (state.view !== "analytics" || !e.target.closest("[data-tipday]")) return;
    const r = e.target.getBoundingClientRect();
    showTip(e.target, r.left, r.top - 10);
});
document.addEventListener("focusout", () => (tip.style.display = "none"));

// ---------- settings ----------
function renderSettings(d) {
    $("greetingMode").value = d.settings.greetingMode;
    $("staffAvailable").checked = d.settings.staffAvailable;
    $("calendarOnline").checked = d.settings.calendarOnline;
    $("smsSub").textContent = d.smsProvider === "whatsapp"
        ? "Confirmations to customers and alerts to you, sent with the WhatsApp Cloud API."
        : "Confirmations to customers and alerts to you (simulated: add WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to .env to send real WhatsApp messages).";
    $("sms").innerHTML = d.sms.length ? d.sms.map((m) => `
        <li class="item">
            <div class="item-top"><strong>${m.audience === "owner" ? "Alert to you" : "To"} ${esc(fmtPhone(m.to))}</strong><span><span class="badge">${m.channel === "whatsapp" ? "WhatsApp" : "SMS"}</span> <span class="badge ${esc(m.status)}">${esc(m.status)}</span></span></div>
            <p>${esc(m.body)}</p>
            <div class="meta"><span>${timeAgo(m.createdAt)}</span>${m.error ? `<span>${esc(m.error)}</span>` : ""}</div>
        </li>`).join("") : '<li class="empty">No texts sent yet.</li>';
}

// ---------- loading ----------
async function load() {
    const d = await api.get(`/api/owner/dashboard${state.date ? `?date=${state.date}` : ""}`);
    state.data = d;
    state.date = d.date;
    renderView();
}

let pending = null;
function refreshSoon() {
    clearTimeout(pending);
    pending = setTimeout(() => load().catch(console.error), 250);
}

// ---------- events ----------
$("prevDay").onclick = () => { state.date = shiftDate(state.date, -1); load(); };
$("nextDay").onclick = () => { state.date = shiftDate(state.date, 1); load(); };
$("todayBtn").onclick = () => { state.date = state.data.today; load(); };
$("datePick").onchange = (e) => { if (e.target.value) { state.date = e.target.value; load(); } };
$("newApptBtn").onclick = () => openNewAppt();

document.querySelectorAll("#apptMode .tab").forEach((t) => (t.onclick = () => { state.apptMode = t.dataset.mode; renderView(); }));
["apptSearch", "apptRange", "apptStatus", "apptSource"].forEach((id) => $(id).addEventListener("input", () => renderApptList(state.data)));
["callSearch", "callChannel", "callOutcome"].forEach((id) => $(id).addEventListener("input", () => renderCalls(state.data)));
["custSearch", "custSort"].forEach((id) => $(id).addEventListener("input", () => renderCustomers(state.data)));
$("followType").addEventListener("input", () => renderFollowups(state.data));
document.querySelectorAll("#followTabs .tab").forEach((t) => (t.onclick = () => { state.followTab = t.dataset.tab; renderFollowups(state.data); }));
document.querySelectorAll("#sumFilter .tab").forEach((t) => (t.onclick = () => {
    document.querySelectorAll("#sumFilter .tab").forEach((x) => x.classList.toggle("active", x === t));
    state.sumFilter = t.dataset.f;
    state.sumLimit = 20;
    renderSummaries(state.data);
}));
$("moreSummaries").onclick = () => { state.sumLimit += 20; renderSummaries(state.data); };
document.querySelectorAll("#rangeTabs .tab").forEach((t) => (t.onclick = () => { state.rangeDays = Number(t.dataset.days); renderAnalytics(state.data); }));
$("dailyTableBtn").onclick = () => { state.showDailyTable = !state.showDailyTable; renderAnalytics(state.data); };

document.addEventListener("click", async (e) => {
    const t = e.target;
    const follow = t.closest("[data-follow]");
    if (follow) {
        follow.disabled = true;
        await api.send("PATCH", `/api/owner/followups/${follow.dataset.follow}`, { status: follow.dataset.status }).catch((err) => toast("Couldn't update", err.message));
        return refreshSoon();
    }
    const appt = t.closest("[data-appt]");
    if (appt) return openMoveAppt(appt.dataset.appt);
    const move = t.closest("[data-move]");
    if (move) { e.preventDefault(); return openMoveAppt(move.dataset.move); }
    const cancel = t.closest("[data-cancel]");
    if (cancel) { e.preventDefault(); return cancelAppt(cancel.dataset.cancel, true); }
    const callRow = t.closest("[data-call]");
    if (callRow) { state.selectedCall = callRow.dataset.call; return renderCalls(state.data); }
    const openCall = t.closest("[data-open-call]");
    if (openCall) {
        e.preventDefault();
        state.selectedCall = openCall.dataset.openCall;
        ["callSearch", "callChannel", "callOutcome"].forEach((id) => ($(id).value = ""));
        location.hash = "#calls";
        if (state.view === "calls") renderCalls(state.data);
        return;
    }
    const custRow = t.closest("[data-customer-row]");
    if (custRow) { state.selectedCustomer = custRow.dataset.customerRow; return renderCustomers(state.data); }
    const cust = t.closest("[data-customer]");
    if (cust) {
        e.preventDefault();
        state.selectedCustomer = cust.dataset.customer;
        $("custSearch").value = "";
        location.hash = "#customers";
        if (state.view === "customers") renderCustomers(state.data);
        return;
    }
    const bookFor = t.closest("[data-book-for]");
    if (bookFor) {
        const c = state.data.customers.find((x) => x.phone === bookFor.dataset.bookFor);
        const fav = c && state.data.salon.services.find((s) => s.name === c.favoriteService);
        return openNewAppt({ name: c ? c.name : "", phone: c ? c.phone : "", serviceId: fav ? fav.id : state.data.salon.services[0].id });
    }
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.closest && e.target.closest("[data-appt]")) openMoveAppt(e.target.closest("[data-appt]").dataset.appt);
});

$("greetingMode").onchange = (e) => api.send("PATCH", "/api/owner/settings", { greetingMode: e.target.value });
$("staffAvailable").onchange = (e) => api.send("PATCH", "/api/owner/settings", { staffAvailable: e.target.checked });
$("calendarOnline").onchange = (e) => api.send("PATCH", "/api/owner/settings", { calendarOnline: e.target.checked });
async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    location.href = "/dashboard/";
}
$("logoutBtn").onclick = logout;
document.querySelectorAll("[data-logout]").forEach((b) => (b.onclick = logout));

function startDashboard(email) {
    $("loginScreen").classList.add("hidden");
    $("app").classList.remove("hidden");
    document.body.classList.add("owner-body");
    $("ownerEmail").textContent = email || "";

    const es = subscribe((evt) => {
        const a = evt.data || {};
        if (evt.type === "appointment.created" && a.source !== "staff") {
            state.fresh.set(a.id, Date.now());
            toast(a.source === "website" ? "New online booking" : "New booking by AI", `${a.customerName}: ${a.serviceName} with ${a.stylistName}, ${fmtDateShort(a.date)} at ${a.timeText}`, {
                label: "Show on calendar",
                onClick: () => { state.date = a.date; state.apptMode = "calendar"; location.hash = "#appointments"; load(); },
            });
        } else if (evt.type === "appointment.rescheduled" && a.history && a.history[a.history.length - 1].by !== "owner") {
            state.fresh.set(a.id, Date.now());
            toast("Appointment moved", `${a.customerName}: now ${fmtDateShort(a.date)} at ${a.timeText}`);
        } else if (evt.type === "appointment.cancelled" && a.history && a.history[a.history.length - 1].by !== "owner") {
            toast("Appointment cancelled", `${a.customerName}: ${a.serviceName}, ${fmtDateShort(a.date)}`);
        } else if (evt.type === "followup.created") {
            toast("Needs follow-up", a.title);
        } else if (evt.type === "salon.status") {
            toast(a.status === "approved" ? "Your salon is live! 🎉" : "Your salon's status changed", a.status === "approved" ? "Customers can now find and book you." : a.note || "");
        } else if (evt.type === "reset") {
            location.reload();
            return;
        }
        refreshSoon();
    });
    es.onerror = () => { $("liveBadge").textContent = "Reconnecting"; };
    es.onopen = () => { $("liveBadge").textContent = "Live"; };

    showView(location.hash.slice(1) || "overview");
    load().catch((e) => {
        $("receptionistState").textContent = `Could not load the dashboard (${e.message}). Is the server running?`;
    });
}

// ---------- login & where to go ----------
function route(me) {
    $("loginScreen").classList.add("hidden");
    if (me.user.role === "admin") return SiteAdmin.start(me.user);
    if (me.user.role !== "owner") {
        location.href = "/account.html";
        return;
    }
    if (!me.salon) return showSetup(me.user);
    startDashboard(me.user.email);
}

async function showSetup(user) {
    document.body.classList.add("owner-body");
    $("setupScreen").classList.remove("hidden");
    document.querySelectorAll(".setup-email").forEach((el) => (el.textContent = user.email));
    const r = await api.get("/api/owner/salon");
    SalonEditor.mount($("setupEditor"), { salon: null, catalog: r.catalog, categories: r.categories, setup: true, ownerName: user.name.split(" ")[0] });
    const wa = document.querySelector('#setupEditor [name="whatsapp"]');
    if (wa && !wa.value) wa.value = fmtPhone(user.phone);
    $("setupSubmit").onclick = async () => {
        const msg = $("setupMsg");
        msg.className = "form-msg";
        $("setupSubmit").disabled = true;
        try {
            await api.send("POST", "/api/owner/salon", SalonEditor.setupPayload());
            location.hash = "#overview";
            location.reload();
        } catch (err) {
            msg.className = "form-msg err";
            msg.textContent = err.message;
            $("setupSubmit").disabled = false;
        }
    };
}

function showLogin() {
    document.body.classList.remove("owner-body");
    $("app").classList.add("hidden");
    $("loginScreen").classList.remove("hidden");
    const form = $("loginForm");
    const msg = $("loginMsg");
    form.email.focus();
    api.get("/api/auth/demo").then((d) => {
        const owners = d.accounts.filter((a) => !a.label.startsWith("Customer"));
        if (!owners.length) return;
        $("demoHint").classList.remove("hidden");
        $("demoHint").innerHTML = "<b>Demo mode.</b> Click to fill in a sample login:<br>" + owners.map((a, i) =>
            `<button type="button" class="btn" style="font-size:12px;padding:5px 9px;margin:6px 6px 0 0" data-demo="${i}">${esc(a.label)}</button>`).join("");
        $("demoHint").onclick = (e) => {
            const b = e.target.closest("[data-demo]");
            if (!b) return;
            form.email.value = owners[Number(b.dataset.demo)].email;
            form.password.value = owners[Number(b.dataset.demo)].password;
        };
    }).catch(() => {});
    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector("button[type=submit]");
        btn.disabled = true;
        msg.className = "form-msg";
        try {
            await api.send("POST", "/api/auth/login", { email: form.email.value, password: form.password.value, role: "owner" });
            form.reset();
            route(await api.get("/api/auth/me"));
        } catch (err) {
            msg.className = "form-msg err";
            msg.textContent = err.message;
            form.password.value = "";
            form.password.focus();
        } finally {
            btn.disabled = false;
        }
    });
}

api.get("/api/auth/me")
    .then((me) => (me.loggedIn ? route(me) : showLogin()))
    .catch(() => showLogin());
