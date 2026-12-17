// Shared site behaviour: mobile menu, active nav link, footer year.

const menuToggle = document.getElementById("menuToggle");
const navLinks = document.getElementById("navLinks");

if (menuToggle && navLinks) {
    menuToggle.addEventListener("click", () => {
        navLinks.classList.toggle("active");
    });
}

// Highlight the current page in the navigation
if (navLinks) {
    const page = location.pathname.split("/").pop() || "index.html";
    navLinks.querySelectorAll("a").forEach((a) => {
        if (a.getAttribute("href") === page && !a.classList.contains("nav-button")) {
            a.classList.add("active");
        }
    });
}

// Automatically update the footer year
const currentYear = document.getElementById("currentYear");

if (currentYear) {
    currentYear.textContent = new Date().getFullYear();
}
