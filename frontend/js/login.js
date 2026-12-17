// Log in or sign up (customers and salon owners). After success, go to ?next= or the person's home:
// customers -> My bookings, owners and the admin -> the dashboard.

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

function safeNext(home) {
    const next = params.get("next");
    return next && /^\/?[a-z0-9_\-./?=&#%]*$/i.test(next) && !next.startsWith("//") ? next : home;
}

function mode(signup) {
    $("tabLogin").classList.toggle("on", !signup);
    $("tabSignup").classList.toggle("on", signup);
    $("loginForm").classList.toggle("hidden", signup);
    $("signupForm").classList.toggle("hidden", !signup);
    $("authTitle").textContent = signup ? "Create your account" : "Log in";
    $("authSub").textContent = signup
        ? "Book faster and keep every appointment in one place, or list your salon."
        : "Customers and salon owners use the same login.";
    roleText();
}

function roleText() {
    const owner = $("signupForm").role.value === "owner";
    $("waOptText").textContent = owner
        ? "Send new-booking alerts to this WhatsApp number"
        : "Send my booking confirmations and changes on WhatsApp";
    $("signupBtn").textContent = owner ? "Create Account & Add My Salon" : "Create Account";
    $("authEyebrow").textContent = owner ? "FOR SALON OWNERS" : "WELCOME";
}

$("tabLogin").onclick = () => mode(false);
$("tabSignup").onclick = () => mode(true);
$("signupForm").querySelectorAll('input[name="role"]').forEach((r) => r.addEventListener("change", roleText));

async function submit(form, msgEl, url, body) {
    msgEl.className = "form-msg";
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
        const out = await api.send("POST", url, body);
        location.href = safeNext(out.home);
    } catch (e) {
        msgEl.className = "form-msg err";
        msgEl.textContent = e.message;
        btn.disabled = false;
    }
}

$("loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    submit(f, $("loginMsg"), "/api/auth/login", { email: f.email.value.trim(), password: f.password.value });
});

$("signupForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    submit(f, $("signupMsg"), "/api/auth/register", {
        role: f.role.value, name: f.name.value.trim(), email: f.email.value.trim(), phone: f.phone.value,
        password: f.password.value, whatsappOptIn: f.whatsappOptIn.checked,
    });
});

// Demo accounts (only listed while the demo passwords are still in use).
(async () => {
    try {
        const d = await api.get("/api/auth/demo");
        if (!d.accounts.length) return;
        $("demoBox").classList.remove("hidden");
        $("demoBox").innerHTML = "<b>Demo accounts:</b> click one to fill in the login.<br>" + d.accounts.map((a, i) =>
            `<button type="button" class="btn" data-demo="${i}">${esc(a.label)}</button>`).join("");
        $("demoBox").addEventListener("click", (e) => {
            const b = e.target.closest("[data-demo]");
            if (!b) return;
            const a = d.accounts[Number(b.dataset.demo)];
            mode(false);
            $("loginForm").email.value = a.email;
            $("loginForm").password.value = a.password;
        });
    } catch { /* not in demo mode */ }
})();

(async () => {
    const me = await Auth.me();
    if (me.loggedIn && !params.get("mode")) {
        location.href = safeNext(me.home);
        return;
    }
    if (params.get("role") === "owner") $("signupForm").role.value = "owner";
    mode(params.get("mode") === "signup");
})();
