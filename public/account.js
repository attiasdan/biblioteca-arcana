"use strict";

(function () {
  const statusNode = document.querySelector("#accountStatus");
  const unavailable = document.querySelector("#accountUnavailable");
  const authSection = document.querySelector("#authSection");
  const profileSection = document.querySelector("#profileSection");

  const tabLogin = document.querySelector("#tabLogin");
  const tabRegister = document.querySelector("#tabRegister");
  const loginForm = document.querySelector("#loginForm");
  const registerForm = document.querySelector("#registerForm");
  const loginError = document.querySelector("#loginError");
  const registerError = document.querySelector("#registerError");
  const passwordForm = document.querySelector("#passwordForm");
  const passwordError = document.querySelector("#passwordError");
  const logoutButton = document.querySelector("#logoutButton");

  const profileName = document.querySelector("#profileName");
  const profileEmail = document.querySelector("#profileEmail");
  const profileShelfCount = document.querySelector("#profileShelfCount");
  const profileSince = document.querySelector("#profileSince");
  const profileSyncNote = document.querySelector("#profileSyncNote");

  if (!statusNode) return;

  let busy = false;

  function setStatus(message, isError = false) {
    statusNode.textContent = message;
    statusNode.classList.toggle("error", isError);
  }

  function clearError(node) {
    node.hidden = true;
    node.textContent = "";
  }

  function showError(node, message) {
    node.hidden = false;
    node.textContent = message;
  }

  function setBusy(next) {
    busy = next;
    for (const button of document.querySelectorAll("#loginSubmit, #registerSubmit")) {
      button.disabled = next;
    }
  }

  function selectTab(name) {
    const isLogin = name === "login";
    tabLogin.classList.toggle("active", isLogin);
    tabRegister.classList.toggle("active", !isLogin);
    tabLogin.setAttribute("aria-selected", String(isLogin));
    tabRegister.setAttribute("aria-selected", String(!isLogin));
    loginForm.hidden = !isLogin;
    registerForm.hidden = isLogin;
    clearError(loginError);
    clearError(registerError);
    (isLogin ? document.querySelector("#loginEmail") : document.querySelector("#registerName"))?.focus();
  }

  function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function render() {
    const user = window.BA?.auth?.state?.user || null;
    if (!window.BA?.auth?.available?.()) {
      unavailable.hidden = false;
      authSection.hidden = true;
      profileSection.hidden = true;
      setStatus("");
      return;
    }

    unavailable.hidden = true;
    authSection.hidden = Boolean(user);
    profileSection.hidden = !user;

    if (!user) {
      setStatus("Entre ou crie sua conta gratuita para sincronizar sua estante.");
      return;
    }

    profileName.textContent = `Olá, ${user.name}`;
    profileEmail.textContent = user.email;
    profileShelfCount.textContent = String(user.shelfCount || 0);
    profileSince.textContent = formatDate(user.createdAt);
    setStatus("Você está conectado. Sua estante é atualizada automaticamente.");
  }

  async function afterAuthenticated(user) {
    profileSyncNote.textContent = "Sincronizando sua estante…";
    const merged = await window.BA.shelf.sync();
    const refreshed = await window.BA.auth.me();
    render();
    if (refreshed) {
      profileShelfCount.textContent = String(merged.length);
      profileSyncNote.textContent = merged.length
        ? `Estante sincronizada com ${merged.length} ${merged.length === 1 ? "livro" : "livros"}.`
        : "Sua estante está vazia. Guarde um livro durante a pesquisa para vê-lo aqui.";
    }
    setStatus(`Tudo certo, ${String(user.name || "").split(" ")[0]}. Bem-vindo(a) de volta.`);
  }

  tabLogin?.addEventListener("click", () => selectTab("login"));
  tabRegister?.addEventListener("click", () => selectTab("register"));

  loginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError(loginError);
    const email = document.querySelector("#loginEmail").value.trim();
    const password = document.querySelector("#loginPassword").value;
    if (!email || !password) {
      showError(loginError, "Preencha e-mail e senha para entrar.");
      return;
    }

    setBusy(true);
    setStatus("Entrando na sua conta…");
    try {
      const user = await window.BA.auth.login({ email, password });
      loginForm.reset();
      await afterAuthenticated(user);
    } catch (error) {
      showError(loginError, error.message || "Não foi possível entrar.");
      setStatus(error.message || "Não foi possível entrar.", true);
    } finally {
      setBusy(false);
    }
  });

  registerForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError(registerError);
    const name = document.querySelector("#registerName").value.trim();
    const email = document.querySelector("#registerEmail").value.trim();
    const password = document.querySelector("#registerPassword").value;

    if (name.length < 2) return showError(registerError, "Informe seu nome.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError(registerError, "Informe um e-mail válido.");
    if (password.length < 8) return showError(registerError, "A senha precisa ter pelo menos 8 caracteres.");

    setBusy(true);
    setStatus("Criando sua conta…");
    try {
      const user = await window.BA.auth.register({ name, email, password });
      registerForm.reset();
      await afterAuthenticated(user);
    } catch (error) {
      showError(registerError, error.message || "Não foi possível criar a conta.");
      setStatus(error.message || "Não foi possível criar a conta.", true);
    } finally {
      setBusy(false);
    }
  });

  logoutButton?.addEventListener("click", async () => {
    logoutButton.disabled = true;
    await window.BA.auth.logout();
    logoutButton.disabled = false;
    render();
    selectTab("login");
    setStatus("Você saiu da conta. Sua estante continua neste navegador.");
  });

  passwordForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearError(passwordError);
    const currentPassword = document.querySelector("#currentPassword").value;
    const newPassword = document.querySelector("#newPassword").value;
    if (newPassword.length < 8) {
      showError(passwordError, "A nova senha precisa ter pelo menos 8 caracteres.");
      return;
    }
    const submit = passwordForm.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      await window.BA.api("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword })
      });
      passwordForm.reset();
      setStatus("Senha atualizada com sucesso.");
    } catch (error) {
      showError(passwordError, error.message || "Não foi possível atualizar a senha.");
    } finally {
      submit.disabled = false;
    }
  });

  window.BA?.auth?.onChange(render);
  window.BA?.auth?.me().then(render).catch(render);
  render();
  selectTab("login");
})();
