"use strict";

const SHELF_KEY = "biblioteca-arcana-shelf";
const listNode = document.querySelector("#shelfPageList");
const countNode = document.querySelector("#shelfPageCount");

function readShelf() {
  try { return JSON.parse(localStorage.getItem(SHELF_KEY)) || []; } catch { return []; }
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
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remover";
    remove.addEventListener("click", () => {
      localStorage.setItem(SHELF_KEY, JSON.stringify(readShelf().filter((saved) => saved.id !== item.id)));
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

renderShelfPage();
