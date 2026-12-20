const fs = require("fs");
const path = require("path");
const { hashPassword } = require("./passwords");

const rosterPath = process.argv[2];
const outputPath = process.argv[3]
  || process.env.USERS_PATH
  || path.join(__dirname, "data", "users.json");

if (!rosterPath) {
  console.error("Usage: node seed-users.js <roster.json> [users.json]");
  process.exit(1);
}

const roster = JSON.parse(fs.readFileSync(rosterPath, "utf-8"));

if (!Array.isArray(roster) || roster.length === 0) {
  throw new Error("Roster must be a non-empty array");
}

const seenIds = new Set();
const users = roster.map((entry, index) => {
  const userId = typeof entry?.userId === "string" ? entry.userId.trim() : "";
  const name = typeof entry?.name === "string" ? entry.name.trim() : "";
  const password = entry?.password;

  if (!userId || !name || typeof password !== "string" || password.length < 8) {
    throw new Error(`Roster entry ${index + 1} needs userId, name and a password of at least 8 characters`);
  }
  if (seenIds.has(userId)) {
    throw new Error(`Duplicate userId in roster: ${userId}`);
  }
  seenIds.add(userId);

  return { userId, name, passwordHash: hashPassword(password) };
});

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(users, null, 2));
console.log(`Wrote ${users.length} users to ${outputPath}`);
