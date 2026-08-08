# SmartLeads BI — AI Models, LLM & Database

This slice of the SmartLeads BI capstone covers **three features only**:

1. **AI models** — the lead behavior scoring model (tokenizer + ONNX + a 10-dimensional factor decomposition that produces one 0–100 score per lead).
2. **LLM** — the OpenRouter-based large language model integration behind the Lead Assistant chat, the marketing strategy generator, and AI review generation (with deterministic offline fallbacks so it always works).
3. **Database for login/registration** — a real, file-persisted JSON database (`users.json`) that the register/login pages read and write, storing passwords as bcrypt hashes (12 rounds) and returning 7-day signed JWTs.

Everything else in the full app (leads pipeline, social mock, reviews panel, marketing dashboard, settings) is intentionally **not** included here.

## Quick start

```bash
npm install        # bcryptjs + jsonwebtoken only
npm start          # http://localhost:4050
```

Open `http://localhost:4050` and use the three tabs:
- **Accounts & Database** — register a user, log in, and watch the user land in the live database (storage path, row counts, and the bcrypt-hashed password column).
- **AI Models** — type behavioral signals, pick a platform/urgency, run the model, and inspect the 32-token sequence, the ONNX base score, the final blended score, and the full 10-factor breakdown.
- **LLM Assistant** — ask the lead assistant about the seeded dataset, generate a marketing strategy + tasks, and generate AI product reviews.

## Feature details

### 1. AI models (`src/tokenizer.js`, `src/scoring.js`)
- A 36-word vocabulary plus `<pad>`/`<unk>` encodes behavioral signals into a fixed **32-token** sequence (`SEQ_LEN = 32`).
- `runModelInference` loads `backend/assets/model.onnx` (or `assets/model.onnx`) via `onnxruntime-node` when available. Like the production app on serverless (Vercel) hosting, when the ONNX runtime or model file is absent it falls back to a base score of **50.0** — the app stays fully functional.
- The final score blends **ONNX 40% + factor decomposition 60%** across ten retail-theory factors (Purchase Intent, Product Engagement, Urgency, Social Proof, Price Sensitivity, Quality Resistance, Brand Affinity, Recency, Channel Strength, Sizing/Fit Interest). Each factor contributes raw value × weight, with evidence and a trend.
- Output includes `finalScore`, `priority` (High/Medium/Low), `confidenceLevel`, `trendLine`, and `recommendedAction` — exactly the production `ScoringResult`.

### 2. LLM (`src/llm.js`, `src/marketing.js`, `src/chatbot.js`, `src/reviews.js`)
- `llm.js` wraps the **OpenRouter Chat Completions API** using Node's built-in `fetch` (zero extra dependency). Model defaults to `openai/gpt-oss-20b:free` (`OPENROUTER_MODEL`).
- **Lead Assistant** (`chatbot.js`): the system prompt loads the lead dataset with emails/phones redacted as `"[redacted]"` and demands strict JSON `{ "message": …, "actions": […] }` with `FILTER` / `UPDATE_STATUS` / `RESET_FILTERS` / `NONE`. Without a key it returns the production string: *"OpenRouter API Key is missing. Please check your backend configurations."*
- **Marketing strategy** (`marketing.js`): builds an analytics summary from the dataset and asks the LLM for a Markdown strategy + task list; without a key it returns a deterministic offline strategy and default tasks.
- **Reviews** (`reviews.js`): LLM-generated 1–5 star reviews with summary; falls back to a local deterministic generator.

To turn the LLM on, add your key. The server auto-loads a `.env` file at startup
(zero-dependency loader — no dotenv install needed):

1. Get a free API key from your OpenRouter account: `https://openrouter.ai/settings/keys`
2. Copy `.env.example` to `.env` and paste the key in:

```bash
copy .env.example .env    # then edit .env, or just:
echo OPENROUTER_API_KEY=sk-or-v1-xxxx > .env
npm start
```

