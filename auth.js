"use strict";

/*
 * Contas de usuário e sincronização da estante.
 *
 * Funciona em dois ambientes:
 *  - Node.js: usuários persistidos em data/accounts.json.
 *  - Cloudflare Workers: usuários persistidos em um namespace KV (binding ACCOUNTS).
 *
 * As sessões são cookies assinados (HMAC-SHA256) e sem estado, o que evita
 * armazenar sessões no servidor. Senhas usam PBKDF2-SHA256 via WebCrypto,
 * disponível tanto no Node 18+ quanto no runtime dos Workers.
 */

const path = require("path");

const COOKIE_NAME = "ba_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 120000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SHELF_ITEMS = 300;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 30;
const AUTH_ROUTES = new Set([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/me",
  "/api/auth/password",
  "/api/shelf"
]);
const RATE_LIMIT = new Map();
let nodeCache = null;
let nodeWriteChain = Promise.resolve();
let devSecret = "";

class AuthError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/* ---------------- Ambiente ---------------- */

function isNodeRuntime() {
  return typeof process !== "undefined" && Boolean(process.release) && process.release.name === "node";
}

function envOf(runtime) {
  return (runtime && runtime.env) || {};
}

function storageFor(runtime) {
  const env = envOf(runtime);
  const kv = env.ACCOUNTS || env.ACCOUNTS_KV;
  if (kv && typeof kv.get === "function" && typeof kv.put === "function") {
    return { kind: "kv", kv };
  }
  if (isNodeRuntime()) {
    const configured = env.ACCOUNTS_FILE || process.env.ACCOUNTS_FILE;
    return {
      kind: "file",
      file: configured || path.join(__dirname, "data", "accounts.json")
    };
  }
  return null;
}

function sessionSecret(runtime) {
  const configured = envOf(runtime).SESSION_SECRET || (isNodeRuntime() ? process.env.SESSION_SECRET : "");
  if (configured) return String(configured);
  if (!isNodeRuntime()) return "";
  if (!devSecret) devSecret = randomToken(32);
  return devSecret;
}

function accountsAvailable(runtime) {
  return Boolean(storageFor(runtime) && sessionSecret(runtime));
}

/* ---------------- Utilidades ---------------- */

function getHeader(request, name) {
  const headers = request && request.headers;
  if (!headers) return "";
  if (typeof headers.get === "function") return String(headers.get(name) || "");
  return String(headers[name] || headers[name.toLowerCase()] || "");
}

function methodOf(request) {
  return String((request && request.method) || "GET").toUpperCase();
}

function clientIp(request) {
  const forwarded = getHeader(request, "x-forwarded-for").split(",")[0].trim();
  return (
    getHeader(request, "cf-connecting-ip") ||
    forwarded ||
    (request && request.socket && request.socket.remoteAddress) ||
    "local"
  );
}

function webcrypto() {
  if (typeof crypto !== "undefined" && crypto.subtle) return crypto;
  return require("crypto").webcrypto;
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const base64 = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function randomToken(bytes = 16) {
  const data = new Uint8Array(bytes);
  webcrypto().getRandomValues(data);
  return toBase64Url(data);
}

async function sha256Hex(value) {
  const digest = await webcrypto().subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPassword(password, salt, iterations) {
  const subtle = webcrypto().subtle;
  const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", salt: fromBase64Url(salt), iterations, hash: "SHA-256" },
    key,
    256
  );
  return toBase64Url(new Uint8Array(bits));
}

function safeEqual(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  let mismatch = a.length === b.length ? 0 : 1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    mismatch |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return mismatch === 0;
}

async function signSession(userId, runtime) {
  const secret = sessionSecret(runtime);
  const payload = toBase64Url(
    new TextEncoder().encode(
      JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS })
    )
  );
  const key = await webcrypto().subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await webcrypto().subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

