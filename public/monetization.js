"use strict";

/*
 * Monetização: carrega anúncios apenas depois do consentimento do visitante.
 * Configuração vem de /api/config (ADSENSE_CLIENT e ADSENSE_SLOT_*).
 * Sem configuração, os espaços publicitários simplesmente não aparecem.
 */
(function () {
  const CONSENT_KEY = "biblioteca-arcana-ads-consent";
  const CONSENT_VERSION = "1";
  let config = null;
  let adsLoaded = false;
  let banner = null;

  function readConsent() {
    try {
      const raw = localStorage.getItem(CONSENT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== CONSENT_VERSION) return null;
      return parsed.answer === "granted" || parsed.answer === "denied" ? parsed.answer : null;
    } catch {
      return null;
    }
  }

  function saveConsent(answer) {
    try {
      localStorage.setItem(CONSENT_KEY, JSON.stringify({ answer, version: CONSENT_VERSION, at: Date.now() }));
    } catch {
      /* sem armazenamento: aplica só nesta visita */
    }
  }

  async function loadConfig() {
    if (config) return config;
    try {
      const response = await fetch("/api/config", { headers: { Accept: "application/json" } });
      config = response.ok ? await response.json() : {};
    } catch {
      config = {};
    }
    return config;
  }

  function adSlots() {
    return Array.from(document.querySelectorAll("[data-ad-slot]"));
  }

  function hideSlots() {
    for (const slot of adSlots()) {
      slot.hidden = true;
      slot.replaceChildren();
    }
  }

  function slotId(name) {
    const slots = (config && config.ads && config.ads.slots) || {};
    return slots[name] || "";
  }

  function loadAdSenseScript(client) {
    if (adsLoaded || document.querySelector("script[data-adsense]")) return;
    adsLoaded = true;
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.setAttribute("data-adsense", "true");
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
    document.head.append(script);
  }

  function renderSlot(slot) {
    const name = slot.getAttribute("data-ad-slot");
    const id = slotId(name);
    const client = config?.ads?.client;
    if (!config?.ads?.enabled || !client || !id) {
      slot.hidden = true;
      return;
    }

    slot.hidden = false;
    slot.replaceChildren();

    const label = document.createElement("span");
    label.className = "ad-label";
    label.textContent = config.ads.label || "Publicidade";

    const ins = document.createElement("ins");
    ins.className = "adsbygoogle";
    ins.style.display = "block";
    ins.setAttribute("data-ad-client", client);
    ins.setAttribute("data-ad-slot", id);
    ins.setAttribute("data-ad-format", "auto");
    ins.setAttribute("data-full-width-responsive", "true");

    slot.append(label, ins);

    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      /* se o bloqueador impedir o script, o espaço fica vazio e reservado */
    }
  }

  function enableAds() {
    if (!config?.ads?.enabled) {
      hideSlots();
      return;
    }
    loadAdSenseScript(config.ads.client);
    for (const slot of adSlots()) renderSlot(slot);
  }

  function applyConsent() {
    const consent = readConsent();
    if (consent === "granted") {
      enableAds();
    } else {
      hideSlots();
    }
    updateConsentButtons(consent);
  }

  function updateConsentButtons(consent) {
    for (const button of document.querySelectorAll("[data-consent-open]")) {
      button.hidden = false;
      button.setAttribute("data-consent-state", consent || "unset");
      button.textContent = consent === "granted"
        ? "Preferências de anúncios (ativados)"
        : consent === "denied"
          ? "Preferências de anúncios (desativados)"
          : "Preferências de anúncios";
    }
  }

  function closeBanner() {
    banner?.remove();
    banner = null;
  }

  function openBanner() {
    loadConfig().then(() => {
      if (banner) return;
      banner = document.createElement("div");
      banner.className = "consent-banner";
      banner.setAttribute("role", "dialog");
      banner.setAttribute("aria-modal", "false");
      banner.setAttribute("aria-labelledby", "consentTitle");

      const text = document.createElement("div");
      text.className = "consent-text";
      const title = document.createElement("strong");
      title.id = "consentTitle";
      title.textContent = "Anúncios e privacidade";
      const copy = document.createElement("p");
      copy.append("Usamos anúncios para manter o site gratuito. Você escolhe se eles podem ser carregados. ");
      const link = document.createElement("a");
      link.href = "/privacidade.html";
      link.textContent = "Saiba mais";
      copy.append(link);

      const actions = document.createElement("div");
      actions.className = "consent-actions";

      const accept = document.createElement("button");
      accept.type = "button";
      accept.className = "action-btn primary";
      accept.textContent = "Aceitar anúncios";
      accept.addEventListener("click", () => {
        saveConsent("granted");
        closeBanner();
        applyConsent();
      });

      const decline = document.createElement("button");
      decline.type = "button";
      decline.className = "action-btn";
      decline.textContent = "Continuar sem anúncios";
      decline.addEventListener("click", () => {
        saveConsent("denied");
        closeBanner();
        applyConsent();
      });

      actions.append(accept, decline);
      text.append(title, copy);
      banner.append(text, actions);
      document.body.append(banner);
      accept.focus();
    });
  }

  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-consent-open]");
    if (!trigger) return;
    event.preventDefault();
    openBanner();
  });

  function applySponsorLinks() {
    const email = String(config?.sponsorEmail || config?.contactEmail || "").trim();
    for (const link of document.querySelectorAll("[data-sponsor-link]")) {
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) {
        link.href = `mailto:${email}?subject=Publicidade%20na%20Biblioteca%20Arcana`;
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    }
  }

  loadConfig().then(() => {
    applyConsent();
    applySponsorLinks();
    if (!readConsent() && config?.ads?.enabled) {
      // Pequeno atraso para não competir com o carregamento da página.
      setTimeout(openBanner, 1200);
    }
  });
})();
