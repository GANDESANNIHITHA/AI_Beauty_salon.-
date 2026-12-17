// Applettek Beauty: shared JavaScript for every page.
// 1. Site behaviour (mobile menu, active link, footer year)
// 2. Who is logged in: the header shows "Log in" or the account / dashboard link
// 3. Small helpers for talking to the backend and formatting

// ---------------------------------------------------------------- 1. site behaviour
const menuToggle = document.getElementById("menuToggle");
const navLinks = document.getElementById("navLinks");

if (menuToggle && navLinks) {
    menuToggle.addEventListener("click", () => navLinks.classList.toggle("active"));
}

if (navLinks) {
    const page = location.pathname.split("/").pop() || "index.html";
    navLinks.querySelectorAll("a").forEach((a) => {
        if (a.getAttribute("href") === page && !a.classList.contains("nav-button")) a.classList.add("active");
    });
}

const currentYear = document.getElementById("currentYear");
if (currentYear) currentYear.textContent = new Date().getFullYear();

// ---------------------------------------------------------------- 2. the logged-in person
const Auth = (() => {
    let promise = null;
    const me = () => (promise ||= fetch("/api/auth/me").then((r) => r.json()).catch(() => ({ loggedIn: false })));

    async function header() {
        const slot = document.getElementById("navAccount");
        if (!slot) return;
        const d = await me();
        if (!d.loggedIn) {
            slot.innerHTML = '<a href="login.html">Log in</a>';
            return;
        }
        const first = esc(d.user.name.split(" ")[0]);
        const link = d.user.role === "customer"
            ? `<a href="account.html" class="account-link"><i>${first[0] || "•"}</i>My bookings</a>`
            : `<a href="/dashboard/" class="account-link"><i>${first[0] || "•"}</i>${d.user.role === "admin" ? "Admin" : "My salon"}</a>`;
        slot.innerHTML = link;
    }

    async function logout() {
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
        promise = null;
        location.href = "index.html";
    }

    document.addEventListener("DOMContentLoaded", header);
    return { me, logout, refresh: () => { promise = null; return header(); } };
})();

// ---------------------------------------------------------------- 3. helpers
// Owner APIs answer 401 when the login has expired: reload the dashboard, which shows the login form.
function checkAuth(res) {
    if (res.status === 401 && location.pathname.startsWith("/dashboard")) {
        location.reload();
        throw new Error("Please log in again.");
    }
}

const api = {
    async get(url) {
        const res = await fetch(url);
        checkAuth(res);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || `${res.status} ${res.statusText}`), { status: res.status });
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
        if (!res.ok) throw Object.assign(new Error(data.error || `${res.status} ${res.statusText}`), { status: res.status });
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

// Prices, lengths and salon details, shared by the website pages.
const Salon = (() => {
    function priceLabel(svc) {
        if (svc.price.free) return "Free";
        if (svc.price.to) return `$${svc.price.from}–$${svc.price.to}`;
        return `$${svc.price.from}+`;
    }

    function durationLabel(min) {
        if (min < 60) return `${min} min`;
        const h = Math.floor(min / 60);
        const m = min % 60;
        return m ? `${h} h ${m} min` : `${h} h`;
    }

    const load = (slug) => api.get(`/api/salons/${encodeURIComponent(slug)}`);
    const mapsUrl = (s) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.address}, ${s.city}, ${s.state} ${s.zip}`)}`;
    const directionsUrl = (s) => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`;
    const pageUrl = (s) => `/salon/${encodeURIComponent(s.slug)}`;

    function todayText(s) {
        const day = new Date().toLocaleDateString("en-US", { weekday: "long" });
        const h = s.hours.find((x) => x.day === day);
        return h && h.open ? `${h.open} – ${h.close}` : "Closed today";
    }

    return { load, priceLabel, durationLabel, escape: esc, mapsUrl, directionsUrl, pageUrl, todayText };
})();

// The customer's last searched location, so salon pages can show the distance.
const Place = {
    get() {
        try { return JSON.parse(localStorage.getItem("place")) || null; } catch { return null; }
    },
    set(p) { localStorage.setItem("place", JSON.stringify(p)); },
    miles(a, b) {
        const R = 3958.8, rad = (x) => (x * Math.PI) / 180;
        const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    },
};

// A WhatsApp-style message bubble (used to preview confirmations).
function waBubble(text, when) {
    return `<div class="wa-bubble"><div class="wa-text">${esc(text).replace(/\n/g, "<br>")}</div><span class="wa-time">${esc(when || "now")} ✓✓</span></div>`;
}
