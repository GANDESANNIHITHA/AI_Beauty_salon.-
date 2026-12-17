// Site admin: review salons that owners have registered, and approve, reject or pause them.
// Approving lists the salon on the website and sends the owner a WhatsApp message.

const SiteAdmin = (() => {
    const $ = (id) => document.getElementById(id);
    const STATUS = { pending: ["Waiting for review", "followup"], approved: ["Live", "done"], rejected: ["Not approved", "cancelled"], suspended: ["Paused", "transferred"] };
    let data = null;
    let filter = "pending";

    function card(s) {
        const [label, cls] = STATUS[s.status] || [s.status, ""];
        const actions = {
            pending: [["approved", "Approve & list it", "btn-gold"], ["rejected", "Don't approve", "btn-danger"]],
            approved: [["suspended", "Pause listing", "btn"]],
            rejected: [["approved", "Approve after all", "btn-gold"]],
            suspended: [["approved", "List it again", "btn-gold"]],
        }[s.status] || [];
        return `<article class="panel admin-card">
            <div>
                <div class="item-top"><h2>${esc(s.name)}</h2><span class="badge ${cls}">${esc(label)}</span></div>
                <p class="muted small">${esc(s.description || "")}</p>
                <dl>
                    <dt>Address</dt><dd>${esc(s.address)}, ${esc(s.city)} ${esc(s.state)} ${esc(s.zip)}${s.lat != null ? ` · <a class="text-link" target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lng}#map=17/${s.lat}/${s.lng}">map</a>` : ' · <b style="color:#973a2e">no map location</b>'}</dd>
                    <dt>Owner</dt><dd>${s.owner ? `${esc(s.owner.name)} · ${esc(s.owner.email)} · ${esc(fmtPhone(s.owner.phone))}` : "–"}</dd>
                    <dt>Salon phone</dt><dd>${esc(s.phone || "–")} · WhatsApp alerts to ${esc(s.whatsapp ? fmtPhone(s.whatsapp) : "–")}</dd>
                    <dt>Services</dt><dd>${s.services.map((x) => `${esc(x.name)} <span class="muted">(${esc(x.priceText.replace(/^(starts at|runs|is) /, ""))})</span>`).join(", ") || "–"}</dd>
                    <dt>Team</dt><dd>${esc(s.team.join(", ") || "–")}</dd>
                    <dt>Registered</dt><dd>${new Date(s.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}${s.status === "approved" ? ` · ${s.bookings} active bookings · <a class="text-link" target="_blank" href="/salon/${encodeURIComponent(s.slug)}">view page</a>` : ""}</dd>
                    ${s.statusNote ? `<dt>Note</dt><dd>${esc(s.statusNote)}</dd>` : ""}
                </dl>
            </div>
            <div class="admin-actions">
                ${actions.length ? `<label class="small" style="font-weight:700;display:grid;gap:4px">Note to the owner (optional)<textarea maxlength="300" data-note="${s.id}" placeholder="e.g. Please add your street number"></textarea></label>
                <div class="row">${actions.map(([st, text, cls2]) => `<button class="btn ${cls2}" data-set="${st}" data-id="${s.id}">${text}</button>`).join("")}</div>` : ""}
            </div>
        </article>`;
    }

    function render() {
        const list = data.salons.filter((s) => !filter || s.status === filter);
        $("adminPendingCount").textContent = data.pending;
        $("adminPendingCount").classList.toggle("hidden", !data.pending);
        const n = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;
        $("adminSub").textContent = `${n(data.approved, "salon")} live · ${data.pending} waiting for review · ${n(data.users.customer || 0, "customer")} · ${n(data.users.owner || 0, "owner")}`;
        document.querySelectorAll("#adminTabs .tab").forEach((t) => t.classList.toggle("active", t.dataset.status === filter));
        $("adminList").innerHTML = list.length ? list.map(card).join("") : '<section class="panel"><p class="empty">Nothing here.</p></section>';
    }

    async function load() {
        data = await api.get("/api/admin/overview");
        render();
    }

    function start(user) {
        document.querySelectorAll(".admin-email").forEach((el) => (el.textContent = user.email));
        $("adminScreen").classList.remove("hidden");
        document.body.classList.add("owner-body");
        $("adminTabs").onclick = (e) => {
            const t = e.target.closest("[data-status]");
            if (!t) return;
            filter = t.dataset.status;
            render();
        };
        $("adminList").onclick = async (e) => {
            const b = e.target.closest("[data-set]");
            if (!b) return;
            b.disabled = true;
            const note = document.querySelector(`[data-note="${b.dataset.id}"]`);
            try {
                await api.send("POST", `/api/admin/salons/${b.dataset.id}/status`, { status: b.dataset.set, note: note ? note.value : "" });
                toast(b.dataset.set === "approved" ? "Salon approved" : "Salon updated", b.dataset.set === "approved" ? "It's now listed and the owner has been told on WhatsApp." : "The owner has been told.");
                await load();
            } catch (err) {
                toast("Couldn't update", err.message);
                b.disabled = false;
            }
        };
        $("adminReset").onclick = async () => {
            $("adminReset").disabled = true;
            $("adminReset").textContent = "Resetting…";
            await api.send("POST", "/api/admin/reset").catch((err) => toast("Couldn't reset", err.message));
            $("adminReset").disabled = false;
            $("adminReset").textContent = "Reset demo data";
            await load();
            toast("Demo data reset", "All salons, accounts and bookings are back to the samples.");
        };
        load();
    }

    return { start };
})();
