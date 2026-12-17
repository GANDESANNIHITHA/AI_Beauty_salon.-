// A customer's account: upcoming and past appointments at every salon, the WhatsApp
// messages sent to them, and their details.

const $ = (id) => document.getElementById(id);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateBox(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return `<div class="appt-date"><small>${DAYS[dt.getDay()]}</small><b>${d}</b><small>${MONTHS[m - 1]}</small></div>`;
}

function apptCard(a, upcoming) {
    const status = a.status === "cancelled" ? '<span class="badge cancelled">Cancelled</span>' : "";
    const action = upcoming
        ? `<button class="btn" data-cancel="${esc(a.id)}">Cancel</button>`
        : `<a class="btn" href="booking.html?salon=${encodeURIComponent(a.salonSlug)}&service=${encodeURIComponent(a.serviceId)}">Book again</a>`;
    return `<div class="appt-card ${a.status}">
        ${dateBox(a.date)}
        <div>
            <h4>${esc(a.serviceName)} ${status}</h4>
            <p><b>${esc(a.timeText)}</b> with ${esc(a.stylistName)} · <a class="text-link" href="/salon/${encodeURIComponent(a.salonSlug)}">${esc(a.salonName)}</a></p>
            <p>${esc(a.salonAddress)} · Ref ${esc(a.id)}</p>
        </div>
        <div>${action}</div>
    </div>`;
}

async function load() {
    const d = await api.get("/api/me/appointments");
    $("upcoming").innerHTML = d.upcoming.length ? d.upcoming.map((a) => apptCard(a, true)).join("")
        : '<p class="empty">No upcoming appointments. <a class="text-link" href="index.html#find">Find a salon →</a></p>';
    $("past").innerHTML = d.past.length ? d.past.slice(0, 20).map((a) => apptCard(a, false)).join("")
        : '<p class="empty">Nothing yet.</p>';
    $("waThread").innerHTML = d.messages.length
        ? d.messages.slice().reverse().map((m) => waBubble(m.body, `${fmtDateShort(m.createdAt.slice(0, 10))} ${fmtClock(m.createdAt)}`)).join("")
        : '<p class="muted small">No messages yet. Your booking confirmations will appear here.</p>';
    $("waThread").scrollTop = $("waThread").scrollHeight;
}

$("upcoming").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-cancel]");
    if (!b) return;
    if (!confirm("Cancel this appointment? The salon will be told, and you'll get a WhatsApp confirmation.")) return;
    b.disabled = true;
    try {
        await api.send("POST", `/api/me/appointments/${encodeURIComponent(b.dataset.cancel)}/cancel`);
        await load();
    } catch (err) {
        alert(err.message);
        b.disabled = false;
    }
});

$("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const msg = $("profileMsg");
    msg.className = "form-msg";
    const body = { name: f.name.value, phone: f.phone.value, whatsappOptIn: f.whatsappOptIn.checked };
    if (f.newPassword.value) Object.assign(body, { currentPassword: f.currentPassword.value, newPassword: f.newPassword.value });
    try {
        const out = await api.send("PATCH", "/api/account", body);
        f.currentPassword.value = f.newPassword.value = "";
        $("hiName").textContent = out.user.name.split(" ")[0];
        msg.className = "form-msg ok";
        msg.textContent = "Saved.";
        Auth.refresh();
    } catch (err) {
        msg.className = "form-msg err";
        msg.textContent = err.message;
    }
});

$("logoutBtn").onclick = () => Auth.logout();

(async () => {
    const me = await Auth.me();
    if (!me.loggedIn) {
        location.href = "login.html?next=account.html";
        return;
    }
    if (me.user.role !== "customer") {
        location.href = "/dashboard/";
        return;
    }
    $("hiName").textContent = me.user.name.split(" ")[0];
    const f = $("profileForm");
    f.name.value = me.user.name;
    f.phone.value = fmtPhone(me.user.phone);
    f.whatsappOptIn.checked = me.user.whatsappOptIn;
    load();
})();
