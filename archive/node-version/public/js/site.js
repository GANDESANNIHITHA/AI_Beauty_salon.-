// Customer website helpers: loads the salon's details once from /api/salon
// and fills any element marked with data-salon="phone|address|hours|name|parking|open".

const Salon = (() => {
    let promise = null;
    const load = () => (promise ||= fetch("/api/salon").then((r) => {
        if (!r.ok) throw new Error(r.statusText);
        return r.json();
    }));

    const escape = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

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

    async function fill() {
        const els = document.querySelectorAll("[data-salon]");
        if (!els.length) return;
        try {
            const s = await load();
            const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.address)}`;
            els.forEach((el) => {
                switch (el.dataset.salon) {
                    case "name": el.textContent = s.name; break;
                    case "phone":
                        el.textContent = s.phone;
                        if (el.tagName === "A") el.href = `tel:${s.phone.replace(/[^\d+]/g, "")}`;
                        break;
                    case "address":
                        el.textContent = s.address;
                        if (el.tagName === "A") { el.href = mapsUrl; el.target = "_blank"; el.rel = "noopener"; }
                        break;
                    case "hours": el.textContent = cap(s.hoursText) + "."; break;
                    case "parking": el.textContent = s.parking; break;
                    case "landmark": el.textContent = s.landmark; break;
                    case "open":
                        el.textContent = s.openNow ? "Open now" : "Closed now";
                        el.classList.add("open-pill");
                        el.classList.toggle("on", s.openNow);
                        break;
                    case "today": {
                        const day = new Date().toLocaleDateString("en-US", { weekday: "long" });
                        const h = s.hours.find((x) => x.day === day);
                        el.textContent = h && h.open ? `Today ${h.open} – ${h.close}` : "Closed today";
                        break;
                    }
                }
            });
        } catch {
            /* leave the static text in place */
        }
    }

    document.addEventListener("DOMContentLoaded", fill);
    return { load, priceLabel, durationLabel, escape };
})();
