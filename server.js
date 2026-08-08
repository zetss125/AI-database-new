"use strict";
// SmartLeads BI — AI Models, LLM, and the login/registration database.
// Zero-dependency API server (Node 18+). Serves the demo UI and exposes the
// auth + database + AI + LLM endpoints. Run: npm start  (then open
// http://localhost:4050)

const http = require("http");
const fs = require("fs");
const path = require("path");

// Load .env (zero-dependency dotenv) BEFORE anything reads process.env.
// Copy .env.example to .env and paste your OPENROUTER_API_KEY there.
(function loadDotEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
})();

const db = require("./src/db");
const auth = require("./src/auth");
const { tokenize, encodeSequence } = require("./src/tokenizer");
const scoring = require("./src/scoring");
const { generateMarketingStrategy } = require("./src/marketing");
const { processChatQuery } = require("./src/chatbot");
const { generateReviews } = require("./src/reviews");
const llm = require("./src/llm");

const PORT = process.env.PORT || 4050;

// Seed the demo lead dataset used by the AI/LLM features.
db.seedDemoLeads();

// ─── Simple in-memory rate limiter (ports src/lib/rateLimit.ts) ──────────
const rateBuckets = {};
function checkRateLimit(key, max, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets[key];
  if (!bucket || now - bucket.start > windowMs) {
    rateBuckets[key] = { start: now, count: 1 };
    return { allowed: true, remaining: max - 1 };
  }
  if (bucket.count >= max) {
    return { allowed: false, remaining: 0, retryAfter: Math.ceil((bucket.start + windowMs - now) / 1000) };
  }
  bucket.count += 1;
  return { allowed: true, remaining: max - bucket.count };
}

// ─── Tiny helpers ────────────────────────────────────────────────────────
function sendJSON(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on("error", reject);
  });
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) return String(forwarded).split(",")[0].trim();
  return req.socket.remoteAddress || "127.0.0.1";
}

function getBearerToken(req) {
  const header = req.headers["authorization"] || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

function normalizeLead(body) {
  return {
    id: body.id || `lead_${Date.now()}`,
    name: body.name || "Anonymous Lead",
    email: body.email || "",
    phone: body.phone || "",
    platform: (body.platform || "unknown").toLowerCase(),
    contacted: Boolean(body.contacted),
    date: body.date || new Date().toISOString(),
    score: Number(body.score) || 0,
    priority: body.priority || "Low",
    urgency: body.urgency || "medium",
    signals: Array.isArray(body.signals) ? body.signals : [],
    behavioralSentence: body.behavioralSentence || (Array.isArray(body.signals) ? body.signals.join(" ") : ""),
  };
}

// ─── Static file serving ─────────────────────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};

function serveStatic(res, urlPath) {
  let filePath;
  if (urlPath === "/" || urlPath === "/index.html") {
    filePath = path.join(__dirname, "frontend", "index.html");
  } else {
    filePath = path.join(__dirname, "frontend", urlPath);
  }
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(path.join(__dirname, "frontend"))) {
    sendJSON(res, 403, { error: "Forbidden" });
    return;
  }
  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    sendJSON(res, 404, { error: "Not found" });
    return;
  }
  const ext = path.extname(safePath);
  const content = fs.readFileSync(safePath);
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": content.length,
    "Cache-Control": "no-store",
  });
  res.end(content);
}

