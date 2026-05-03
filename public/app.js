// ─── State ────────────────────────────────────────────────────────
let state = {
  inputDir: "",
  outputDir: "",
  scanData: null,
  folderPickerTarget: null,
  currentFolderPath: "C:\\",
  eventSource: null,
  batchRunning: false,
};

// ─── Init ─────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", async () => {
  await loadConfig();
  connectSSE();
});

async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    const cfg = await res.json();
    if (cfg.hasApiKey) {
      updateConnectionStatus(true);
      document.getElementById("apiKeyInput").value = cfg.apiKey;
    }
    if (cfg.model) {
      const radios = document.querySelectorAll('input[name="model"]');
      radios.forEach((r) => { if (r.value === cfg.model) r.checked = true; });
    }
    // Restore saved folders
    if (cfg.inputDir) {
      state.inputDir = cfg.inputDir;
      document.getElementById("inputDirField").value = cfg.inputDir;
    }
    if (cfg.outputDir) {
      state.outputDir = cfg.outputDir;
      document.getElementById("outputDirField").value = cfg.outputDir;
    }
    // Restore saved prompt
    if (cfg.lastPrompt) {
      document.getElementById("promptInput").value = cfg.lastPrompt;
    }
    // If both folders are set, trigger scan
    if (state.inputDir && state.outputDir) {
      await scanFolders();
    }
    updateUI();
  } catch (e) {
    console.error("Failed to load config:", e);
  }
}

// ─── Settings Modal ───────────────────────────────────────────────
function openSettings() {
  document.getElementById("settingsModal").classList.add("active");
}
function closeSettings() {
  document.getElementById("settingsModal").classList.remove("active");
}

function toggleKeyVisibility() {
  const input = document.getElementById("apiKeyInput");
  input.type = input.type === "password" ? "text" : "password";
}

async function saveSettings() {
  const apiKey = document.getElementById("apiKeyInput").value.trim();
  const model = document.querySelector('input[name="model"]:checked')?.value || "gemini-3.1-flash-image-preview";

  if (apiKey && !apiKey.startsWith("••••")) {
    const statusEl = document.getElementById("keyStatus");
    statusEl.textContent = "Validando clave...";
    statusEl.className = "key-status";

    const valRes = await fetch("/api/validate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey }),
    });
    const valData = await valRes.json();

    if (!valData.valid) {
      statusEl.textContent = "❌ Clave inválida: " + (valData.error || "Error desconocido");
      statusEl.className = "key-status invalid";
      return;
    }
    statusEl.textContent = "✅ Clave válida";
    statusEl.className = "key-status valid";
  }

  await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey: apiKey.startsWith("••••") ? undefined : apiKey, model }),
  });

  updateConnectionStatus(true);
  closeSettings();
  updateUI();
}

function updateConnectionStatus(connected) {
  const el = document.getElementById("connectionStatus");
  el.className = "connection-status" + (connected ? " connected" : "");
  el.querySelector(".status-text").textContent = connected ? "Conectado" : "Sin API Key";
}

// ─── Folder Picker ────────────────────────────────────────────────
function openFolderPicker(target) {
  state.folderPickerTarget = target;
  const modal = document.getElementById("folderModal");
  document.getElementById("folderModalTitle").textContent =
    target === "input" ? "Carpeta de Entrada" : "Carpeta de Salida";

  const currentVal = target === "input" ? state.inputDir : state.outputDir;
  state.currentFolderPath = currentVal || "C:\\";

  modal.classList.add("active");
  browseTo(state.currentFolderPath);
}

function closeFolderPicker() {
  document.getElementById("folderModal").classList.remove("active");
}