Or set it as an environment variable instead:

```bash
OPENROUTER_API_KEY=sk-or-v1-xxxx npm start
```

Without a key the Lead Assistant returns *"OpenRouter API Key is missing. Please
check your backend configurations."* and the other LLM features use their
offline fallbacks — that is the designed behavior, so the demo never breaks.

### 3. Login/registration database (`src/db.js`, `src/auth.js`)
- `db.js` ports `persistentStore.ts` verbatim: a `PersistentStore` class backed by pretty-printed JSON files with a debounced 100 ms save, an in-memory fallback, and the same directory resolution order: `SMARTLEADS_DATA_DIR` → `os.tmpdir()/smartleads-data` → `cwd/.smartleads-data` (each probed for writability).
- Collections: `users.json` (login/registration), `leads.json` (seeded demo data the AI/LLM use), `events.json`.
- `auth.js` ports `auth.ts`: email normalization, duplicate check, **bcrypt hash with 12 rounds**, `user_<ts>_<hex>` ids, and a JWT signed with `JWT_SECRET` that expires in **7 days**.
- API routes replicate the production validation and status codes exactly: `"Name, email, and password are required"`, `"Password must be at least 6 characters"`, `"User with this email already exists"`, `"Email and password are required"`, `"Invalid email or password"` (401), plus per-IP rate limits (5 register/min, 10 login/min).

## API endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create account → bcrypt hash into `users.json` → 7-day JWT |
| POST | `/api/auth/login` | Verify password against hash → 7-day JWT |
| GET | `/api/auth/me` | Verify a `Bearer` token |
| GET | `/api/db/status` | Live database info (storage mode, data dir, collection counts) |
| GET | `/api/db/users` | Stored users with hashed-password preview |
| POST | `/api/ai/score-lead` | Run the AI model on a lead → score + factor breakdown |
| POST | `/api/ai/marketing` | LLM marketing strategy + tasks |
| POST | `/api/ai/chat` | LLM lead assistant (redacted PII, structured actions) |
| POST | `/api/ai/reviews` | LLM product review generation + summary |

## Configuration (`/.env.example`)

The server reads these from the environment and also auto-loads a `.env` file in
the project root if present (real env vars always win).

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4050` | API/UI port |
| `JWT_SECRET` | dev default | Signs login/register JWTs |
| `OPENROUTER_API_KEY` | *(empty)* | Enables the live LLM; fallbacks run without it |
| `OPENROUTER_MODEL` | `openai/gpt-oss-20b:free` | LLM model through OpenRouter |
| `SMARTLEADS_DATA_DIR` | auto-detect | Where the JSON database files live |

## Tests

```bash
npm test
```

Runs `tests/smoke.js`: project structure, on-disk `PersistentStore` persistence across "restarts", bcrypt + JWT auth against `users.json`, tokenizer/scoring units, all LLM offline fallbacks, and a full end-to-end HTTP run (register → duplicate → short password → bad login → good login → `/auth/me` → db status → scoring → marketing → chat → reviews) on a throwaway port and temp data directory.

## Project structure

```
server.js            # zero-dependency API server + static UI (port 4050)
src/
  db.js              # PersistentStore (file DB + memory fallback) — the auth database
  auth.js            # register / login / verifyToken (bcrypt-12 + 7-day JWT)
  tokenizer.js       # 36-word vocab, SEQ_LEN 32, pad/unk
  scoring.js         # ONNX hook + 10-factor decomposition → 0-100 score
  llm.js             # OpenRouter wrapper (fetch-based)
  marketing.js       # LLM marketing strategy (+ offline fallback)
  chatbot.js         # LLM lead assistant with [redacted] PII (+ offline fallback)
  reviews.js         # LLM review generation (+ local fallback)
frontend/index.html  # demo UI: Accounts & Database · AI Models · LLM Assistant
tests/smoke.js       # automated verification
```
