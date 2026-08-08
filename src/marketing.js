"use strict";
// Ported from src/lib/marketing.ts (identical logic).
// Generates a marketing strategy for the scored lead dataset. Uses the LLM
// (OpenRouter) when an API key is configured, otherwise returns a deterministic
// offline strategy built from the dataset so the feature always works.

const llm = require("./llm");

async function generateMarketingStrategy(leads, assignTasks) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const model = process.env.OPENROUTER_MODEL || "openai/gpt-oss-20b:free";

  if (!leads || leads.length === 0) {
    return {
      strategy: "No leads available to generate a marketing strategy. Please upload a dataset first.",
      tasks: [],
    };
  }

  const total = leads.length;
  const highCount = leads.filter((l) => l.priority === "High").length;
  const medCount = leads.filter((l) => l.priority === "Medium").length;
  const lowCount = leads.filter((l) => l.priority === "Low").length;

  const platforms = {};
  const signalCounts = {};
  let highUrgencyCount = 0;

  leads.forEach((l) => {
    const plat = l.platform.toLowerCase();
    platforms[plat] = (platforms[plat] || 0) + 1;
    if (l.urgency === "high") highUrgencyCount++;
    (l.signals || []).forEach((sig) => {
      const s = sig.toLowerCase();
      signalCounts[s] = (signalCounts[s] || 0) + 1;
    });
  });

  const topSignals = Object.entries(signalCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sig, count]) => `${sig} (x${count})`)
    .join(", ");

  const topPlatforms = Object.entries(platforms)
    .sort((a, b) => b[1] - a[1])
    .map(([plat, count]) => `${plat}: ${count}`)
    .join(", ");

  const analyticsSummary = `
- Total Leads: ${total}
- High Priority (score 80+): ${highCount}
- Medium Priority (score 45-79): ${medCount}
- Low Priority (score <45): ${lowCount}
- High Urgency Intent Leads: ${highUrgencyCount}
- Top Platforms: ${topPlatforms}
- Top Behavioral Signals: ${topSignals}
  `.trim();

  if (!apiKey) {
    return {
      strategy: `### Basic Marketing Strategy (API Key Missing)

**Lead Distribution:**
- High priority leads: ${highCount}
- Medium priority leads: ${medCount}
- Low priority leads: ${lowCount}

**Outreach Recommendations:**
1. Direct DM outreach on dominant channels: ${topPlatforms}.
2. Focus on top user triggers: ${topSignals}.
3. Prioritize high urgency leads immediately.`,
      tasks: assignTasks
        ? [
            { id: "task-1", assignee: "Sarah", title: "Reach out to high-intent leads on Instagram/Facebook", priority: "High", completed: false },
            { id: "task-2", assignee: "David", title: "Create custom sizing/fit posts to address common user queries", priority: "Medium", completed: false },
          ]
        : [],
    };
  }

  const prompt = `You are an expert retail marketing strategist. Analyze the following lead summary and generate a comprehensive marketing plan and task assignments for a sales and marketing team.

Retail Lead Analytics Summary:
${analyticsSummary}

Available team members for task assignment:
- Sarah (Outreach & Direct Sales Representative)
- David (Social Media & Content Creator)
- Alex (Marketing Automation Specialist)

Generate the strategy and task list. You MUST respond strictly in the following JSON format:
{
  "strategy": "Your detailed marketing strategy. Use Markdown sections, tables, lists, and clear outreach channels, messaging angles, and timing recommendations. NO EMOJIS.",
  "tasks": [
    {
      "id": "unique-task-string",
      "assignee": "Sarah" | "David" | "Alex",
      "title": "Clear action-oriented task description",
      "priority": "High" | "Medium" | "Low",
      "completed": false
    }
  ]
}

Instructions:
- The strategy must analyze score distributions and top channels.
- Give Sarah direct sales outreach tasks, David content creation tasks, and Alex automation or setup tasks.
- If assignTasks is false, you should return an empty array [] for "tasks" in the JSON.
- DO NOT use any emojis in the strategy text or tasks.
- Return ONLY raw JSON.`;

  try {
    const parsed = await llm.chatCompletionJSON({
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
    });

    if (!assignTasks) {
      parsed.tasks = [];
    }

    return parsed;
  } catch (error) {
    console.error("LLM marketing request failed:", error);
    return {
      strategy: `### Marketing Strategy Fallback

The LLM request could not be completed right now (${error.message}). Use the following fallback strategy based on the available lead analytics.

**Lead Distribution:**
- High priority leads: ${highCount}
- Medium priority leads: ${medCount}
- Low priority leads: ${lowCount}

**Outreach Recommendations:**
1. Prioritize direct outreach on dominant channels: ${topPlatforms}.
2. Lean into the most frequent signals: ${topSignals}.
3. Address high urgency leads immediately with follow-up messaging.
`,
      tasks: assignTasks
        ? [
            { id: "task-1", assignee: "Sarah", title: "Reach out to high-intent leads on Instagram/Facebook", priority: "High", completed: false },
            { id: "task-2", assignee: "David", title: "Create custom sizing/fit posts to address common user queries", priority: "Medium", completed: false },
          ]
        : [],
    };
  }
}

module.exports = { generateMarketingStrategy };
