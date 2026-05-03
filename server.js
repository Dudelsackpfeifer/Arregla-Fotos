import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import { createGeminiClient, MODELS } from "./gemini-client.js";

// Valid model IDs
const VALID_MODELS = Object.keys(MODELS);

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json({ limit: "50mb" }));
// Disable caching for development
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  next();
});
app.use(express.static("public", { etag: false, lastModified: false }));

// ─── State ───────────────────────────────────────────────────────────
const CONFIG_FILE = path.join(process.cwd(), "config.json");

let config = {
  apiKey: "",
  model: "gemini-3.1-flash-image-preview",
  inputDir: "",
  outputDir: "",
  lastPrompt: "",
};

// Load saved config and migrate invalid models
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
    config = { ...config, ...saved };
    // Migrate invalid/old model IDs to the default
    if (!VALID_MODELS.includes(config.model)) {
      console.warn(`⚠ Invalid model "${config.model}" in config.json, resetting to ${VALID_MODELS[1]}`);
      config.model = VALID_MODELS[1]; // gemini-3.1-flash-image-preview
      saveConfig();
    }
  } catch (e) {
    console.warn("⚠ Could not load config.json, using defaults.");
  }
}

function saveConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

// Batch processing state
let batchState = {
  running: false,
  abort: false,
  total: 0,
  processed: 0,
  skipped: 0,
  errors: 0,
  currentFile: "",
  errorList: [],
  startTime: null,
};

// SSE clients
let sseClients = [];

function broadcastSSE(data) {
  const msg = `data: ${JSON.stringify(data)}\n\n`;
  sseClients.forEach((res) => {
    try {
      res.write(msg);
    } catch (_) {}
  });
}

// ─── API Routes ──────────────────────────────────────────────────────

// List available models
app.get("/api/models", (req, res) => {
  res.json(MODELS);
});

// Get config (API key is masked)
app.get("/api/config", (req, res) => {
  res.json({
    apiKey: config.apiKey ? "••••" + config.apiKey.slice(-4) : "",
    hasApiKey: !!config.apiKey,
    model: config.model,
    inputDir: config.inputDir || "",
    outputDir: config.outputDir || "",
    lastPrompt: config.lastPrompt || "",
  });
});

// Save config
app.post("/api/config", async (req, res) => {
  const { apiKey, model, inputDir, outputDir, lastPrompt } = req.body;
  if (apiKey && apiKey !== "••••" + config.apiKey?.slice(-4)) {
    config.apiKey = apiKey;
  }
  if (model) {
    if (!VALID_MODELS.includes(model)) {
      return res.status(400).json({ error: `Invalid model. Valid models: ${VALID_MODELS.join(", ")}` });
    }
    config.model = model;
  }
  if (inputDir !== undefined) config.inputDir = inputDir;
  if (outputDir !== undefined) config.outputDir = outputDir;
  if (lastPrompt !== undefined) config.lastPrompt = lastPrompt;
  saveConfig();
  res.json({ success: true });
});

// Validate API key
app.post("/api/validate-key", async (req, res) => {
  const { apiKey } = req.body;
  const key = apiKey || config.apiKey;
  if (!key) return res.json({ valid: false, error: "No API key provided" });

  try {
    const client = createGeminiClient(key);
    const result = await client.validateKey();
    res.json(result);
  } catch (error) {
    res.json({ valid: false, error: error.message });
  }
});

