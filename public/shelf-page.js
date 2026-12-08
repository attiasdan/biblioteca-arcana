"use strict";

const SHELF_KEY = "biblioteca-arcana-shelf";
const listNode = document.querySelector("#shelfPageList");
const countNode = document.querySelector("#shelfPageCount");
const accountHint = document.querySelector("#shelfAccountHint");

function readShelf() {
  try { return JSON.parse(localStorage.getItem(SHELF_KEY)) || []; } catch { return []; }
}

function writeShelf(list) {
  try { localStorage.setItem(SHELF_KEY, JSON.stringify(list)); } catch { /* sem armazenamento */ }
}

function renderShelfPage() {
  const list = readShelf();
  countNode.textContent = `${list.length} ${list.length === 1 ? "livro guardado" : "livros guardados"}`;
  listNode.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = "<strong>Sua estante está vazia.</strong><p>Durante uma busca, clique na estrela de um resultado para guardá-lo aqui.</p><a class=\"action-btn primary\" href=\"/\">Pesquisar livros</a>";
    listNode.append(empty);
    return;
  }
  for (const item of list) {
    const card = document.createElement("article");
    card.className = "shelf-page-item";
    const title = document.createElement("h2");
    title.textContent = item.title || "Livro sem título";
    const meta = document.createElement("p");
    meta.textContent = [item.site, item.year, (item.authors || []).join(", ")].filter(Boolean).join(" · ") || "Sem detalhes";
    const actions = document.createElement("div");
    actions.className = "shelf-actions";
    addLink(actions, item.sourceUrl, "Abrir fonte");
    addLink(actions, item.pdfUrl, "Abrir PDF");
    addLink(actions, item.torrentUrl, "Torrent");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remover";
    remove.addEventListener("click", () => {
      const updated = readShelf().filter((saved) => saved.id !== item.id);
      if (window.BA?.shelf) window.BA.shelf.push(updated);
      else writeShelf(updated);
      renderShelfPage();
    });
    actions.append(remove);
    card.append(title, meta, actions);
    listNode.append(card);
  }
}

function addLink(parent, href, label) {
  if (!href) return;
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = label;
  parent.append(link);
}

function renderAccountHint() {
  if (!accountHint) return;
  const user = window.BA?.auth?.state?.user;
  accountHint.hidden = false;
  accountHint.replaceChildren();
  if (user) {
    accountHint.append(`Sincronizada com a conta de ${user.name}. `);
  } else if (window.BA?.auth?.available()) {
    accountHint.append("Esta estante está salva apenas neste navegador. ");
    const link = document.createElement("a");
    link.href = "/conta.html";
    link.textContent = "Entre na sua conta para sincronizar";
    accountHint.append(link, ".");
  } else {
    accountHint.textContent = "Esta estante está salva apenas neste navegador.";
  }
}

renderShelfPage();
renderAccountHint();

if (window.BA?.shelf) {
  window.BA.shelf.sync().then(renderShelfPage).finally(renderAccountHint);
}
window.addEventListener("ba:shelf", renderShelfPage);
window.addEventListener("ba:account", renderAccountHint);
