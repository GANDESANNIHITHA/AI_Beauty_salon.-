// One salon's page: details, services and prices by category, team, hours, map.
// Reached at /salon/<slug> (or salon.html?s=<slug>).

const $ = (id) => document.getElementById(id);

function slugFromUrl() {
    const m = location.pathname.match(/^\/salon\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : new URLSearchParams(location.search).get("s");
}

async function render() {
    const slug = slugFromUrl();
    let s;
    try {
        if (!slug) throw new Error("No salon chosen");
        s = await Salon.load(slug);
    } catch {
        $("salonPage").innerHTML = `<section class="page-hero"><h1>Salon not found</h1>
            <p>It may have moved or not be listed yet. <a class="text-link" href="index.html#find">Find another salon →</a></p></section>`;
        return;
    }
    const platform = await api.get("/api/platform");
    const place = Place.get();
    const dist = place && s.lat != null ? Place.miles(place, s).toFixed(1) : null;
    document.title = `${s.name} | Applettek Beauty`;

    $("sName").textContent = s.name;
    $("sDesc").textContent = s.description;
    $("sFacts").innerHTML = [
        `<span class="open-pill ${s.openNow ? "on" : ""}">${s.openNow ? "Open now" : "Closed now"}</span>`,
        `<span>Today <b>${esc(Salon.todayText(s))}</b></span>`,
        dist ? `<span><b>${dist} mi</b> from ${esc(place.label.split(",")[0])}</span>` : "",
        s.phone ? `<span><a class="text-link" href="tel:${esc(s.phone.replace(/[^\d+]/g, ""))}">${esc(s.phone)}</a></span>` : "",
        s.whatsapp ? `<span><a class="wa-link" href="https://wa.me/1${esc(String(s.whatsapp).slice(-10))}" target="_blank" rel="noopener">WhatsApp us</a></span>` : "",
    ].join("");
    $("sBook").href = `booking.html?salon=${encodeURIComponent(s.slug)}`;
    $("sChat").href = `chatbot.html?salon=${encodeURIComponent(s.slug)}`;
    if (s.image) $("sCover").style.backgroundImage = `url('${s.image}')`;

    const byCat = {};
    s.services.forEach((x) => (byCat[x.category] ||= []).push(x));
    $("sServices").innerHTML = platform.categories.filter((c) => byCat[c.id]).map((c) => `
        <div class="svc-group">
            <h3><span style="color:var(--gold)">${c.icon}</span>${esc(c.name)}</h3>
            ${byCat[c.id].map((x) => `
                <div class="svc-row">
                    <div><b>${esc(x.name)}</b><small>${esc(x.description)}${x.note ? ` · ${esc(x.note)}` : ""}</small></div>
                    <div class="price">${Salon.priceLabel(x)}<small>${Salon.durationLabel(x.duration)}</small></div>
                    <a class="btn btn-gold" href="booking.html?salon=${encodeURIComponent(s.slug)}&service=${encodeURIComponent(x.id)}">Book</a>
                </div>`).join("")}
        </div>`).join("");

    const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    $("sTeam").innerHTML = s.stylists.map((st) => `
        <div class="team-card">
            <div class="avatar" style="background:${esc(st.color)}">${esc(st.name[0])}</div>
            <h3>${esc(st.name)}</h3>
            <p>${esc(st.title)}</p>
            <p class="small muted">${st.days.map((d) => DAYS[d]).join(" · ")}</p>
            <p style="margin-top:8px"><a class="text-link" href="booking.html?salon=${encodeURIComponent(s.slug)}&stylist=${encodeURIComponent(st.id)}">Book with ${esc(st.name)}</a></p>
        </div>`).join("");

    $("sAddress").innerHTML = `<b>${esc(s.address)}</b><br>${esc(s.city)}, ${esc(s.state)} ${esc(s.zip)}`;
    $("sLandmark").textContent = s.landmark;
    $("sLinks").innerHTML = `<a class="text-link" href="${Salon.directionsUrl(s)}" target="_blank" rel="noopener">Get directions →</a>
        &nbsp; <a class="text-link" href="contact.html?salon=${encodeURIComponent(s.slug)}">Send a message</a>`;
    const today = new Date().toLocaleDateString("en-US", { weekday: "long" });
    $("sHours").innerHTML = s.hours.map((h) => `<tr class="${h.day === today ? "today" : ""}"><td>${h.day}</td><td>${h.open ? `${h.open} – ${h.close}` : "Closed"}</td></tr>`).join("");
    $("sParking").innerHTML = s.parking ? `<b>Parking.</b> ${esc(s.parking)}` : "";
    $("sPolicy").innerHTML = `<b>Changes.</b> ${esc(s.policies.cancellation)}`;
    $("sWalkin").innerHTML = `<b>Walk-ins.</b> ${esc(s.policies.walkIn)}`;

    if (window.L && s.lat != null) {
        const m = L.map("sMap", { scrollWheelZoom: false, zoomControl: false }).setView([s.lat, s.lng], 15);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        }).addTo(m);
        L.marker([s.lat, s.lng]).addTo(m);
    } else {
        $("sMap").remove();
    }
}

render();