// ─── Router ──────────────────────────────────────────────────────────────
async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    // ── Auth endpoints (backed by the users collection in the database) ──
    if (method === "POST" && pathname === "/api/auth/register") {
      const ip = getClientIp(req);
      const rl = checkRateLimit(`register:${ip}`, 5, 60_000);
      if (!rl.allowed) {
        return sendJSON(
          res,
          429,
          { error: "Too many registration attempts from this IP. Please try again later." },
          { "Retry-After": "60" }
        );
      }

      const { name, email, password } = await readBody(req);
      if (!name || !email || !password) {
        return sendJSON(res, 400, { error: "Name, email, and password are required" });
      }
      if (String(password).length < 6) {
        return sendJSON(res, 400, { error: "Password must be at least 6 characters" });
      }

      try {
        const result = await auth.registerUser(name, email, password);
        return sendJSON(res, 200, { user: result.user, token: result.token });
      } catch (err) {
        return sendJSON(res, 400, { error: err.message });
      }
    }

    if (method === "POST" && pathname === "/api/auth/login") {
      const ip = getClientIp(req);
      const rl = checkRateLimit(`login:${ip}`, 10, 60_000);
      if (!rl.allowed) {
        return sendJSON(res, 429, { error: "Too many login attempts. Please try again later." }, { "Retry-After": "60" });
      }

      const { email, password } = await readBody(req);
      if (!email || !password) {
        return sendJSON(res, 400, { error: "Email and password are required" });
      }

      try {
        const result = await auth.loginUser(email, password);
        return sendJSON(res, 200, { user: result.user, token: result.token });
      } catch (err) {
        return sendJSON(res, 401, { error: err.message });
      }
    }

    if (method === "GET" && pathname === "/api/auth/me") {
      const token = getBearerToken(req);
      const user = auth.verifyToken(token);
      if (!user) return sendJSON(res, 401, { error: "Unauthorized" });
      return sendJSON(res, 200, { user });
    }

    // ── Database introspection (the store behind login/register) ──
    if (method === "GET" && pathname === "/api/db/status") {
      const status = db.getDbStatus();
      status.storageDescription = status.storage === "file"
        ? `Stored as pretty-printed JSON files in: ${status.dataDir}`
        : "In-memory fallback (no writable directory found on this machine)";
      return sendJSON(res, 200, status);
    }

    if (method === "GET" && pathname === "/api/db/users") {
      const users = db
        .getUsersStore()
        .getAll()
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          createdAt: u.createdAt,
          password: u.password ? `${String(u.password).slice(0, 12)}… (bcrypt, 12 rounds)` : "",
        }));
      return sendJSON(res, 200, { users, count: users.length });
    }

    // ── AI model: score a lead ──
    if (method === "POST" && pathname === "/api/ai/score-lead") {
      const body = await readBody(req);
      const lead = normalizeLead(body);
      const scored = await scoring.scoreLead(lead);
      return sendJSON(res, 200, {
        lead: scored,
        model: {
          name: "SmartLeads Behavior Score Model",
          onnxLoaded: !!scoring.getModelPath(),
          onnxBaseScore: scoring.getModelPath() ? "computed by ONNX session" : "50.0 (model.onnx not bundled)",
          blend: "ONNX 40% + 10-factor decomposition 60%",
          tokenSequence: encodeSequence(lead.behavioralSentence),
          seqLen: tokenize(lead.behavioralSentence).length,
        },
      });
    }

    // ── LLM: marketing strategy ──
    if (method === "POST" && pathname === "/api/ai/marketing") {
      const body = await readBody(req);
      const leads = db.getLeadsStore().getAll();
      const result = await generateMarketingStrategy(leads, Boolean(body.assignTasks));
      return sendJSON(res, 200, {
        strategy: result.strategy,
        tasks: result.tasks,
        model: llm.getModel(),
        provider: llm.hasAPIKey() ? "OpenRouter (LLM)" : "Offline fallback (OPENROUTER_API_KEY not set)",
      });
    }

    // ── LLM: lead assistant chat ──
    if (method === "POST" && pathname === "/api/ai/chat") {
      const body = await readBody(req);
      if (!body.query || typeof body.query !== "string") {
        return sendJSON(res, 400, { error: "Query is required" });
      }
      const leads = db.getLeadsStore().getAll();
      const result = await processChatQuery(body.query, leads, Array.isArray(body.history) ? body.history : []);
      return sendJSON(res, 200, {
        message: result.message,
        actions: result.actions,
        model: result.model || llm.getModel(),
        provider:
          result.provider ||
          (llm.hasAPIKey() ? "OpenRouter (LLM)" : "Offline fallback (OPENROUTER_API_KEY not set)"),
      });
    }

    // ── LLM: product review generation ──
    if (method === "POST" && pathname === "/api/ai/reviews") {
      const body = await readBody(req);
      if (!body.productName) {
        return sendJSON(res, 400, { error: "Product name is required" });
      }
      const result = await generateReviews(
        body.productName,
        body.productDescription || "",
        Number(body.count) || 6
      );
      result.model = llm.getModel();
      return sendJSON(res, 200, result);
    }

    // ── Frontend ──
    if (method === "GET" && (pathname === "/" || pathname.startsWith("/frontend") || pathname.includes("."))) {
      return serveStatic(res, pathname);
    }

    sendJSON(res, 404, { error: `Not found: ${method} ${pathname}` });
  } catch (err) {
    sendJSON(res, 500, { error: err.message });
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    sendJSON(res, 500, { error: err.message });
  });
});

server.listen(PORT, () => {
  console.log(`SmartLeads AI + Database server running on http://localhost:${PORT}`);
  console.log(`  Data directory : ${db.getDataDir() || "(in-memory fallback)"}`);
  console.log(`  Model path     : ${scoring.getModelPath() || "(model.onnx not bundled — using base score 50.0)"}`);
  console.log(`  LLM provider   : ${llm.hasAPIKey() ? `OpenRouter (${llm.getModel()})` : "Offline fallbacks (OPENROUTER_API_KEY not set)"}`);
});

module.exports = { server, checkRateLimit, normalizeLead };
