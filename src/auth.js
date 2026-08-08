"use strict";
// Ported from src/lib/auth.ts (identical logic) against the on-disk users store.
// Registration/login read and write the "users" collection in the database
// (users.json). Passwords are stored as bcrypt hashes (12 rounds) and a signed
// JWT is returned that expires after 7 days.

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { getUsersStore } = require("./db");

function getJwtSecret() {
  const secret = process.env.JWT_SECRET || "smartleads-dev-jwt-secret-change-me";
  return secret;
}

async function registerUser(name, email, password) {
  const store = getUsersStore();
  const normalizedEmail = String(email).trim().toLowerCase();

  const existing =
    store.getById(normalizedEmail) ||
    store.getAll().find((u) => String(u.email).toLowerCase() === normalizedEmail);
  if (existing) {
    throw new Error("User with this email already exists");
  }

  const hashedPassword = await bcrypt.hash(password, 12);
  const id = `user_${Date.now()}_${crypto.randomBytes(8).toString("hex")}`;
  const createdAt = new Date().toISOString();

  store.add({ id, name, email: normalizedEmail, password: hashedPassword, createdAt });
  store.flush();

  const token = jwt.sign({ id, email: normalizedEmail, name }, getJwtSecret(), {
    expiresIn: "7d",
  });

  return { user: { id, name, email: normalizedEmail, createdAt }, token };
}

async function loginUser(email, password) {
  const store = getUsersStore();
  const normalizedEmail = String(email).trim().toLowerCase();

  const user = store
    .getAll()
    .find((u) => String(u.email).toLowerCase() === normalizedEmail);
  if (!user) {
    throw new Error("Invalid email or password");
  }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    throw new Error("Invalid email or password");
  }

  const token = jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    getJwtSecret(),
    { expiresIn: "7d" }
  );

  return {
    user: { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt },
    token,
  };
}

function verifyToken(token) {
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    return { id: decoded.id, email: decoded.email, name: decoded.name };
  } catch {
    return null;
  }
}

module.exports = { registerUser, loginUser, verifyToken, getJwtSecret };
