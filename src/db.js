"use strict";
// Ported from src/lib/persistentStore.ts (identical logic).
// This is the database behind the login and registration pages (users.json),
// plus the collections the AI/LLM features read from (leads.json, events.json).
//
// Vercel serverless has a read-only filesystem except /tmp.
// Fall back to /tmp, then to in-memory if nothing is writable.

const fs = require("fs");
const path = require("path");
const os = require("os");

function resolveDataDir() {
  const candidates = [
    process.env.SMARTLEADS_DATA_DIR,
    path.join(os.tmpdir(), "smartleads-data"),
    path.join(process.cwd(), ".smartleads-data"),
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      // Verify it is actually writable
      const probe = path.join(dir, `.probe-${Date.now()}`);
      fs.writeFileSync(probe, "ok", "utf8");
      fs.unlinkSync(probe);
      return dir;
    } catch {
      // Not writable, try next candidate
    }
  }

  return "";
}

let DATA_DIR = resolveDataDir();
let useMemoryFallback = DATA_DIR === "";

function setDataDir(dir) {
  DATA_DIR = dir;
  useMemoryFallback = DATA_DIR === "";
}

function ensureDataDir() {
  if (useMemoryFallback) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch {
    useMemoryFallback = true;
  }
}

class PersistentStore {
  constructor(filename) {
    this.filePath = DATA_DIR ? path.join(DATA_DIR, filename) : "";
    this.memory = [];
    this.cache = null;
    this.writeTimer = null;
  }

  load() {
    if (useMemoryFallback) return [...this.memory];
    if (this.cache !== null) return [...this.cache];

    try {
      if (this.filePath && fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        this.cache = JSON.parse(raw);
        return [...this.cache];
      }
    } catch {
      // Corrupted or unreadable file, start fresh
    }

    this.cache = [];
    return [];
  }

  scheduleSave() {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.flushToDisk();
    }, 100);
  }

  flushToDisk() {
    if (useMemoryFallback) return;
    try {
      ensureDataDir();
      const data = JSON.stringify(this.cache || [], null, 2);
      fs.writeFileSync(this.filePath, data, "utf8");
    } catch {
      useMemoryFallback = true;
    }
  }

  getAll() {
    return this.load();
  }

  getById(id) {
    const items = this.load();
    return items.find((item) => item.id === id);
  }

  add(item) {
    if (useMemoryFallback) {
      this.memory = [item, ...this.memory];
      return;
    }
    this.load();
    this.cache = [item, ...(this.cache || [])];
    this.scheduleSave();
  }

  addMany(items) {
    if (useMemoryFallback) {
      this.memory = [...items, ...this.memory];
      return;
    }
    this.load();
    this.cache = [...items, ...(this.cache || [])];
    this.scheduleSave();
  }

  set(items) {
    if (useMemoryFallback) {
      this.memory = [...items];
      return;
    }
    this.cache = [...items];
    this.scheduleSave();
  }

  update(id, patch) {
    if (useMemoryFallback) {
      const index = this.memory.findIndex((item) => item.id === id);
      if (index === -1) return null;
      this.memory[index] = { ...this.memory[index], ...patch };
      return { ...this.memory[index] };
    }
    this.load();
    if (!this.cache) return null;

    const index = this.cache.findIndex((item) => item.id === id);
    if (index === -1) return null;

    this.cache[index] = { ...this.cache[index], ...patch };
    this.scheduleSave();
    return { ...this.cache[index] };
  }

  updateMany(ids, patch) {
    if (useMemoryFallback) {
      this.memory.forEach((item, i) => {
        if (item.id && ids.includes(item.id)) {
          this.memory[i] = { ...item, ...patch };
        }
      });
      return;
    }
    this.load();
    if (!this.cache) return;

    this.cache.forEach((item, i) => {
      if (item.id && ids.includes(item.id)) {
        this.cache[i] = { ...item, ...patch };
      }
    });
    this.scheduleSave();
  }

  delete(id) {
    if (useMemoryFallback) {
      const initialLength = this.memory.length;
      this.memory = this.memory.filter((item) => item.id !== id);
      return this.memory.length !== initialLength;
    }
    this.load();
    if (!this.cache) return false;

    const initialLength = this.cache.length;
    this.cache = this.cache.filter((item) => item.id !== id);
    if (this.cache.length !== initialLength) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  count() {
    return this.load().length;
  }

  filter(predicate) {
    return this.load().filter(predicate);
  }

  clear() {
    if (useMemoryFallback) {
      this.memory = [];
      return;
    }
    this.cache = [];
    this.scheduleSave();
  }

  flush() {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.flushToDisk();
  }

  trim(maxItems) {
    this.load();
    if (this.cache && this.cache.length > maxItems) {
      this.cache = this.cache.slice(0, maxItems);
      this.scheduleSave();
    }
    if (useMemoryFallback && this.memory.length > maxItems) {
      this.memory = this.memory.slice(0, maxItems);
    }
  }
}