// Browse directories
app.post("/api/browse", (req, res) => {
  const { dirPath } = req.body;
  const targetPath = dirPath || "C:\\";

  try {
    const resolvedPath = path.resolve(targetPath);
    const entries = fs.readdirSync(resolvedPath, { withFileTypes: true });
    const items = [];

    for (const entry of entries) {
      try {
        if (entry.isDirectory()) {
          items.push({
            name: entry.name,
            path: path.join(resolvedPath, entry.name),
            type: "directory",
          });
        }
      } catch (e) {
        // Skip inaccessible directories
      }
    }

    // Add drives on Windows if at root
    if (targetPath === "C:\\" || targetPath === "") {
      // Try common drive letters
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        const drive = `${letter}:\\`;
        if (fs.existsSync(drive)) {
          if (!items.find((i) => i.path === drive)) {
            items.unshift({ name: `${letter}:`, path: drive, type: "drive" });
          }
        }
      }
    }

    items.sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      currentPath: resolvedPath,
      parentPath: path.dirname(resolvedPath),
      items,
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Create a new directory
app.post("/api/mkdir", (req, res) => {
  const { dirPath } = req.body;
  if (!dirPath) return res.status(400).json({ error: "No directory path specified" });
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    res.json({ success: true, path: dirPath });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Scan folder for images
app.post("/api/scan", (req, res) => {
  const { inputDir, outputDir } = req.body;
  if (!inputDir) return res.status(400).json({ error: "No input directory specified" });

  try {
    const images = [];
    const supportedExts = [".png", ".jpg", ".jpeg", ".webp"];

    function scanDir(dir, relPath = "") {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relative = path.join(relPath, entry.name);
        if (entry.isDirectory()) {
          scanDir(fullPath, relative);
        } else if (supportedExts.includes(path.extname(entry.name).toLowerCase())) {
          const outputPath = outputDir ? path.join(outputDir, relative) : null;
          const outputPathPng = outputPath
            ? outputPath.replace(/\.(jpg|jpeg|webp)$/i, ".png")
            : null;
          images.push({
            name: entry.name,
            relativePath: relative,
            fullPath,
            outputPath: outputPathPng,
            alreadyProcessed: outputPathPng ? fs.existsSync(outputPathPng) : false,
          });
        }
      }
    }

    scanDir(inputDir);
    const alreadyProcessed = images.filter((i) => i.alreadyProcessed).length;

    res.json({
      total: images.length,
      alreadyProcessed,
      pending: images.length - alreadyProcessed,
      images,
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Serve local images
app.get("/api/image", (req, res) => {
  const filePath = req.query.path;
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: "Image not found" });
  }
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
  res.setHeader("Content-Type", mimeTypes[ext] || "application/octet-stream");
  fs.createReadStream(filePath).pipe(res);
});

// Test with single image
app.post("/api/test", async (req, res) => {
  const { imagePath, prompt, model } = req.body;
  if (!config.apiKey) return res.status(400).json({ error: "API key not configured" });
  if (!imagePath) return res.status(400).json({ error: "No image path specified" });
  if (!prompt) return res.status(400).json({ error: "No prompt specified" });

  try {
    const client = createGeminiClient(config.apiKey);
    const modelToUse = model || config.model;

    console.log(`\n🧪 Testing with: ${path.basename(imagePath)}`);
    console.log(`   Model: ${modelToUse}`);
    console.log(`   Prompt: ${prompt.substring(0, 80)}...`);

    const resultBuffer = await client.editImage(imagePath, prompt, modelToUse);

    // Return as base64
    res.json({
      success: true,
      image: resultBuffer.toString("base64"),
      mimeType: "image/png",
    });
  } catch (error) {
    console.error("❌ Test error:", error.message);
    res.status(500).json({ error: error.message });
  }
});

// Start batch processing
app.post("/api/batch/start", async (req, res) => {
  if (batchState.running) {
    return res.status(400).json({ error: "Batch processing is already running" });
  }

  const { inputDir, outputDir, prompt, model, skipExisting } = req.body;
  if (!config.apiKey) return res.status(400).json({ error: "API key not configured" });
  if (!inputDir || !outputDir) return res.status(400).json({ error: "Input and output directories required" });
  if (!prompt) return res.status(400).json({ error: "Prompt required" });

  res.json({ success: true, message: "Batch processing started" });

  // Run batch in background
  runBatch(inputDir, outputDir, prompt, model || config.model, skipExisting !== false);
});

// Stop batch processing
app.post("/api/batch/stop", (req, res) => {
  if (!batchState.running) {
    return res.json({ success: true, message: "No batch running" });
  }
  batchState.abort = true;
  res.json({ success: true, message: "Stop signal sent" });
});

// Get batch status
app.get("/api/batch/status", (req, res) => {
  res.json({ ...batchState });
});

// SSE endpoint for real-time updates
app.get("/api/batch/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  sseClients.push(res);

  // Send current state immediately
  res.write(`data: ${JSON.stringify({ type: "status", ...batchState })}\n\n`);

  req.on("close", () => {
    sseClients = sseClients.filter((c) => c !== res);
  });
});

// ─── Batch Processing Logic ─────────────────────────────────────────

async function runBatch(inputDir, outputDir, prompt, model, skipExisting) {
  const client = createGeminiClient(config.apiKey);
  const supportedExts = [".png", ".jpg", ".jpeg", ".webp"];

  // Collect all images
  const images = [];
  function scanDir(dir, relPath = "") {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relative = path.join(relPath, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath, relative);
      } else if (supportedExts.includes(path.extname(entry.name).toLowerCase())) {
        images.push({ fullPath, relativePath: relative });
      }
    }
  }
  scanDir(inputDir);

  batchState = {
    running: true,
    abort: false,
    total: images.length,
    processed: 0,
    skipped: 0,
    errors: 0,
    currentFile: "",
    errorList: [],
    startTime: Date.now(),
  };

  broadcastSSE({ type: "start", total: images.length });
  console.log(`\n🚀 Batch started: ${images.length} images`);

  for (let i = 0; i < images.length; i++) {
    if (batchState.abort) {
      console.log("\n⛔ Batch aborted by user");
      broadcastSSE({ type: "aborted", ...batchState });
      break;
    }

    const img = images[i];
    const outputRelative = img.relativePath.replace(/\.(jpg|jpeg|webp)$/i, ".png");
    const outputPath = path.join(outputDir, outputRelative);

    // Skip if already exists
    if (skipExisting && fs.existsSync(outputPath)) {
      batchState.skipped++;
      batchState.currentFile = img.relativePath;
      broadcastSSE({
        type: "skip",
        file: img.relativePath,
        index: i + 1,
        ...batchState,
      });
      console.log(`  ⏭ Skipped (exists): ${img.relativePath}`);
      continue;
    }

    batchState.currentFile = img.relativePath;
    broadcastSSE({
      type: "processing",
      file: img.relativePath,
      index: i + 1,
      ...batchState,
    });

    try {
      console.log(`  📸 Processing [${i + 1}/${images.length}]: ${img.relativePath}`);

      // Ensure output directory exists
      const outputDirForFile = path.dirname(outputPath);
      fs.mkdirSync(outputDirForFile, { recursive: true });

      const resultBuffer = await client.editImage(img.fullPath, prompt, model);
      fs.writeFileSync(outputPath, resultBuffer);

      batchState.processed++;
      broadcastSSE({
        type: "done",
        file: img.relativePath,
        index: i + 1,
        ...batchState,
      });
      console.log(`  ✅ Done: ${outputRelative}`);
    } catch (error) {
      batchState.errors++;
      batchState.errorList.push({
        file: img.relativePath,
        error: error.message,
      });
      broadcastSSE({
        type: "error",
        file: img.relativePath,
        error: error.message,
        index: i + 1,
        ...batchState,
      });
      console.error(`  ❌ Error: ${img.relativePath} — ${error.message}`);
    }
  }

  batchState.running = false;
  batchState.currentFile = "";

  const elapsed = ((Date.now() - batchState.startTime) / 1000).toFixed(1);
  broadcastSSE({ type: "complete", elapsed, ...batchState });
  console.log(`\n✨ Batch complete in ${elapsed}s — ${batchState.processed} processed, ${batchState.skipped} skipped, ${batchState.errors} errors`);
}

// ─── Start Server ────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n✨ Arregla Fotos server running at http://localhost:${PORT}`);
  console.log(`   API Key: ${config.apiKey ? "configured" : "NOT configured (set via UI)"}`);
  console.log(`   Model: ${config.model}\n`);
});
