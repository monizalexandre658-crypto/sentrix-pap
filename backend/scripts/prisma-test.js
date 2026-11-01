#!/usr/bin/env node
// Helper: runs any prisma command against sentrix_test.
// Usage: node scripts/prisma-test.js <prisma args...>
// e.g.:  node scripts/prisma-test.js migrate status
//        node scripts/prisma-test.js migrate dev --name add_telemetry
"use strict";
require("dotenv").config();

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL not set"); process.exit(1); }

let testUrl;
try {
  const u = new URL(url);
  const dbName = u.pathname.replace(/^\//, "");
  if (dbName !== "sentrix_test") {
    u.pathname = "/sentrix_test";
  }
  testUrl = u.toString();
} catch (e) {
  console.error("Cannot parse DATABASE_URL:", e.message);
  process.exit(1);
}

const { spawnSync } = require("child_process");
const args = process.argv.slice(2);

const result = spawnSync("npx", ["prisma", ...args], {
  env: { ...process.env, DATABASE_URL: testUrl },
  stdio: "inherit",
  shell: true,
  cwd: process.cwd(),
});

process.exit(result.status ?? 1);