async function verifySession(token, runtime) {
  const secret = sessionSecret(runtime);
  if (!secret || !token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  try {
    const key = await webcrypto().subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await webcrypto().subtle.verify(
      "HMAC",
      key,
      fromBase64Url(signature),
      new TextEncoder().encode(payload)
    );
    if (!valid) return null;
    const data = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    if (!data || typeof data.sub !== "string") return null;
    if (!Number.isFinite(data.exp) || data.exp * 1000 <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function readCookie(request, name) {
  const raw = getHeader(request, "cookie");
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function sessionCookie(token, request) {
  const secure = /^https:/i.test(String((request && request.url) || ""));
  const base = `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
  return secure ? `${base}; Secure` : base;
}

function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

async function readJsonBody(request) {
  if (!request) throw new AuthError("Corpo da requisição ausente.", 400);
  let raw;
  if (typeof request.json === "function" && typeof request.arrayBuffer === "function") {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) throw new AuthError("Dados enviados acima do limite.", 413);
    raw = text;
  } else {
    const chunks = [];
    let received = 0;
    for await (const chunk of request) {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) throw new AuthError("Dados enviados acima do limite.", 413);
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks).toString("utf8");
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw new AuthError("Os dados enviados não são JSON válidos.", 400);
  }
}

/* ---------------- Validação ---------------- */

function cleanName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (name.length < 2) throw new AuthError("Informe seu nome (pelo menos 2 caracteres).", 400);
  if (name.length > 60) throw new AuthError("O nome deve ter no máximo 60 caracteres.", 400);
  return name;
}

function cleanEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) {
    throw new AuthError("Informe um e-mail válido, como nome@exemplo.com.", 400);
  }
  return email;
}

function cleanPassword(value) {
  const password = String(value || "");
  if (password.length < 8) throw new AuthError("A senha precisa ter pelo menos 8 caracteres.", 400);
  if (password.length > 200) throw new AuthError("A senha é longa demais.", 400);
  return password;
}

function cleanShelfItem(item) {
  if (!item || typeof item !== "object") return null;
  const id = String(item.id || "").slice(0, 64);
  const title = String(item.title || "").replace(/\s+/g, " ").trim().slice(0, 240);
  if (!id || !title) return null;
  const safeUrl = (value) => {
    const url = String(value || "").trim();
    return /^https?:\/\//i.test(url) ? url.slice(0, 2048) : "";
  };
  return {
    id,
    title,
    site: String(item.site || "").slice(0, 120),
    authors: (Array.isArray(item.authors) ? item.authors : [])
      .slice(0, 6)
      .map((author) => String(author || "").slice(0, 120))
      .filter(Boolean),
    year: String(item.year || "").slice(0, 12),
    sourceUrl: safeUrl(item.sourceUrl),
    pdfUrl: safeUrl(item.pdfUrl),
    torrentUrl: safeUrl(item.torrentUrl),
    coverUrl: safeUrl(item.coverUrl)
  };
}

function cleanShelf(items) {
  if (!Array.isArray(items)) throw new AuthError("Formato de estante inválido.", 400);
  const seen = new Set();
  const output = [];
  for (const raw of items.slice(0, MAX_SHELF_ITEMS)) {
    const item = cleanShelfItem(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    output.push(item);
  }
  return output;
}

/* ---------------- Persistência ---------------- */

function emptyStore() {
  return { users: [] };
}

async function loadUsers(runtime) {
  const storage = storageFor(runtime);
  if (!storage) throw new AuthError("Contas não estão disponíveis nesta instalação.", 503);

  if (storage.kind === "file") {
    if (nodeCache) return nodeCache;
    try {
      const fileSystem = require("fs/promises");
      const raw = await fileSystem.readFile(storage.file, "utf8");
      const parsed = JSON.parse(raw);
      nodeCache = parsed && Array.isArray(parsed.users) ? parsed : emptyStore();
    } catch (error) {
      if (error && error.code !== "ENOENT") {
        console.error("Falha ao ler contas:", error.message);
      }
      nodeCache = emptyStore();
    }
    return nodeCache;
  }

  const index = (await storage.kv.get("users:index", "json")) || [];
  if (!Array.isArray(index) || !index.length) return emptyStore();
  const users = await Promise.all(index.map((id) => storage.kv.get(`user:${id}`, "json")));
  return { users: users.filter(Boolean) };
}

async function persistUsers(store, runtime) {
  const storage = storageFor(runtime);
  if (!storage) throw new AuthError("Contas não estão disponíveis nesta instalação.", 503);

  if (storage.kind === "file") {
    nodeCache = store;
    nodeWriteChain = nodeWriteChain.then(async () => {
      const fileSystem = require("fs/promises");
      await fileSystem.mkdir(path.dirname(storage.file), { recursive: true });
      const temporary = `${storage.file}.${process.pid}.tmp`;
      await fileSystem.writeFile(temporary, JSON.stringify(store, null, 2), "utf8");
      await fileSystem.rename(temporary, storage.file);
    });
    await nodeWriteChain;
    return;
  }

  const index = store.users.map((user) => user.id);
  await Promise.all([
    storage.kv.put("users:index", JSON.stringify(index)),
    ...store.users.map((user) => storage.kv.put(`user:${user.id}`, JSON.stringify(user)))
  ]);
}

function findUserByEmail(store, email) {
  return store.users.find((user) => user.email === email) || null;
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
    shelfCount: Array.isArray(user.shelf) ? user.shelf.length : 0
  };
}

/* ---------------- Limite de tentativas ---------------- */

function checkRateLimit(key) {
  const now = Date.now();
  const entry = RATE_LIMIT.get(key);
  if (!entry || entry.resetAt <= now) {
    RATE_LIMIT.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT_MAX) {
    throw new AuthError("Muitas tentativas. Aguarde alguns minutos e tente de novo.", 429);
  }
}

function pruneRateLimit() {
  if (RATE_LIMIT.size < 500) return;
  const now = Date.now();
  for (const [key, entry] of RATE_LIMIT) {
    if (entry.resetAt <= now) RATE_LIMIT.delete(key);
  }
}

/* ---------------- Ações ---------------- */

async function currentUser(request, runtime) {
  const token = readCookie(request, COOKIE_NAME);
  if (!token) return null;
  const session = await verifySession(token, runtime);
  if (!session) return null;
  const store = await loadUsers(runtime);
  return store.users.find((user) => user.id === session.sub) || null;
}

async function register(request, runtime) {
  const storage = storageFor(runtime);
  if (!storage) throw new AuthError("O cadastro não está disponível nesta instalação.", 503);
  if (!sessionSecret(runtime)) throw new AuthError("O cadastro não está configurado no servidor.", 503);
  checkRateLimit(`register:${clientIp(request)}`);

  const body = await readJsonBody(request);
  const name = cleanName(body.name);
  const email = cleanEmail(body.email);
  const password = cleanPassword(body.password);

  const store = await loadUsers(runtime);
  if (findUserByEmail(store, email)) {
    throw new AuthError("Já existe uma conta com este e-mail. Use a opção Entrar.", 409);
  }

  const salt = randomToken(16);
  const passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
  const user = {
    id: randomToken(16),
    name,
    email,
    salt,
    iterations: PBKDF2_ITERATIONS,
    passwordHash,
    createdAt: new Date().toISOString(),
    shelf: []
  };
  store.users.push(user);
  await persistUsers(store, runtime);

  const token = await signSession(user.id, runtime);
  return {
    status: 201,
    body: { user: publicUser(user) },
    headers: { "Set-Cookie": sessionCookie(token, request) }
  };
}

async function login(request, runtime) {
  if (!storageFor(runtime)) throw new AuthError("O login não está disponível nesta instalação.", 503);
  checkRateLimit(`login:${clientIp(request)}`);

  const body = await readJsonBody(request);
  const email = cleanEmail(body.email);
  const password = String(body.password || "");
  if (!password) throw new AuthError("Informe sua senha.", 400);

  const store = await loadUsers(runtime);
  const user = findUserByEmail(store, email);
  const genericError = new AuthError("E-mail ou senha incorretos.", 401);
  if (!user) throw genericError;

  const candidate = await hashPassword(password, user.salt, user.iterations || PBKDF2_ITERATIONS);
  if (!safeEqual(candidate, user.passwordHash)) throw genericError;

  const token = await signSession(user.id, runtime);
  return {
    status: 200,
    body: { user: publicUser(user) },
    headers: { "Set-Cookie": sessionCookie(token, request) }
  };
}

async function logout() {
  return { status: 200, body: { ok: true }, headers: { "Set-Cookie": clearCookie() } };
}

async function me(request, runtime) {
  if (!storageFor(runtime)) return { status: 200, body: { user: null, accountsAvailable: false } };
  const user = await currentUser(request, runtime);
  return { status: 200, body: { user: user ? publicUser(user) : null, accountsAvailable: true } };
}

async function changePassword(request, runtime) {
  const user = await currentUser(request, runtime);
  if (!user) throw new AuthError("Entre na sua conta para trocar a senha.", 401);
  const body = await readJsonBody(request);
  const currentPassword = String(body.currentPassword || "");
  const newPassword = cleanPassword(body.newPassword);

  const candidate = await hashPassword(currentPassword, user.salt, user.iterations || PBKDF2_ITERATIONS);
  if (!safeEqual(candidate, user.passwordHash)) throw new AuthError("A senha atual está incorreta.", 401);

  const store = await loadUsers(runtime);
  const stored = store.users.find((entry) => entry.id === user.id);
  if (!stored) throw new AuthError("Conta não encontrada.", 404);
  stored.salt = randomToken(16);
  stored.iterations = PBKDF2_ITERATIONS;
  stored.passwordHash = await hashPassword(newPassword, stored.salt, stored.iterations);
  await persistUsers(store, runtime);
  return { status: 200, body: { ok: true } };
}

async function getShelf(request, runtime) {
  const user = await currentUser(request, runtime);
  if (!user) throw new AuthError("Entre na sua conta para ver a estante sincronizada.", 401);
  return {
    status: 200,
    body: { items: Array.isArray(user.shelf) ? user.shelf : [], updatedAt: user.shelfUpdatedAt || null }
  };
}

async function putShelf(request, runtime) {
  const user = await currentUser(request, runtime);
  if (!user) throw new AuthError("Entre na sua conta para sincronizar a estante.", 401);
  const body = await readJsonBody(request);
  const items = cleanShelf(body.items);

  const store = await loadUsers(runtime);
  const stored = store.users.find((entry) => entry.id === user.id);
  if (!stored) throw new AuthError("Conta não encontrada.", 404);
  stored.shelf = items;
  stored.shelfUpdatedAt = new Date().toISOString();
  await persistUsers(store, runtime);
  return { status: 200, body: { ok: true, count: items.length, updatedAt: stored.shelfUpdatedAt } };
}

/* ---------------- Roteador ---------------- */

const HANDLERS = {
  "/api/auth/register": { methods: ["POST"], run: register },
  "/api/auth/login": { methods: ["POST"], run: login },
  "/api/auth/logout": { methods: ["POST"], run: logout },
  "/api/auth/me": { methods: ["GET"], run: me },
  "/api/auth/password": { methods: ["POST"], run: changePassword },
  "/api/shelf": { methods: ["GET", "PUT"], run: (request, runtime) => (methodOf(request) === "PUT" ? putShelf(request, runtime) : getShelf(request, runtime)) }
};

function sameOrigin(request) {
  const origin = getHeader(request, "origin");
  if (!origin) return true;
  const host = getHeader(request, "host");
  try {
    return !host || new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function handleAuthRequest(pathname, request, runtime = {}) {
  if (!AUTH_ROUTES.has(pathname)) return null;
  const route = HANDLERS[pathname];
  if (!route) return null;

  pruneRateLimit();
  const method = methodOf(request);
  if (!route.methods.includes(method)) {
    return { status: 405, body: { error: "Método não permitido." }, headers: { Allow: route.methods.join(", ") } };
  }
  if (method !== "GET" && !sameOrigin(request)) {
    return { status: 403, body: { error: "Origem da requisição não permitida." } };
  }

  try {
    return await route.run(request, runtime);
  } catch (error) {
    if (error instanceof AuthError) {
      return { status: error.statusCode, body: { error: error.message } };
    }
    console.error("Falha em contas:", error);
    return { status: 500, body: { error: "Não foi possível concluir a operação de conta." } };
  }
}

module.exports = {
  handleAuthRequest,
  accountsAvailable,
  COOKIE_NAME,
  MAX_SHELF_ITEMS
};
