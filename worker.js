import server from "./server.js";

function isApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function callHandler(requestUrl, request, env) {
  return new Promise((resolve) => {
    const adapter = {
      status: 200,
      headers: {},
      writeHead(status, headers) {
        this.status = status;
        Object.assign(this.headers, headers || {});
      },
      end(body) {
        resolve(new Response(body, { status: this.status, headers: this.headers }));
      }
    };
    server.handleRequest(requestUrl, adapter, request, { env }).catch(() => {
      resolve(
        new Response(JSON.stringify({ error: "Erro interno no buscador." }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=utf-8" }
        })
      );
    });
  });
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    // Todas as rotas /api/ passam pelo servidor; o restante é servido pelos assets,
    // incluindo páginas novas como /conta.html e /privacidade.html.
    if (isApiPath(requestUrl.pathname)) {
      return callHandler(requestUrl, request, env);
    }
    if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }
    return new Response("Assets não configurados.", { status: 503 });
  }
};
