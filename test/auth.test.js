"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const path = require("path");
const server = require("../server.js");

const accountsFile = path.join(os.tmpdir(), `ba-accounts-${process.pid}.json`);
const runtime = { env: { ACCOUNTS_FILE: accountsFile, SESSION_SECRET: "segredo-de-teste" } };

function call(url, request, env = runtime) {
  return new Promise((resolve, reject) => {
    const response = {
      status: 200,
      headers: {},
      writeHead(status, headers) {
        this.status = status;
        Object.assign(this.headers, headers || {});
      },
      end(body) {
        resolve({ status: this.status, headers: this.headers, body: body ? body.toString() : "" });
      }
    };
    server.handleRequest(new URL(url), response, request, env).catch(reject);
  });
}

function jsonRequest(url, method, payload, cookie) {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {})
    },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
}

function cookieFrom(response) {
  const header = response.headers["Set-Cookie"] || "";
  return header.split(";")[0];
}

test("configuração pública informa se contas e anúncios estão ativos", async () => {
  const response = await call("http://localhost/api/config", new Request("http://localhost/api/config"));
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.accounts, true);
  assert.equal(body.ads.enabled, false);
  assert.equal(body.ads.consentRequired, true);
});

test("configuração pública expõe os slots de anúncio quando configurados", async () => {
  const env = {
    env: {
      ADSENSE_CLIENT: "ca-pub-1234567890",
      ADSENSE_SLOT_TOP: "111",
      ADSENSE_SLOT_INLINE: "222",
      CONTACT_EMAIL: "contato@exemplo.com"
    }
  };
  const response = await call("http://localhost/api/config", new Request("http://localhost/api/config"), env);
  const body = JSON.parse(response.body);
  assert.equal(body.ads.enabled, true);
  assert.equal(body.ads.client, "ca-pub-1234567890");
  assert.equal(body.ads.slots.inline, "222");
  assert.equal(body.contactEmail, "contato@exemplo.com");
});

test("cadastro rejeita e-mail inválido e senha curta", async () => {
  const invalidEmail = await call(
    "http://localhost/api/auth/register",
    jsonRequest("http://localhost/api/auth/register", "POST", {
      name: "Ana",
      email: "nao-e-email",
      password: "senha12345"
    })
  );
  assert.equal(invalidEmail.status, 400);

  const shortPassword = await call(
    "http://localhost/api/auth/register",
    jsonRequest("http://localhost/api/auth/register", "POST", {
      name: "Ana",
      email: "ana@example.com",
      password: "1234"
    })
  );
  assert.equal(shortPassword.status, 400);
});

test("cadastro, sessão, estante e login funcionam de ponta a ponta", async () => {
  const register = await call(
    "http://localhost/api/auth/register",
    jsonRequest("http://localhost/api/auth/register", "POST", {
      name: "Joana Silva",
      email: "JOANA@example.com",
      password: "senha-segura-1"
    })
  );
  assert.equal(register.status, 201);
  const cookie = cookieFrom(register);
  assert.ok(cookie.startsWith("ba_session="));
  const registered = JSON.parse(register.body).user;
  assert.equal(registered.email, "joana@example.com");
  assert.equal(registered.name, "Joana Silva");

  const duplicate = await call(
    "http://localhost/api/auth/register",
    jsonRequest("http://localhost/api/auth/register", "POST", {
      name: "Outra",
      email: "joana@example.com",
      password: "senha-segura-2"
    })
  );
  assert.equal(duplicate.status, 409);

  const me = await call(
    "http://localhost/api/auth/me",
    new Request("http://localhost/api/auth/me", { headers: { cookie } })
  );
  assert.equal(JSON.parse(me.body).user.email, "joana@example.com");

  const saved = await call(
    "http://localhost/api/shelf",
    jsonRequest("http://localhost/api/shelf", "PUT", {
      items: [
        { id: "livro-1", title: "Dom Casmurro", authors: ["Machado de Assis"], sourceUrl: "https://archive.org/1" },
        { id: "livro-1", title: "Duplicado" },
        { id: "", title: "Sem id" }
      ]
    }, cookie)
  );
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(saved.body).count, 1);

  const shelf = await call(
    "http://localhost/api/shelf",
    new Request("http://localhost/api/shelf", { headers: { cookie } })
  );
  const items = JSON.parse(shelf.body).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Dom Casmurro");

  const wrongPassword = await call(
    "http://localhost/api/auth/login",
    jsonRequest("http://localhost/api/auth/login", "POST", {
      email: "joana@example.com",
      password: "senha-errada"
    })
  );
  assert.equal(wrongPassword.status, 401);

  const login = await call(
    "http://localhost/api/auth/login",
    jsonRequest("http://localhost/api/auth/login", "POST", {
      email: "joana@example.com",
      password: "senha-segura-1"
    })
  );
  assert.equal(login.status, 200);
  assert.equal(JSON.parse(login.body).user.shelfCount, 1);

  const anonymousShelf = await call("http://localhost/api/shelf", new Request("http://localhost/api/shelf"));
  assert.equal(anonymousShelf.status, 401);
});

test("sessão adulterada é rejeitada", async () => {
  const forged = "ba_session=eyJzdWIiOiJ4IiwiZXhwIjo5OTk5OTk5OTk5fQ.assinatura-falsa";
  const response = await call(
    "http://localhost/api/auth/me",
    new Request("http://localhost/api/auth/me", { headers: { cookie: forged } })
  );
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).user, null);
});

test("método não permitido é recusado", async () => {
  const response = await call(
    "http://localhost/api/auth/me",
    new Request("http://localhost/api/auth/me", { method: "POST" })
  );
  assert.equal(response.status, 405);
});