// Singleton instances for the collections used by the AI / LLM / auth features
let leadsStore = null;
let eventsStore = null;
let usersStore = null;

function getLeadsStore() {
  if (!leadsStore) leadsStore = new PersistentStore("leads.json");
  return leadsStore;
}

function getEventsStore() {
  if (!eventsStore) eventsStore = new PersistentStore("events.json");
  return eventsStore;
}

function getUsersStore() {
  if (!usersStore) usersStore = new PersistentStore("users.json");
  return usersStore;
}

function seedDemoLeads() {
  const store = getLeadsStore();
  if (store.count() > 0) return;

  const now = new Date();
  const dateStr = (daysAgo) =>
    new Date(now.getTime() - daysAgo * 86400000).toISOString();

  const demoLeads = [
    {
      id: "lead_emma",
      name: "Emma Torres",
      email: "emma.t@example.com",
      phone: "+1-555-0104",
      platform: "instagram",
      contacted: true,
      date: dateStr(1),
      score: 82,
      priority: "hot",
      signals: [
        "Clicked the checkout link 3 times today",
        "Asked about pricing and refund policy",
        "Messaged at 9:02 PM",
        "Has a high follower count",
        "Very engaged with stories",
      ],
    },
    {
      id: "lead_liam",
      name: "Liam Chen",
      email: "liam.c@example.com",
      phone: "+1-555-0142",
      platform: "facebook",
      contacted: false,
      date: dateStr(2),
      score: 74,
      priority: "warm",
      signals: ["Asked about wholesale", "Commented on a few ads", "Left a like"],
    },
    {
      id: "lead_sophia",
      name: "Sophia Miller",
      email: "sophia.m@example.com",
      phone: "+1-555-0177",
      platform: "google-ads",
      contacted: false,
      date: dateStr(3),
      score: 61,
      priority: "warm",
      signals: ["Visited product page", "Subscribed to newsletter"],
    },
    {
      id: "lead_noah",
      name: "Noah Patel",
      email: "noah.p@example.com",
      phone: "+1-555-0193",
      platform: "tiktok",
      contacted: false,
      date: dateStr(4),
      score: 47,
      priority: "cold",
      signals: ["Commented on a video", "Followed the account"],
    },
    {
      id: "lead_ava",
      name: "Ava Johnson",
      email: "ava.j@example.com",
      phone: "+1-555-0119",
      platform: "instagram",
      contacted: true,
      date: dateStr(5),
      score: 88,
      priority: "hot",
      signals: [
        "Sent a direct message asking for availability",
        "Asked for a custom order",
        "Shared a story mention",
      ],
    },
  ];

  store.addMany(demoLeads);
  store.flush();
}

function getDbStatus() {
  const users = getUsersStore();
  const leads = getLeadsStore();
  const events = getEventsStore();
  return {
    dataDir: DATA_DIR || "(in-memory fallback - no writable directory found)",
    storage: useMemoryFallback ? "memory" : "file",
    collections: {
      users: { count: users.count(), filename: "users.json" },
      leads: { count: leads.count(), filename: "leads.json" },
      events: { count: events.count(), filename: "events.json" },
    },
  };
}

module.exports = {
  PersistentStore,
  getLeadsStore,
  getEventsStore,
  getUsersStore,
  seedDemoLeads,
  getDbStatus,
  setDataDir,
  isMemoryFallback: () => useMemoryFallback,
  getDataDir: () => DATA_DIR,
};
