"use strict";

const form = document.querySelector("#translatePageForm");
const fileInput = document.querySelector("#translateFile");
const dropzone = document.querySelector("#translateDropzone");
const fileName = document.querySelector("#translateFileName");
const sourceInput = document.querySelector("#translateSource");
const targetInput = document.querySelector("#translateTarget");
const submitButton = document.querySelector("#translateBtn");
const statusNode = document.querySelector("#translateStatus");
const progress = {
  wrap: document.querySelector("#translateProgress"),
  text: document.querySelector("#translateProgressText"),
  eta: document.querySelector("#translateProgressEta"),
  bar: document.querySelector("#translateProgressBar")
};

function setStatus(message, error = false) {
  statusNode.textContent = message;
  statusNode.classList.toggle("error", error);
}

function showFile(file) {
  if (!file) {
    fileName.textContent = "Nenhum arquivo selecionado";
    return;
  }
  fileName.textContent = `${file.name} · ${formatBytes(file.size)}`;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function setProgress(value, text, eta = "") {
  progress.wrap.hidden = false;
  progress.bar.style.width = `${value}%`;
  progress.text.textContent = text;
  progress.eta.textContent = eta;
  progress.wrap.querySelector(".progress-track").setAttribute("aria-valuenow", String(Math.round(value)));
}

function resetProgress() {
  progress.wrap.hidden = true;
  progress.bar.style.width = "0%";
}

fileInput.addEventListener("change", () => showFile(fileInput.files?.[0]));
for (const eventName of ["dragenter", "dragover"]) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
}
for (const eventName of ["dragleave", "drop"]) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
  });
}
dropzone.addEventListener("drop", (event) => {
  const file = event.dataTransfer.files?.[0];
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  fileInput.files = transfer.files;
  showFile(file);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = fileInput.files?.[0];
  const source = sourceInput.value;
  const target = targetInput.value;
  if (!file) return setStatus("Escolha um arquivo PDF para começar.", true);
  if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") return setStatus("O arquivo precisa estar no formato PDF.", true);
  if (file.size > 100 * 1024 * 1024) return setStatus("O PDF excede o limite de 100 MB.", true);
  if (source !== "auto" && source === target) return setStatus("Escolha idiomas de origem e destino diferentes.", true);

  submitButton.disabled = true;
  submitButton.textContent = "Traduzindo…";
  setStatus("Extraindo o texto e preparando as páginas…");
  const started = Date.now();
  const estimate = Math.max(12, Math.ceil(file.size / 1024 / 1024) * 5);
  let percent = 8;
  const timer = setInterval(() => {
    percent = Math.min(86, percent + 3);
    const elapsed = Math.round((Date.now() - started) / 1000);
    setProgress(percent, percent < 35 ? "Extraindo texto do PDF…" : "Traduzindo e reconstruindo o PDF…", `≈ ${Math.max(1, estimate - elapsed)} s`);
  }, 900);
  try {
    const params = new URLSearchParams({ source, target });
    const response = await fetch(`/api/translate-pdf?${params}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file });
    if (!response.ok) {
      let message = "A tradução não pôde ser concluída.";
      try { message = (await response.json()).error || message; } catch { /* resposta não JSON */ }
      throw new Error(message);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `livro-traduzido-${source === "auto" ? "detectado" : source}-${target}.pdf`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    clearInterval(timer);
    setProgress(100, `PDF traduzido baixado${response.headers.get("X-PDF-Translation-Pages") ? ` (${response.headers.get("X-PDF-Translation-Pages")} páginas)` : ""}.`, "concluído");
    setStatus("Tudo certo. O download começou automaticamente.");
  } catch (error) {
    clearInterval(timer);
    resetProgress();
    setStatus(error.message || "Falha de rede ao traduzir o PDF.", true);
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Traduzir e baixar PDF";
  }
});
