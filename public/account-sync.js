"use strict";

/*
 * Estado compartilhado de conta e estante.
 * Expõe window.BA para as páginas usarem sessão, login e sincronização.
 */
(function () {
  const SHELF_KEY = "biblioteca-arcana-shelf";
  const ACCOUNT_LABEL_SELECTOR = "[data-account-label]";
  const ACCOUNT_LINK_SELECTOR = "[data-account-link]";

  const state = {
    user: null,
    accountsAvailable: true,
    ready: null,
    listeners: []
  };

  function readLocalShelf() {
    try { return JSON.parse(localStorage.getItem(SHELF_KEY)) || []; } catch { return []; }
  }

  function writeLocalShelf(list) {
    try { localStorage.setItem(SHELF_KEY, JSON.stringify(list)); } catch { /* sem armazenamento */ }
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      ...options
    });
    let body = {};
    try { body = await response.json(); } catch { /* resposta sem JSON */ }
    if (!response.ok) {
      const error = new Error(body.error || "Não foi possível concluir a operação.");
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function notify() {
    for (const listener of state.listeners) {
      try { listener(state.user); } catch { /* isolado */ }
    }
    window.dispatchEvent(new CustomEvent("ba:account", { detail: { user: state.user } }));
  }

  function updateHeader() {
    const user = state.user;
    for (const label of document.querySelectorAll(ACCOUNT_LABEL_SELECTOR)) {
      label.textContent = user ? String(user.name || "Conta").split(" ")[0] : "Entrar";
    }
    for (const link of document.querySelectorAll(ACCOUNT_LINK_SELECTOR)) {
      link.classList.toggle("is-authenticated", Boolean(user));
      link.setAttribute("title", user ? `Conta de ${user.name}` : "Entrar ou criar conta");
      link.setAttribute("aria-label", user ? `Conta de ${user.name}` : "Entrar ou criar conta");
    }
  }

  function setUser(user) {
    state.user = user || null;
    updateHeader();
    notify();
  }

  function me() {
    if (!state.ready) {
      state.ready = api("/api/auth/me")
        .then((body) => {
          state.accountsAvailable = body.accountsAvailable !== false;
          setUser(body.user);
          return body.user;
        })
        .catch(() => {
          state.accountsAvailable = false;
          setUser(null);
          return null;
        });
    }
    return state.ready;
  }

  async function register(data) {
    const body = await api("/api/auth/register", { method: "POST", body: JSON.stringify(data) });
    state.ready = Promise.resolve(body.user);
    setUser(body.user);
    return body.user;
  }

  async function login(data) {
    const body = await api("/api/auth/login", { method: "POST", body: JSON.stringify(data) });
    state.ready = Promise.resolve(body.user);
    setUser(body.user);
    return body.user;
  }

  async function logout() {
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* sessão já encerrada */ }
    state.ready = Promise.resolve(null);
    setUser(null);
    return null;
  }

  function mergeShelves(local, remote) {
    const seen = new Set();
    const merged = [];
    for (const item of [...(local || []), ...(remote || [])]) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }

  /**
   * Junta a estante local com a da conta (quando logado).
   * Devolve sempre a lista final salva neste navegador.
   */
  async function syncShelf() {
    const local = readLocalShelf();
    const user = await me();
    if (!user) return local;

    try {
      const remote = await api("/api/shelf");
      const remoteItems = Array.isArray(remote.items) ? remote.items : [];
      const merged = mergeShelves(local, remoteItems);
      writeLocalShelf(merged);
      const remoteIds = new Set(remoteItems.map((item) => item.id));
      const needsUpload = merged.length !== remoteItems.length || merged.some((item) => !remoteIds.has(item.id));
      if (needsUpload) {
        await api("/api/shelf", { method: "PUT", body: JSON.stringify({ items: merged }) });
      }
      window.dispatchEvent(new CustomEvent("ba:shelf", { detail: { items: merged } }));
      return merged;
    } catch {
      return local;
    }
  }

  let pushTimer = null;

  function pushShelf(list) {
    writeLocalShelf(list);
    if (!state.user) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      api("/api/shelf", { method: "PUT", body: JSON.stringify({ items: list }) }).catch(() => {
        /* sincronização silenciosa: a estante local continua válida */
      });
    }, 400);
  }

  window.BA = window.BA || {};
  window.BA.api = api;
  window.BA.auth = {
    me,
    register,
    login,
    logout,
    state,
    available: () => state.accountsAvailable,
    onChange(listener) {
      state.listeners.push(listener);
      return () => {
        state.listeners = state.listeners.filter((item) => item !== listener);
      };
    }
  };
  window.BA.shelf = {
    read: readLocalShelf,
    write: writeLocalShelf,
    sync: syncShelf,
    push: pushShelf
  };
  window.BA.shelfKey = SHELF_KEY;

  me();
})();
