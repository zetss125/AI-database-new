"use strict";
// Smoke test for the SmartLeads AI + Database slice.
// Runs WITHOUT any API key, so every check exercises the offline paths.
// Usage: node tests/smoke.js  (server is started automatically on a test port)

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
let passed = 0;
let failed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    failures.push(name + (detail ? " -> " + detail : ""));
    console.log("  FAIL  " + name + (detail ? " -> " + detail : ""));
  }
}

function section(title) {
  console.log("\n== " + title + " ==");
}

async function main() {
  section("Project structure");
  const requiredFiles = [
    "server.js",
    "package.json",
    ".env.example",
    "src/db.js",
    "src/auth.js",
    "src/tokenizer.js",
    "src/scoring.js",
    "src/llm.js",
    "src/marketing.js",
    "src/chatbot.js",
    "src/reviews.js",
    "frontend/index.html",
    "tests/smoke.js",
    "README.md",
    "VIDEO_SCRIPT.md",
  ];
  for (const f of requiredFiles) {
    check("exists: " + f, fs.existsSync(path.join(ROOT, f)));
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  check("package.json lists bcryptjs", pkg.dependencies && pkg.dependencies["bcryptjs"]);
  check("package.json lists jsonwebtoken", pkg.dependencies && pkg.dependencies["jsonwebtoken"]);

  const html = fs.readFileSync(path.join(ROOT, "frontend", "index.html"), "utf8");
  for (const needle of [
    "data-tab=\"db\"",
    "data-tab=\"ai\"",
    "data-tab=\"llm\"",
    "/api/auth/register",
    "/api/auth/login",
    "/api/ai/score-lead",
    "/api/ai/marketing",
    "/api/ai/chat",
    "/api/ai/reviews",
    "/api/db/status",
  ]) {
    check("index.html references: " + needle, html.includes(needle));
  }

  section("Database unit (PersistentStore on disk)");
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-db-unit-"));
  process.env.SMARTLEADS_DATA_DIR = unitDir;
  delete require.cache[require.resolve(path.join(ROOT, "src", "db.js"))];
  const db = require(path.join(ROOT, "src", "db.js"));
  check("data dir resolves to our temp dir", db.getDataDir() === unitDir);

  const store = new db.PersistentStore("unit-test.json");
  store.add({ id: "a", value: 1 });
  store.addMany([{ id: "b", value: 2 }, { id: "c", value: 3 }]);
  store.flush();
  check("add/addMany stored 3 items", store.count() === 3);
  check("getById works", store.getById("b") && store.getById("b").value === 2);
  const updated = store.update("b", { value: 99 });
  check("update works", updated && updated.value === 99);
  check("delete works", store.delete("a") === true && store.count() === 2);
  check("filter works", store.filter((i) => i.value > 50).length === 1);
  store.flush(); // force pending debounced saves to disk before the "restart" check

  // simulate process restart: fresh instance reading the same file
  const store2 = new db.PersistentStore("unit-test.json");
  check("persistence across restart", store2.count() === 2 && store2.getById("b").value === 99);

  db.seedDemoLeads();
  check("seedDemoLeads wrote 5 leads", db.getLeadsStore().count() === 5);

  section("AI model unit (tokenizer + scoring)");
  const { tokenize, encodeSequence, SEQ_LEN, vocabSize } = require(path.join(ROOT, "src", "tokenizer.js"));
  const scoring = require(path.join(ROOT, "src", "scoring.js"));

  check("vocab is 36 words + pad/unk = 38", vocabSize === 38);
  check("encodeSequence length = 32", encodeSequence("clicked checkout").length === SEQ_LEN);
  check("known words get ids >= 2", encodeSequence("clicked")[0] >= 2);
  check("unknown words map to <unk> id 1", encodeSequence("zzzznotaword")[0] === 1);
  check("short sequences are padded to 0", encodeSequence("")[SEQ_LEN - 1] === 0);
  check("tokenize returns words", Array.isArray(tokenize("clicked checkout")) && tokenize("clicked checkout").length === 2);

  const sampleLead = {
    platform: "instagram",
    urgency: "high",
    date: new Date().toISOString(),
    signals: ["Clicked the checkout link", "Asked about pricing", "Refund policy"],
    behavioralSentence: "Clicked the checkout link and asked about pricing",
  };
  const factors = scoring.computeFactorScores(sampleLead);
  check("10 factors computed", factors.length === 10);
  check("recency factor present", factors.some((f) => f.dimension === "recency"));
  check("channel_strength uses platform", factors.find((f) => f.dimension === "channel_strength").rawValue === 82);
  check("urgency boost applied", factors.find((f) => f.dimension === "urgency_signals").evidence.some((e) => e.includes("HIGH")));
  const scored = await scoring.scoreLead(sampleLead);
  check("final score 0..100", scored.score >= 0 && scored.score <= 100);
  check("priority mapped", ["High", "Medium", "Low"].includes(scored.priority));
  check("confidence 0..1", scored.confidenceLevel >= 0 && scored.confidenceLevel <= 1);
  check("model path lookup returns '' when no model.onnx", scoring.getModelPath() === "");
  check("runModelInference falls back to 50.0", (await scoring.runModelInference([1, 2, 3])) === 50.0);

  section("Auth unit (register/login against the database)");
  const auth = require(path.join(ROOT, "src", "auth.js"));
  const created = await auth.registerUser("Unit Tester", "unit@example.com", "secret123");
  check("register returns user id user_*", created.user.id.startsWith("user_"));
  check("register returns a JWT", typeof created.token === "string" && created.token.split(".").length === 3);
  let dupErr = null;
  try { await auth.registerUser("Other", "unit@example.com", "secret123"); } catch (e) { dupErr = e.message; }
  check("duplicate email rejected with production message", dupErr === "User with this email already exists");
  const usersJson = JSON.parse(fs.readFileSync(path.join(unitDir, "users.json"), "utf8"));
  const storedUser = usersJson.find((u) => u.email === "unit@example.com");
  check("password stored hashed (bcrypt), not plaintext", storedUser && storedUser.password !== "secret123" && storedUser.password.startsWith("$2"));
  const bad = await auth.loginUser("unit@example.com", "wrongpass").catch((e) => e);
  check("wrong password -> Invalid email or password", bad && bad.message === "Invalid email or password");
  const okLogin = await auth.loginUser("unit@example.com", "secret123");
  check("correct login returns token", okLogin.token && okLogin.token.split(".").length === 3);
  const verified = auth.verifyToken(okLogin.token);
  check("verifyToken resolves to the email", verified && verified.email === "unit@example.com");
  check("verifyToken rejects garbage", auth.verifyToken("not.a.token") === null);

  section("LLM offline fallbacks (no API key)");
  const marketing = require(path.join(ROOT, "src", "marketing.js"));
  const strategy = await marketing.generateMarketingStrategy(db.getLeadsStore().getAll(), true);
  check("marketing returns offline strategy mentioning API Key Missing", strategy.strategy.includes("API Key Missing"));
  check("marketing returns default tasks", Array.isArray(strategy.tasks) && strategy.tasks.length === 2);
  const empty = await marketing.generateMarketingStrategy([], true);
  check("marketing handles empty dataset", empty.strategy.includes("No leads available"));

  const chatbot = require(path.join(ROOT, "src", "chatbot.js"));
  const chat = await chatbot.processChatQuery("Who are the hot leads?", []);
  check("chatbot offline message == production string", chat.message === "OpenRouter API Key is missing. Please check your backend configurations.");
  check("chatbot emits NONE action", Array.isArray(chat.actions) && chat.actions[0].type === "NONE");

  const reviews = require(path.join(ROOT, "src", "reviews.js"));
  const reviewRes = await reviews.generateReviews("Test Earbuds", "desc", 5);
  check("reviews fallback provider = local-fallback", reviewRes.provider === "local-fallback");
  check("reviews generated count matches", reviewRes.reviews.length === 5);
  check("reviews summary computed", reviewRes.summary.totalReviews === 5 && reviewRes.summary.averageRating >= 1 && reviewRes.summary.averageRating <= 5);

  section("HTTP API (end-to-end on a test port)");
  const httpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-db-http-"));
  const testPort = 4567;
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    env: { ...process.env, PORT: String(testPort), SMARTLEADS_DATA_DIR: httpDir, OPENROUTER_API_KEY: "" },
    stdio: "ignore",
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));

  const base = "http://127.0.0.1:" + testPort;
  async function post(p, body, token) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  async function get(p, token) {
    const headers = {};
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(base + p, { headers });
    return { status: res.status, data: await res.json() };
  }

  try {
    let r = await post("/api/auth/register", { name: "HTTP Tester", email: "http@example.com", password: "secret123" });
    check("register: 200 + token", r.status === 200 && r.data.token && r.data.token.split(".").length === 3);
    const httpToken = r.data.token;

    r = await post("/api/auth/register", { name: "X", email: "http@example.com", password: "secret123" });
    check("register duplicate: 400 + exact message", r.status === 400 && r.data.error === "User with this email already exists");

    r = await post("/api/auth/register", { name: "X", email: "x@example.com", password: "123" });
    check("register short password: 400 + exact message", r.status === 400 && r.data.error === "Password must be at least 6 characters");

    r = await post("/api/auth/register", { name: "", email: "", password: "" });
    check("register missing fields: 400 + exact message", r.status === 400 && r.data.error === "Name, email, and password are required");

    r = await post("/api/auth/login", { email: "http@example.com", password: "wrongpass" });
    check("login bad creds: 401 + exact message", r.status === 401 && r.data.error === "Invalid email or password");

    r = await post("/api/auth/login", { email: "http@example.com", password: "secret123" });
    check("login good creds: 200 + token", r.status === 200 && r.data.token);

    r = await post("/api/auth/login", { email: "", password: "" });
    check("login missing fields: 400 + exact message", r.status === 400 && r.data.error === "Email and password are required");

    r = await get("/api/auth/me", httpToken);
    check("auth/me with token: 200 + email", r.status === 200 && r.data.user.email === "http@example.com");
    r = await get("/api/auth/me", "garbage");
    check("auth/me bad token: 401", r.status === 401);

    r = await get("/api/db/status");
    check("db/status: file storage + users count >= 1", r.status === 200 && r.data.storage === "file" && r.data.collections.users.count >= 1);

    r = await get("/api/db/users");
    check("db/users: hashed passwords exposed, no plaintext", r.status === 200 && r.data.users.every((u) => !u.password.includes(u.name.toLowerCase()) && u.password.includes("bcrypt")));

    r = await post("/api/ai/score-lead", { platform: "instagram", urgency: "high", signals: ["Clicked checkout", "Asked pricing"], behavioralSentence: "Clicked checkout and asked pricing" });
    check("score-lead: 200 + score + 10 factors", r.status === 200 && r.data.lead.score >= 0 && r.data.lead.scoreBreakdown.length === 10);

    r = await post("/api/ai/marketing", { assignTasks: true });
    check("marketing endpoint: offline strategy", r.status === 200 && r.data.strategy.includes("API Key Missing") && r.data.provider.includes("Offline"));

    r = await post("/api/ai/chat", { query: "summarize the leads" });
    check("chat endpoint: offline missing-key message", r.status === 200 && r.data.message.includes("OpenRouter API Key is missing"));

    r = await post("/api/ai/reviews", { productName: "Earbuds", count: 4 });
    check("reviews endpoint: local fallback + 4 reviews", r.status === 200 && r.data.reviews.length === 4 && r.data.provider === "local-fallback");

    // persistence proof: users.json exists in the server's data dir on disk
    check("HTTP registered users persisted to users.json", fs.existsSync(path.join(httpDir, "users.json")));
  } finally {
    child.kill();
  }

  // final housekeeping
  try { fs.rmSync(unitDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(httpDir, { recursive: true, force: true }); } catch {}

  console.log("\n===== " + passed + " passed, " + failed + " failed =====");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("Smoke test crashed:", err);
  process.exit(1);
});
