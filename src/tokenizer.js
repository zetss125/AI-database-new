"use strict";
// Ported from src/lib/tokenizer.ts (identical logic).
// Simple deterministic tokenizer used to feed behavioral lead signals into the
// scoring model. Sequences are padded/truncated to SEQ_LEN (32) tokens and
// encoded into vocab ids so the model can produce a single quality score.

const VOCAB = [
  "clicked",
  "checkout",
  "asked",
  "pricing",
  "purchase",
  "signed",
  "booked",
  "call",
  "visit",
  "downloaded",
  "subscribed",
  "price",
  "discount",
  "shipping",
  "refund",
  "return",
  "availability",
  "custom",
  "samples",
  "wholesale",
  "bulk",
  "instagram",
  "facebook",
  "tiktok",
  "google",
  "ads",
  "page",
  "product",
  "cart",
  "email",
  "reply",
  "contact",
  "referred",
  "promotion",
  "follow",
  "like",
];

const PAD_ID = 0; // "<pad>"
const UNK_ID = 1; // "<unk>"
const SEQ_LEN = 32;

function tokenize(text) {
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return tokens;
}

function encodeSequence(text) {
  const tokens = tokenize(text);
  const ids = tokens.map((tok) => {
    const idx = VOCAB.indexOf(tok);
    return idx === -1 ? UNK_ID : idx + 2;
  });
  while (ids.length < SEQ_LEN) ids.push(PAD_ID);
  return ids.slice(0, SEQ_LEN);
}

module.exports = {
  VOCAB,
  PAD_ID,
  UNK_ID,
  SEQ_LEN,
  tokenize,
  encodeSequence,
  vocabSize: VOCAB.length + 2,
};