async function browseTo(dirPath) {
  try {
    const res = await fetch("/api/browse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dirPath }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    state.currentFolderPath = data.currentPath;
    document.getElementById("folderPathInput").value = data.currentPath;

    // Breadcrumb
    const bcEl = document.getElementById("folderBreadcrumb");
    const parts = data.currentPath.split("\\").filter(Boolean);
    let html = "";
    let accumulated = "";
    for (let i = 0; i < parts.length; i++) {
      accumulated += parts[i] + "\\";
      html += `<button onclick="browseTo('${accumulated.replace(/\\/g, "\\\\")}')">${parts[i]}</button>`;
      if (i < parts.length - 1) html += `<span>›</span>`;
    }
    bcEl.innerHTML = html;

    // Folder list
    const listEl = document.getElementById("folderList");
    let listHtml = "";

    if (data.parentPath !== data.currentPath) {
      listHtml += `<div class="folder-item" ondblclick="browseTo('${data.parentPath.replace(/\\/g, "\\\\")}')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
        <span>.. (subir)</span>
      </div>`;
    }

    for (const item of data.items) {
      const icon = item.type === "drive"
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>`
        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
      listHtml += `<div class="folder-item" ondblclick="browseTo('${item.path.replace(/\\/g, "\\\\")}')">
        ${icon}
        <span>${item.name}</span>
      </div>`;
    }

    if (data.items.length === 0) {
      listHtml += `<div class="folder-item"><span style="color:var(--text-dim)">Carpeta vacía</span></div>`;
    }

    listEl.innerHTML = listHtml;

    // Update new folder button state
    const newFolderBtn = document.getElementById("newFolderBtn");
    if (newFolderBtn) newFolderBtn.disabled = false;
  } catch (e) {
    console.error("Browse error:", e);
  }
}

// ─── Create Folder ──────────────────────────────────────────────
function showNewFolderInput() {
  const container = document.getElementById("newFolderContainer");
  const input = document.getElementById("newFolderInput");
  container.style.display = "flex";
  input.value = "";
  input.focus();
}

function hideNewFolderInput() {
  document.getElementById("newFolderContainer").style.display = "none";
}

async function createNewFolder() {
  const input = document.getElementById("newFolderInput");
  const name = input.value.trim();
  if (!name) return;

  const newPath = state.currentFolderPath.replace(/\\$/, "") + "\\" + name;
  try {
    const res = await fetch("/api/mkdir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dirPath: newPath }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    hideNewFolderInput();
    // Refresh and navigate into the new folder
    await browseTo(newPath);
  } catch (e) {
    alert("Error al crear carpeta: " + e.message);
  }
}

async function selectFolder() {
  const manualPath = document.getElementById("folderPathInput").value.trim();
  const selectedPath = manualPath || state.currentFolderPath;

  if (state.folderPickerTarget === "input") {
    state.inputDir = selectedPath;
    document.getElementById("inputDirField").value = selectedPath;
  } else {
    state.outputDir = selectedPath;
    document.getElementById("outputDirField").value = selectedPath;
  }

  closeFolderPicker();

  // Persist folder selections to config
  await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inputDir: state.inputDir, outputDir: state.outputDir }),
  });

  if (state.inputDir && state.outputDir) {
    await scanFolders();
  }
  updateUI();
}

// ─── Scan ─────────────────────────────────────────────────────────
async function scanFolders() {
  try {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inputDir: state.inputDir, outputDir: state.outputDir }),
    });
    const data = await res.json();
    state.scanData = data;

    document.getElementById("statTotal").textContent = data.total;
    document.getElementById("statPending").textContent = data.pending;
    document.getElementById("statDone").textContent = data.alreadyProcessed;
    document.getElementById("scanResult").style.display = "block";

    // Populate test image selector
    const picker = document.getElementById("testImagePicker");
    const select = document.getElementById("testImageSelect");
    if (data.images.length > 0) {
      select.innerHTML = data.images.map(
        (img) => `<option value="${img.fullPath}">${img.relativePath}</option>`
      ).join("");
      picker.style.display = "block";
      document.getElementById("testSelect").querySelector("p").textContent =
        "Selecciona una imagen para probar el prompt:";
    }
  } catch (e) {
    console.error("Scan error:", e);
  }
}

// ─── Update UI State ──────────────────────────────────────────────
function updateUI() {
  const hasFolders = !!state.inputDir && !!state.outputDir;
  const hasImages = state.scanData && state.scanData.total > 0;
  const hasPrompt = !!document.getElementById("promptInput").value.trim();

  document.getElementById("testBtn").disabled = !(hasFolders && hasImages && hasPrompt);
  document.getElementById("batchStartBtn").disabled = !(hasFolders && hasImages && hasPrompt);
}

// Monitor prompt changes with debounced save
let promptSaveTimeout = null;
document.getElementById("promptInput").addEventListener("input", () => {
  updateUI();
  // Debounced save of prompt
  clearTimeout(promptSaveTimeout);
  promptSaveTimeout = setTimeout(() => {
    const prompt = document.getElementById("promptInput").value;
    fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lastPrompt: prompt }),
    });
  }, 1000);
});

function setPrompt(text) {
  document.getElementById("promptInput").value = text;
  updateUI();
  // Save immediately
  fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lastPrompt: text }),
  });
}

// ─── Test ─────────────────────────────────────────────────────────
async function runTest() {
  const imagePath = document.getElementById("testImageSelect").value;
  const prompt = document.getElementById("promptInput").value.trim();
  if (!imagePath || !prompt) return;

  document.getElementById("testSelect").style.display = "none";
  document.getElementById("testResult").style.display = "none";
  document.getElementById("testLoading").style.display = "flex";
  document.getElementById("testBtn").disabled = true;

  try {
    const res = await fetch("/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imagePath, prompt }),
    });
    const data = await res.json();

    if (data.error) throw new Error(data.error);

    document.getElementById("testOriginal").src = `/api/image?path=${encodeURIComponent(imagePath)}`;
    document.getElementById("testEdited").src = `data:${data.mimeType};base64,${data.image}`;

    document.getElementById("testLoading").style.display = "none";
    document.getElementById("testResult").style.display = "block";
    document.getElementById("testSelect").style.display = "block";
  } catch (e) {
    alert("Error al procesar la imagen de prueba:\n" + e.message);
    document.getElementById("testLoading").style.display = "none";
    document.getElementById("testSelect").style.display = "block";
  }

  document.getElementById("testBtn").disabled = false;
}

// ─── Batch ────────────────────────────────────────────────────────
function checkAndStartBatch() {
  if (!state.scanData) return;

  if (state.scanData.alreadyProcessed > 0) {
    document.getElementById("resumeMessage").textContent =
      `Se encontraron ${state.scanData.alreadyProcessed} de ${state.scanData.total} imágenes ya procesadas. ¿Qué deseas hacer?`;
    document.getElementById("resumeModal").classList.add("active");
  } else {
    startBatch(true);
  }
}

function closeResumeModal() {
  document.getElementById("resumeModal").classList.remove("active");
}

async function startBatch(skipExisting) {
  closeResumeModal();

  const prompt = document.getElementById("promptInput").value.trim();
  if (!prompt) return;

  try {
    const res = await fetch("/api/batch/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inputDir: state.inputDir,
        outputDir: state.outputDir,
        prompt,
        skipExisting,
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    state.batchRunning = true;
    showBatchUI(true);
  } catch (e) {
    alert("Error al iniciar batch: " + e.message);
  }
}

async function stopBatch() {
  try {
    await fetch("/api/batch/stop", { method: "POST" });
  } catch (e) {
    console.error("Stop error:", e);
  }
}

function showBatchUI(running) {
  document.getElementById("batchStartBtn").style.display = running ? "none" : "";
  document.getElementById("batchStopBtn").style.display = running ? "" : "none";
  document.getElementById("batchIdle").style.display = running ? "none" : "";
  document.getElementById("batchProgress").style.display = running ? "" : "none";
  document.getElementById("batchLog").style.display = running ? "" : "none";
}

function addLogEntry(type, text) {
  const log = document.getElementById("logEntries");
  const time = new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const entry = document.createElement("div");
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<span class="log-time">${time}</span><span>${text}</span>`;
  log.prepend(entry);

  // Limit log entries
  while (log.children.length > 200) log.removeChild(log.lastChild);
}

// ─── SSE ──────────────────────────────────────────────────────────
function connectSSE() {
  if (state.eventSource) state.eventSource.close();

  state.eventSource = new EventSource("/api/batch/stream");

  state.eventSource.onmessage = (event) => {
    const data = JSON.parse(event.data);
    handleSSE(data);
  };

  state.eventSource.onerror = () => {
    setTimeout(connectSSE, 3000);
  };
}

function handleSSE(data) {
  const total = data.total || 0;
  const processed = (data.processed || 0) + (data.skipped || 0);
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

  switch (data.type) {
    case "start":
      showBatchUI(true);
      state.batchRunning = true;
      document.getElementById("logEntries").innerHTML = "";
      addLogEntry("success", `🚀 Iniciando procesamiento de ${data.total} imágenes`);
      break;

    case "processing":
      document.getElementById("progressLabel").textContent = `Procesando imagen ${processed + 1} de ${total}...`;
      document.getElementById("currentFile").textContent = `📸 ${data.file}`;
      break;

    case "done":
      updateProgressUI(data, pct);
      addLogEntry("success", `✅ ${data.file}`);
      break;

    case "skip":
      updateProgressUI(data, pct);
      addLogEntry("skip", `⏭ ${data.file} (ya existe)`);
      break;

    case "error":
      updateProgressUI(data, pct);
      addLogEntry("error", `❌ ${data.file}: ${data.error}`);
      break;

    case "complete":
      state.batchRunning = false;
      document.getElementById("progressLabel").textContent = "✨ ¡Procesamiento completado!";
      document.getElementById("progressPercent").textContent = "100%";
      document.getElementById("progressFill").style.width = "100%";
      document.getElementById("currentFile").textContent = `Tiempo total: ${data.elapsed}s`;
      document.getElementById("batchStopBtn").style.display = "none";
      document.getElementById("batchStartBtn").style.display = "";
      addLogEntry("success", `✨ Completado en ${data.elapsed}s — ${data.processed} procesadas, ${data.skipped} omitidas, ${data.errors} errores`);
      scanFolders(); // Refresh counts
      break;

    case "aborted":
      state.batchRunning = false;
      document.getElementById("progressLabel").textContent = "⛔ Procesamiento detenido";
      document.getElementById("batchStopBtn").style.display = "none";
      document.getElementById("batchStartBtn").style.display = "";
      addLogEntry("error", "⛔ Procesamiento detenido por el usuario");
      scanFolders();
      break;

    case "status":
      if (data.running) {
        showBatchUI(true);
        state.batchRunning = true;
        updateProgressUI(data, pct);
      }
      break;
  }
}

function updateProgressUI(data, pct) {
  document.getElementById("progressPercent").textContent = pct + "%";
  document.getElementById("progressFill").style.width = pct + "%";
  document.getElementById("progressProcessed").textContent = data.processed || 0;
  document.getElementById("progressSkipped").textContent = data.skipped || 0;
  document.getElementById("progressErrors").textContent = data.errors || 0;

  if (data.startTime) {
    const elapsed = Math.round((Date.now() - data.startTime) / 1000);
    const m = Math.floor(elapsed / 60);
    const s = elapsed % 60;
    document.getElementById("progressTime").textContent = `${m}:${String(s).padStart(2, "0")}`;
  }
}
