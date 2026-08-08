"use strict";
// Ported from the OpenRouter integration in src/lib/marketing.ts / chatbot.ts /
// the reviews route. Wraps the OpenRouter Chat Completions API using Node's
// built-in fetch (no extra dependency). If no OPENROUTER_API_KEY is set, callers
// use their deterministic offline fallbacks so the app always works.

const DEFAULT_TIMEOUT_MS = Number(process.env.OPENROUTER_TIMEOUT_MS) || 120000;

function hasAPIKey() {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

function getModel() {
  return process.env.OPENROUTER_MODEL || "openai/gpt-oss-20b:free";
}

async function chatCompletion({ messages, temperature = 0.3, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set");
  }

  let response;
  try {
    response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: getModel(),
        messages,
        temperature,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error(`LLM request timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  if (!response.ok) {
    let bodyText;
    try {
      bodyText = await response.text();
    } catch {
      bodyText = "<unable to read response body>";
    }
    throw new Error(`LLM request failed with status ${response.status}: ${bodyText}`);
  }

  const data = await response.json();
  let content = (data?.choices?.[0]?.message?.content || "").trim();
  if (content.startsWith("```")) {
    content = content.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  }
  return { model: getModel(), content };
}

async function chatCompletionJSON({ messages, temperature = 0.3, timeoutMs = 120000 }) {
  const { content } = await chatCompletion({ messages, temperature, timeoutMs });
  return JSON.parse(content);
}

module.exports = { chatCompletion, chatCompletionJSON, hasAPIKey, getModel };
