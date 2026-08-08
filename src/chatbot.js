"use strict";
// Ported from src/lib/chatbot.ts (identical logic).
// The SmartLeads BI Lead Assistant: answers natural-language questions about the
// lead dataset and emits structured actions (FILTER / UPDATE_STATUS /
// RESET_FILTERS / NONE). Customer emails and phones are always redacted as
// "[redacted]" before anything is sent to the LLM. Uses the LLM when an API key
// is configured, otherwise returns a clear offline message.

const llm = require("./llm");

const MISSING_KEY_MESSAGE =
  "OpenRouter API Key is missing. Please check your backend configurations.";

function summarizeLeadStats(leads) {
  const total = leads.length;
  const high = leads.filter((l) => l.priority === "High").length;
  const medium = leads.filter((l) => l.priority === "Medium").length;
  const low = leads.filter((l) => l.priority === "Low").length;
  const contacted = leads.filter((l) => l.contacted).length;
  const uncontacted = total - contacted;
  const platforms = leads.reduce((acc, lead) => {
    const key = String(lead.platform || "unknown").trim() || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const topPlatform = Object.entries(platforms)
    .sort((a, b) => b[1] - a[1])
    .map(([plat]) => plat)[0] || "none";

  return { total, high, medium, low, contacted, uncontacted, topPlatform, platforms };
}

function buildOfflineChatResponse(userQuery, leads) {
  const stats = summarizeLeadStats(leads);
  const q = String(userQuery || "").toLowerCase();
  const platformText = Object.entries(stats.platforms)
    .map(([plat, count]) => `${plat}: ${count}`)
    .join(", ");

  if (q.includes("hot lead") || q.includes("high priority") || q.includes("top lead") || q.includes("urgent")) {
    return {
      message: `OpenRouter is unavailable right now. Based on the lead dataset, there are ${stats.high} high-priority leads out of ${stats.total}. The largest source is ${stats.topPlatform}, and ${stats.uncontacted} leads remain uncontacted.`,
      actions: [{ type: "NONE" }],
    };
  }

  if (q.includes("contacted") || q.includes("uncontacted") || q.includes("follow up") || q.includes("reach")) {
    return {
      message: `OpenRouter is unavailable right now. The lead dataset contains ${stats.contacted} contacted leads and ${stats.uncontacted} uncontacted leads. Focus outreach on the ${stats.uncontacted} uncontacted leads.`,
      actions: [{ type: "NONE" }],
    };
  }

  if (q.includes("platform") || q.includes("channel") || q.includes("social") || q.includes("email")) {
    return {
      message: `OpenRouter is unavailable right now. Lead volume by platform: ${platformText}. Prioritize the largest platforms for outreach.`,
      actions: [{ type: "NONE" }],
    };
  }

  return {
    message: `OpenRouter is unavailable right now. Here is a summary of the current lead dataset: ${stats.total} total leads, ${stats.high} high priority, ${stats.medium} medium priority, ${stats.low} low priority, and ${stats.uncontacted} remain uncontacted.`,
    actions: [{ type: "NONE" }],
  };
}

async function processChatQuery(userQuery, leads, chatHistory = []) {
  const apiKey = process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    return {
      message: MISSING_KEY_MESSAGE,
      actions: [{ type: "NONE" }],
    };
  }

  const leadDataForLLM = leads.map((l) => ({
    id: l.id,
    name: l.name,
    email: l.email ? "[redacted]" : "",
    phone: l.phone ? "[redacted]" : "",
    platform: l.platform,
    score: l.score,
    priority: l.priority,
    urgency: l.urgency,
    signals: l.signals,
    date: l.date,
    contacted: l.contacted,
  }));

  const systemPrompt = `You are the SmartLeads BI Lead Assistant. You help small/medium retailers query, analyze, and manage their lead datasets.
You have access to the following lead dataset:
${JSON.stringify(leadDataForLLM)}

Privacy: Customer email addresses and phone numbers are redacted as "[redacted]". Never attempt to guess, reveal, or reconstruct them in your responses, and do not include them in any output.

Your task is to:
1. Answer questions in natural language (summarize, analyze patterns, compare platforms, etc.).
2. Generate structural instructions (actions) when the user wants to filter, update contact status, or clear filters.

You MUST respond strictly in the following JSON format:
{
  "message": "Your conversational answer here. No emojis.",
  "actions": [
    {
      "type": "FILTER" | "UPDATE_STATUS" | "RESET_FILTERS" | "NONE",
      "payload": <any payload for the action>
    }
  ]
}

Action Specifications:
- FILTER: For queries like "show me leads with score above 80", set type "FILTER" and payload: { "field": "score", "operator": "gt", "value": 80 } (or operator "lt", "eq", or for dates).
- UPDATE_STATUS: For queries like "mark all leads from Texas/with score above 90/named Rawad as contacted", set type "UPDATE_STATUS" and payload: { "ids": ["id1", "id2"], "contacted": true }. You must scan the lead dataset yourself to select the correct lead IDs that match the criteria.
- RESET_FILTERS: For queries like "show all leads" or "clear filters", set type "RESET_FILTERS".
- NONE: For general questions or summaries, set type "NONE".

Remember: DO NOT include emojis. Return only the raw JSON.`;

  try {
    const messages = [
      { role: "system", content: systemPrompt },
      ...chatHistory.slice(-6),
      { role: "user", content: userQuery },
    ];

    const parsed = await llm.chatCompletionJSON({
      messages,
      temperature: 0.2,
    });
    return parsed;
  } catch (error) {
    console.error("LLM chat request failed:", error);
    return {
      ...buildOfflineChatResponse(userQuery, leads),
      provider: "Offline fallback (OpenRouter unavailable)",
    };
  }
}

module.exports = { processChatQuery, MISSING_KEY_MESSAGE };
