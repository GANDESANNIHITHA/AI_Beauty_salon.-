// Helpers shared by the website's booking/chat pages and the owner pages.

// Owner APIs answer 401 when the login has expired: go back to the login page.
function checkAuth(res) {
    if (res.status === 401 && location.pathname !== "/login.html") {
        location.href = `/login.html?next=${encodeURIComponent(location.pathname)}`;
        throw new Error("Please log in again.");
    }
}

const api = {
    async get(url) {
        const res = await fetch(url);
        checkAuth(res);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
        return data;
    },
    async send(method, url, body) {
        const res = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        });
        checkAuth(res);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
        return data;
    },
};

function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtPhone(p) {
    if (!p) return "No caller ID";
    const d = String(p).slice(-10);
    return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
}

function fmtClock(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function timeAgo(iso) {
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

function fmtDateShort(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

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

// Describe a server event in one line for activity feeds.
function describeEvent(evt) {
    const d = evt.data || {};
    switch (evt.type) {
        case "appointment.created":
            return d.source === "ai-receptionist"
                ? { badge: "booked", label: "Booked", text: `${d.customerName}: ${d.serviceName} with ${d.stylistName}, ${fmtDateShort(d.date)} at ${d.timeText}` }
                : null;
        case "appointment.rescheduled":
            return { badge: "rescheduled", label: "Moved", text: `${d.customerName}: ${d.serviceName} now ${fmtDateShort(d.date)} at ${d.timeText} with ${d.stylistName}` };
        case "appointment.cancelled":
            return { badge: "cancelled", label: "Cancelled", text: `${d.customerName}: ${d.serviceName} on ${fmtDateShort(d.date)} at ${d.timeText}` };
        case "followup.created":
            return { badge: "followup", label: "Follow-up", text: `${d.title}${d.callerName ? ` · ${d.callerName}` : ""}` };
        case "sms.created":
            return { badge: d.status === "simulated" ? "simulated" : "sent", label: "Text", text: `Sent to ${fmtPhone(d.to)}` };
        case "call.started":
            return { badge: "", label: "Call", text: `Answered a call from ${fmtPhone(d.callerPhone)}` };
        default:
            return null;
    }
}
