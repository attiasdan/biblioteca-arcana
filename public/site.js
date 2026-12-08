"use strict";

const menuToggle = document.querySelector("#menuToggle");
const siteMenu = document.querySelector("#siteMenu");

if (menuToggle && siteMenu) {
  menuToggle.addEventListener("click", () => {
    const open = siteMenu.classList.toggle("open");
    menuToggle.setAttribute("aria-expanded", String(open));
  });

  siteMenu.addEventListener("click", (event) => {
    if (event.target.closest("a")) {
      siteMenu.classList.remove("open");
      menuToggle.setAttribute("aria-expanded", "false");
    }
  });
}

const currentPath = location.pathname.replace(/\/$/, "") || "/";
for (const link of document.querySelectorAll("#siteMenu a")) {
  const linkPath = new URL(link.href, location.origin).pathname.replace(/\/$/, "") || "/";
  const active = linkPath === currentPath;
  link.classList.toggle("active", active);
  if (active) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
}

for (const node of document.querySelectorAll("[data-current-year]")) {
  node.textContent = String(new Date().getFullYear());
}
