// The salon editor: details and location, opening hours, services and prices, and the team.
// Used for an owner's first-time setup (one "submit" for everything) and in Salon settings
// (each section saves on its own).

const SalonEditor = (() => {
    const WEEK = [1, 2, 3, 4, 5, 6, 0];
    const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const COLORS = ["#b28a52", "#6f8f7a", "#8a6fa8", "#5f7fa6", "#a86f6f", "#7a8a52", "#52858a", "#8a7f73"];

    let root, opts, svcs, team, tmpN = 0;

    // ---------------------------------------------------------------- state from a salon
    function load(salon, catalog) {
        svcs = new Map();
        const mine = new Map((salon ? salon.services : []).map((x) => [x.id, x]));
        catalog.forEach((c) => {
            const have = mine.get(c.id);
            svcs.set(c.id, {
                id: c.id, catalog: true, on: !!have, name: c.name, category: c.category,
                from: have ? (have.price.free ? 0 : have.price.from) : (c.price.free ? 0 : c.price.from),
                to: have ? have.price.to || "" : c.price.to || "", free: !!(have ? have.price.free : c.price.free),
                duration: have ? have.duration : c.duration, description: have ? have.description : c.description,
            });
        });
        mine.forEach((x) => {
            if (svcs.has(x.id)) return;
            svcs.set(x.id, { id: x.id, catalog: false, on: true, name: x.name, category: x.category, from: x.price.free ? 0 : x.price.from,
                to: x.price.to || "", free: !!x.price.free, duration: x.duration, description: x.description });
        });
        team = (salon ? salon.stylists : []).map((st) => ({ ...st, key: st.id }));
    }

    // ---------------------------------------------------------------- rendering
    const v = (x) => esc(x ?? "");

    function detailsHtml(s) {
        const d = s || {};
        const p = (s && s.policies) || {};
        return `
        <section class="panel ed-section" id="edDetails">
            <h2><span class="step-num">1</span>About your salon</h2>
            <div class="ed-grid">
                <label class="wide">Salon name<input type="text" name="name" maxlength="100" value="${v(d.name)}" placeholder="e.g. Glow Beauty Studio"></label>
                <label>Phone<input type="tel" name="phone" maxlength="40" value="${v(d.phone)}" placeholder="(555) 010-1234"></label>
                <label class="full">Short description<input type="text" name="description" maxlength="600" value="${v(d.description)}" placeholder="What you're known for, in one sentence"></label>
                <label>WhatsApp for booking alerts<input type="tel" name="whatsapp" maxlength="20" value="${v(d.whatsapp ? fmtPhone(d.whatsapp) : "")}" placeholder="Your mobile number"></label>
                <label>Email<input type="email" name="email" maxlength="120" value="${v(d.email)}"></label>
                ${opts.setup ? "<span></span>" : `<label>AI phone line (Twilio number)<input type="tel" name="twilioNumber" maxlength="20" value="${v(d.twilioNumber)}" placeholder="Optional"></label>`}
                <label class="wide">Street address<input type="text" name="address" maxlength="160" value="${v(d.address)}"></label>
                <label>City<input type="text" name="city" maxlength="80" value="${v(d.city)}"></label>
                <label>State<input type="text" name="state" maxlength="40" value="${v(d.state)}"></label>
                <label>ZIP code<input type="text" name="zip" maxlength="12" value="${v(d.zip)}"></label>
                <div class="loc-row full">
                    <button type="button" class="btn" data-ed="findAddr">📍 Find this address on the map</button>
                    <button type="button" class="btn" data-ed="myLoc">◎ Use my current location</button>
                    <span class="muted" id="edLocNote">${d.lat != null ? `Location set (${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}).` : "We'll find your address on the map when you save."}</span>
                    <input type="hidden" name="lat" value="${v(d.lat)}"><input type="hidden" name="lng" value="${v(d.lng)}">
                </div>
                <label class="full">How to find you<input type="text" name="landmark" maxlength="300" value="${v(d.landmark)}" placeholder="e.g. Next to the coffee shop, across from the library"></label>
                <label class="full">Parking<input type="text" name="parking" maxlength="300" value="${v(d.parking)}" placeholder="e.g. Free parking behind the building"></label>
            </div>
            <details ${opts.setup ? "" : "open"}>
                <summary class="small" style="font-weight:700;cursor:pointer">Booking policies</summary>
                <div class="ed-grid" style="margin-top:12px">
                    <label>Notice to change (hours)<input type="number" name="noticeHours" min="0" max="168" value="${v(p.noticeHours ?? 24)}"></label>
                    <label>Late-change fee ($)<input type="number" name="lateChangeFee" min="0" max="500" value="${v(p.lateChangeFee ?? 25)}"></label>
                    <span></span>
                    <label class="full">Cancellation policy<input type="text" name="cancellation" maxlength="400" value="${v(p.cancellation ?? "We ask for 24 hours' notice to change or cancel. Changes made less than 24 hours before the appointment may have a $25 late-change fee.")}"></label>
                    <label class="full">Walk-ins<input type="text" name="walkIn" maxlength="400" value="${v(p.walkIn ?? "We welcome walk-ins whenever someone is free, but booking ahead guarantees your spot.")}"></label>
                </div>
            </details>
            ${opts.setup ? "" : '<div class="ed-save"><span class="note" id="noteDetails"></span><button class="btn btn-gold" data-save="details">Save details &amp; policies</button></div>'}
        </section>`;
    }

    function hoursHtml(s) {
        const raw = s ? s.rawHours : null;
        const def = { 0: null, 1: { open: "10:00", close: "18:00" }, 2: { open: "09:00", close: "19:00" }, 3: { open: "09:00", close: "19:00" },
            4: { open: "09:00", close: "19:00" }, 5: { open: "09:00", close: "19:00" }, 6: { open: "09:00", close: "18:00" } };
        return `
        <section class="panel ed-section" id="edHours">
            <h2><span class="step-num">2</span>Opening hours</h2>
            <div class="hours-ed">${WEEK.map((d) => {
                const h = raw ? raw[String(d)] : def[d];
                return `<div class="row ${h ? "" : "closed"}" data-day="${d}">
                    <b>${DAY[d]}</b>
                    <label class="switch"><input type="checkbox" ${h ? "checked" : ""} data-open><span class="track"></span>${h ? "Open" : "Closed"}</label>
                    <label>Opens<input type="time" value="${h ? h.open : "09:00"}" data-from step="1800"></label>
                    <label>Closes<input type="time" value="${h ? h.close : "18:00"}" data-to step="1800"></label>
                </div>`;
            }).join("")}</div>
            ${opts.setup ? "" : '<div class="ed-save"><span class="note" id="noteHours"></span><button class="btn btn-gold" data-save="hours">Save hours</button></div>'}
        </section>`;
    }

    function svcRow(x, key) {
        return `<div class="svc-ed ${x.on ? "" : "off"}" data-svc="${esc(key)}">
            <input type="checkbox" ${x.on ? "checked" : ""} data-f="on" aria-label="Offer ${esc(x.name)}">
            <div>${x.catalog ? `<b>${esc(x.name)}</b>` : `<input type="text" value="${v(x.name)}" data-f="name" maxlength="80">`}<small>${esc(x.description || "")}</small></div>
            <input type="number" min="0" max="10000" value="${x.free ? 0 : v(x.from)}" data-f="from" aria-label="Price from">
            <input type="number" min="10" max="480" step="5" value="${v(x.duration)}" data-f="duration" aria-label="Minutes">
            <input type="number" min="0" max="10000" value="${v(x.to)}" data-f="to" placeholder="–" aria-label="Price up to">
        </div>`;
    }

    function servicesHtml() {
        const cats = opts.categories;
        return `
        <section class="panel ed-section" id="edServices">
            <h2><span class="step-num">3</span>Services &amp; prices</h2>
            <p class="muted small">Tick what you offer and set your own prices (in $) and lengths. Leave "up to" empty for a single starting price; a price of 0 means free.</p>
            ${cats.map((c) => {
                const list = [...svcs.entries()].filter(([, x]) => x.category === c.id);
                const n = list.filter(([, x]) => x.on).length;
                return `<details class="svc-cat" ${n || opts.setup && c.id === "hair" ? "open" : ""}>
                    <summary><span>${c.icon} ${esc(c.name)}</span><span class="n">${n ? `${n} offered` : "none yet"}</span></summary>
                    <div class="svc-ed head"><span></span><span>Service</span><span>From $</span><span>Minutes</span><span>Up to $</span></div>
                    ${list.map(([key, x]) => svcRow(x, key)).join("")}
                </details>`;
            }).join("")}
            <div class="custom-add">
                <label class="small" style="font-weight:700;display:grid;gap:4px">Add your own service<input type="text" id="newSvcName" maxlength="80" placeholder="e.g. Scalp detox ritual"></label>
                <label class="small" style="font-weight:700;display:grid;gap:4px">Category<select id="newSvcCat">${cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>
                <label class="small" style="font-weight:700;display:grid;gap:4px">From $<input type="number" id="newSvcPrice" min="0" value="50"></label>
                <label class="small" style="font-weight:700;display:grid;gap:4px">Minutes<input type="number" id="newSvcMin" min="10" step="5" value="60"></label>
                <button type="button" class="btn" data-ed="addSvc">+ Add</button>
            </div>
            ${opts.setup ? "" : '<div class="ed-save"><span class="note" id="noteServices"></span><button class="btn btn-gold" data-save="services">Save services</button></div>'}
        </section>`;
    }

    function teamHtml() {
        const offered = [...svcs.entries()].filter(([, x]) => x.on && (opts.setup || !String(x.id || "").startsWith("tmp")) && (opts.setup || x.id));
        return `
        <section class="panel ed-section" id="edTeam">
            <h2><span class="step-num">4</span>Your team</h2>
            <p class="muted small">Who takes appointments, the days they work and what they do. Customers can book a specific person or anyone free.
               ${opts.setup ? "" : "New services appear here after you save them."}</p>
            <div id="teamList">${team.map((m, i) => `
                <div class="team-ed" data-member="${i}">
                    <div class="top">
                        <span class="dot" style="background:${esc(m.color || COLORS[i % COLORS.length])}">${esc((m.name || "?")[0])}</span>
                        <input type="text" value="${v(m.name)}" data-m="name" maxlength="40" placeholder="Name">
                        <input type="text" value="${v(m.title)}" data-m="title" maxlength="40" placeholder="Role, e.g. Senior Stylist">
                        <button type="button" class="btn" data-ed="delMember" data-i="${i}">Remove</button>
                    </div>
                    <div class="pill-set">${WEEK.map((d) => `<label><input type="checkbox" data-m="day" value="${d}" ${m.days.includes(d) ? "checked" : ""}>${SHORT[d]}</label>`).join("")}</div>
                    <div class="pill-set">${offered.length ? offered.map(([key, x]) => `<label><input type="checkbox" data-m="svc" value="${esc(key)}" ${m.services.includes(key) ? "checked" : ""}>${esc(x.name)}</label>`).join("")
                        : '<span class="muted small">Tick some services above first.</span>'}</div>
                </div>`).join("")}</div>
            <div><button type="button" class="btn" data-ed="addMember">+ Add a team member</button></div>
            ${opts.setup ? "" : '<div class="ed-save"><span class="note" id="noteTeam"></span><button class="btn btn-gold" data-save="team">Save team</button></div>'}
        </section>`;
    }

    function render() {
        root.innerHTML = detailsHtml(opts.salon) + hoursHtml(opts.salon) + servicesHtml() + teamHtml();
    }

    function rerenderTeam() {
        readTeam();
        root.querySelector("#edTeam").outerHTML = teamHtml();
    }

    // ---------------------------------------------------------------- reading the form
    function readTeam() {
        root.querySelectorAll("[data-member]").forEach((el) => {
            const m = team[Number(el.dataset.member)];
            m.name = el.querySelector('[data-m="name"]').value.trim();
            m.title = el.querySelector('[data-m="title"]').value.trim();
            m.days = [...el.querySelectorAll('[data-m="day"]:checked')].map((x) => Number(x.value));
            const shown = [...el.querySelectorAll('[data-m="svc"]')].map((x) => x.value);
            const ticked = [...el.querySelectorAll('[data-m="svc"]:checked')].map((x) => x.value);
            m.services = m.services.filter((k) => !shown.includes(k)).concat(ticked);
        });
    }

    function details() {
        const s = root.querySelector("#edDetails");
        const val = (n) => s.querySelector(`[name="${n}"]`)?.value.trim() ?? "";
        const out = {};
        ["name", "phone", "whatsapp", "email", "address", "city", "state", "zip", "landmark", "parking", "description", "twilioNumber"]
            .forEach((n) => { if (s.querySelector(`[name="${n}"]`)) out[n] = val(n); });
        if (val("lat") && val("lng")) { out.lat = Number(val("lat")); out.lng = Number(val("lng")); }
        return out;
    }

    function policies() {
        const s = root.querySelector("#edDetails");
        const val = (n) => s.querySelector(`[name="${n}"]`).value.trim();
        return { noticeHours: Number(val("noticeHours")), lateChangeFee: Number(val("lateChangeFee")), cancellation: val("cancellation"), walkIn: val("walkIn") };
    }

    function hours() {
        const out = {};
        root.querySelectorAll("#edHours [data-day]").forEach((r) => {
            out[r.dataset.day] = r.querySelector("[data-open]").checked
                ? { open: r.querySelector("[data-from]").value, close: r.querySelector("[data-to]").value } : null;
        });
        return out;
    }

    function readServices() {
        root.querySelectorAll("[data-svc]").forEach((el) => {
            const x = svcs.get(el.dataset.svc);
            x.on = el.querySelector('[data-f="on"]').checked;
            const nm = el.querySelector('[data-f="name"]');
            if (nm) x.name = nm.value.trim();
            x.from = el.querySelector('[data-f="from"]').value;
            x.to = el.querySelector('[data-f="to"]').value;
            x.duration = el.querySelector('[data-f="duration"]').value;
            x.free = Number(x.from) === 0;
        });
    }

    // services() and team() share keys: a saved service's id, or "new-<position>" for one added in setup.
    function servicesPayload() {
        readServices();
        const list = [...svcs.entries()].filter(([, x]) => x.on);
        const ref = new Map();
        const services = list.map(([key, x], i) => {
            ref.set(key, x.id && !String(x.id).startsWith("tmp") ? x.id : `new-${i}`);
            const price = x.free ? { free: true } : { from: Number(x.from) };
            if (!x.free && x.to && Number(x.to) > Number(x.from)) price.to = Number(x.to);
            return { id: x.id && !String(x.id).startsWith("tmp") ? x.id : null, name: x.name, category: x.category,
                duration: Number(x.duration), price, description: x.description || "" };
        });
        return { services, ref };
    }

    function teamPayload(ref) {
        readTeam();
        return team.map((m) => ({ id: m.id || null, name: m.name, title: m.title, color: m.color, days: m.days,
            services: m.services.map((k) => (ref ? ref.get(k) : k)).filter(Boolean) }));
    }

    // ---------------------------------------------------------------- events
    async function onClick(e) {
        const b = e.target.closest("[data-ed], [data-save]");
        if (!b) return;
        if (b.dataset.ed === "addSvc") {
            readServices();
            const name = root.querySelector("#newSvcName").value.trim();
            if (name.length < 2) { root.querySelector("#newSvcName").focus(); return; }
            const key = `tmp-${++tmpN}`;
            svcs.set(key, { id: key, catalog: false, on: true, name, category: root.querySelector("#newSvcCat").value,
                from: Number(root.querySelector("#newSvcPrice").value) || 0, to: "", free: false,
                duration: Number(root.querySelector("#newSvcMin").value) || 60, description: "" });
            readTeam();
            root.querySelector("#edServices").outerHTML = servicesHtml();
            root.querySelector("#edTeam").outerHTML = teamHtml();
        } else if (b.dataset.ed === "addMember") {
            readTeam();
            team.push({ id: null, key: null, name: "", title: "", color: COLORS[team.length % COLORS.length], days: [1, 2, 3, 4, 5, 6],
                services: [...svcs.entries()].filter(([, x]) => x.on).map(([k]) => k) });
            root.querySelector("#edTeam").outerHTML = teamHtml();
            root.querySelector(`[data-member="${team.length - 1}"] [data-m="name"]`).focus();
        } else if (b.dataset.ed === "delMember") {
            readTeam();
            team.splice(Number(b.dataset.i), 1);
            root.querySelector("#edTeam").outerHTML = teamHtml();
        } else if (b.dataset.ed === "myLoc") {
            const note = root.querySelector("#edLocNote");
            if (!navigator.geolocation) { note.textContent = "This browser can't share its location."; return; }
            note.textContent = "Finding your location…";
            navigator.geolocation.getCurrentPosition((p) => {
                setLoc(p.coords.latitude, p.coords.longitude, "Location set from this device.");
            }, () => { note.textContent = "Location wasn't shared. Use the address instead."; });
        } else if (b.dataset.ed === "findAddr") {
            const d = details();
            const note = root.querySelector("#edLocNote");
            note.textContent = "Looking up the address…";
            // Try the full address, then just the ZIP code, then the city.
            const tries = [[d.address, d.city, d.state, d.zip], [d.zip], [d.city, d.state]]
                .map((p) => p.filter(Boolean).join(", ")).filter(Boolean);
            for (const [i, q] of tries.entries()) {
                try {
                    const g = await api.get(`/api/geocode?q=${encodeURIComponent(q)}`);
                    setLoc(g.lat, g.lng, i ? `Street not found, so we used ${g.label}. Use "my current location" at the salon for an exact pin.` : `Found: ${g.label}`);
                    return;
                } catch (err) {
                    if (i === tries.length - 1) note.textContent = err.message;
                }
            }
        } else if (b.dataset.save) {
            await saveSection(b.dataset.save, b);
        }
    }

    function setLoc(lat, lng, text) {
        const s = root.querySelector("#edDetails");
        s.querySelector('[name="lat"]').value = lat;
        s.querySelector('[name="lng"]').value = lng;
        root.querySelector("#edLocNote").textContent = text;
    }

    async function saveSection(which, btn) {
        const note = root.querySelector(`#note${which[0].toUpperCase()}${which.slice(1)}`);
        note.className = "note";
        note.textContent = "Saving…";
        btn.disabled = true;
        try {
            let out;
            if (which === "details") out = await api.send("PATCH", "/api/owner/salon", { details: details(), policies: policies() });
            if (which === "hours") out = await api.send("PATCH", "/api/owner/salon", { hours: hours() });
            if (which === "services") out = await api.send("PUT", "/api/owner/services", { services: servicesPayload().services });
            if (which === "team") out = await api.send("PUT", "/api/owner/team", { team: teamPayload() });
            opts.salon = out.salon;
            load(out.salon, opts.catalog);
            if (which === "services" || which === "team") {
                root.querySelector("#edServices").outerHTML = servicesHtml();
                root.querySelector("#edTeam").outerHTML = teamHtml();
            }
            const n = root.querySelector(`#note${which[0].toUpperCase()}${which.slice(1)}`);
            n.className = "note ok";
            n.textContent = "Saved ✓";
            if (opts.onSaved) opts.onSaved(out.salon);
        } catch (err) {
            note.className = "note err";
            note.textContent = err.message;
        } finally {
            btn.disabled = false;
        }
    }

    function onInput(e) {
        if (e.target.matches('#edDetails [name="address"], #edDetails [name="city"], #edDetails [name="state"], #edDetails [name="zip"]')) {
            // The address changed: drop the old map pin so the server finds the new one.
            setLoc("", "", "We'll find the new address on the map when you save.");
        }
        const row = e.target.closest(".hours-ed .row");
        if (row && e.target.matches("[data-open]")) {
            row.classList.toggle("closed", !e.target.checked);
            e.target.parentElement.lastChild.textContent = e.target.checked ? "Open" : "Closed";
        }
        const svcEl = e.target.closest("[data-svc]");
        if (svcEl && e.target.matches('[data-f="on"]')) {
            svcEl.classList.toggle("off", !e.target.checked);
            readServices();
            if (opts.setup) {
                // While setting up, everyone does every service until the owner says otherwise.
                readTeam();
                const key = svcEl.dataset.svc;
                team.forEach((m) => {
                    m.services = m.services.filter((k) => k !== key);
                    if (e.target.checked) m.services.push(key);
                });
                root.querySelector("#edTeam").outerHTML = teamHtml();
            }
        }
    }

    // ---------------------------------------------------------------- public
    function mount(el, options) {
        root = el;
        opts = options;
        load(options.salon, options.catalog);
        if (options.setup && !team.length) {
            team = [{ id: null, key: null, name: options.ownerName || "", title: "Owner", color: COLORS[0], days: [1, 2, 3, 4, 5, 6], services: [] }];
        }
        render();
        root.onclick = onClick;
        root.onchange = onInput;
    }

    function setupPayload() {
        const { services, ref } = servicesPayload();
        return { details: details(), hours: hours(), policies: policies(), services, team: teamPayload(ref) };
    }

    return { mount, setupPayload };
})();
