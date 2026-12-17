// Home page: find salons near you.
// The customer types a place (or uses their device location); salons come back nearest first,
// shown as cards and pins on a map (OpenStreetMap via Leaflet, if it loads).

const $ = (id) => document.getElementById(id);
const DEFAULT_CENTER = { lat: 39.7817, lng: -89.6501 };  // Springfield, IL (the demo salons)
const state = { place: Place.get(), category: "", service: "", openNow: false, platform: null, salons: [] };

let map = null;
let layer = null;

function initMap() {
    if (!window.L) {
        $("map").innerHTML = '<p class="map-fallback">The map could not load. The list shows the nearest salons first.</p>';
        return;
    }
    const c = state.place || DEFAULT_CENTER;
    map = L.map("map", { scrollWheelZoom: false }).setView([c.lat, c.lng], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
}

function pin(label, cls = "") {
    return L.divIcon({ className: "", html: `<div class="map-pin ${cls}"><span>${label}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30] });
}

function drawMap() {
    if (!map) return;
    layer.clearLayers();
    const points = [];
    if (state.place) {
        L.marker([state.place.lat, state.place.lng], { icon: pin("", "me"), title: "You" }).addTo(layer).bindPopup("You are here");
        points.push([state.place.lat, state.place.lng]);
    }
    state.salons.forEach((s, i) => {
        if (s.lat == null) return;
        const m = L.marker([s.lat, s.lng], { icon: pin(i + 1), title: s.name }).addTo(layer);
        m.bindPopup(`<b>${esc(s.name)}</b><br>${esc(s.address)}<br><a href="${Salon.pageUrl(s)}">View &amp; book →</a>`);
        m.on("mouseover", () => document.querySelector(`[data-card="${s.slug}"]`)?.classList.add("hl"));
        m.on("mouseout", () => document.querySelector(`[data-card="${s.slug}"]`)?.classList.remove("hl"));
        points.push([s.lat, s.lng]);
    });
    if (points.length > 1) map.fitBounds(points, { padding: [30, 30], maxZoom: 14 });
    else if (points.length) map.setView(points[0], 13);
}

const catName = (id) => state.platform.categories.find((c) => c.id === id)?.name || id;
const catIcon = (id) => state.platform.categories.find((c) => c.id === id)?.icon || "✦";

function card(s, i) {
    const svc = state.service ? s.services.find((x) => x.id === state.service) : null;
    const thumb = s.image ? `style="background-image:url('${esc(s.image)}')"` : "";
    return `<article class="salon-card" data-card="${esc(s.slug)}">
        <a class="salon-thumb" href="${Salon.pageUrl(s)}" ${thumb} aria-label="${esc(s.name)}">${s.image ? "" : catIcon(s.categories[0])}</a>
        <div class="salon-body">
            <h3><a href="${Salon.pageUrl(s)}">${i + 1}. ${esc(s.name)}</a></h3>
            <div class="salon-meta">
                ${s.distance != null ? `<span class="dist">${s.distance} mi</span>` : ""}
                <span class="open-pill ${s.openNow ? "on" : ""}">${s.openNow ? "Open now" : "Closed now"}</span>
                <span>Today: <b>${esc(Salon.todayText(s))}</b></span>
            </div>
            <div class="salon-meta">${esc(s.address)}, ${esc(s.city)}</div>
            <div class="tags" style="display:flex;gap:6px;flex-wrap:wrap">${s.categories.map((c) => `<span class="tag">${esc(catName(c))}</span>`).join("")}</div>
            <p class="small muted">${svc ? `<b>${esc(svc.name)}</b> ${esc(svc.priceText)}` : esc(s.description)}</p>
            <div class="salon-actions">
                <a class="btn btn-gold" href="booking.html?salon=${encodeURIComponent(s.slug)}${state.service ? `&service=${encodeURIComponent(state.service)}` : ""}">Book</a>
                <a class="btn" href="${Salon.pageUrl(s)}">Services &amp; prices</a>
                <a class="btn" href="chatbot.html?salon=${encodeURIComponent(s.slug)}">Chat</a>
                ${s.lat != null ? `<a class="btn" href="${Salon.directionsUrl(s)}" target="_blank" rel="noopener">Directions</a>` : ""}
            </div>
        </div>
    </article>`;
}

async function search() {
    const q = new URLSearchParams();
    if (state.place) { q.set("lat", state.place.lat); q.set("lng", state.place.lng); }
    if (state.category) q.set("category", state.category);
    if (state.service) q.set("service", state.service);
    if (state.openNow) q.set("openNow", "1");
    $("results").innerHTML = '<p class="muted">Finding salons…</p>';
    try {
        const r = await api.get(`/api/salons?${q}`);
        state.salons = r.salons;
        const what = state.service ? state.platform.catalog.find((x) => x.id === state.service)?.name
            : state.category ? catName(state.category) : "Salons, spas & beauty pros";
        $("resultsTitle").textContent = state.place ? `${what} near ${state.place.label.split(",")[0]}` : what;
        $("resultsSub").textContent = `${r.count} ${r.count === 1 ? "place" : "places"}${state.place ? ", nearest first" : ""}${state.openNow ? ", open now" : ""}`;
        $("results").innerHTML = r.salons.length
            ? r.salons.map(card).join("")
            : `<div class="panel"><p>No salons match that yet.</p><p class="small muted" style="margin-top:6px">Try another service or turn off “Open now”.</p></div>`;
        drawMap();
    } catch (e) {
        $("results").innerHTML = `<p class="notice err">Couldn't load salons (${esc(e.message)}).</p>`;
    }
}

function setPlace(p, note) {
    state.place = p;
    Place.set(p);
    $("placeInput").value = p.label;
    $("placeNote").textContent = note || "";
    search();
}

$("searchForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    state.service = $("serviceSelect").value;
    state.category = "";
    renderChips();
    const text = $("placeInput").value.trim();
    if (text && (!state.place || text !== state.place.label)) {
        $("placeNote").textContent = "Looking up that place…";
        try {
            const g = await api.get(`/api/geocode?q=${encodeURIComponent(text)}`);
            return setPlace({ lat: g.lat, lng: g.lng, label: g.label });
        } catch (err) {
            $("placeNote").textContent = err.message;
            return;
        }
    }
    search();
    $("find").scrollIntoView({ behavior: "smooth" });
});

$("locateBtn").addEventListener("click", () => {
    if (!navigator.geolocation) {
        $("placeNote").textContent = "This browser can't share your location. Type a ZIP code instead.";
        return;
    }
    $("placeNote").textContent = "Finding your location…";
    navigator.geolocation.getCurrentPosition(
        (pos) => setPlace({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: "your location" }, "Showing salons nearest to you."),
        () => { $("placeNote").textContent = "Location wasn't shared. Type a ZIP code or city instead."; },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
    );
});

$("openNow").addEventListener("change", (e) => { state.openNow = e.target.checked; search(); });

function renderChips() {
    $("catChips").innerHTML = [`<button class="cat-chip ${!state.category && !state.service ? "selected" : ""}" data-cat="">All</button>`,
        ...state.platform.categories.map((c) =>
            `<button class="cat-chip ${state.category === c.id ? "selected" : ""}" data-cat="${c.id}"><span class="ico">${c.icon}</span>${esc(c.name)}</button>`)].join("");
}

$("catChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cat]");
    if (!b) return;
    state.category = b.dataset.cat;
    state.service = "";
    $("serviceSelect").value = "";
    renderChips();
    search();
});

(async () => {
    state.platform = await api.get("/api/platform");
    $("serviceSelect").innerHTML = '<option value="">All services</option>' + state.platform.categories.map((c) =>
        `<optgroup label="${esc(c.name)}">${state.platform.catalog.filter((x) => x.category === c.id)
            .map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</optgroup>`).join("");
    const params = new URLSearchParams(location.search);
    if (params.get("service")) { state.service = params.get("service"); $("serviceSelect").value = state.service; }
    if (params.get("category")) state.category = params.get("category");
    if (state.place) $("placeInput").value = state.place.label;
    renderChips();
    initMap();
    search();
})();
