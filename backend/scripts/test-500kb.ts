import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
dotenvConfig({ path: resolve(__dirname, "../.env.test"), override: true });

const rawUrl = process.env.DATABASE_URL!;
const u = new URL(rawUrl);
u.pathname = "/sentrix_test";
process.env.DATABASE_URL = u.toString();
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt";

import { getRedis } from "../src/lib/redis";
import { createServer } from "http";
import type { AddressInfo } from "net";

(async () => {
  const redis = getRedis();
  if (redis.status === "wait") await redis.connect();
  await new Promise<void>((res) => {
    if (redis.status === "ready") res();
    else redis.once("ready", () => res());
  });

  const { default: app } = await import("../src/app");
  const server = createServer(app as any);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = (server.address() as AddressInfo).port;
  console.log("Server on port", port);

  // Test 1: ~510KB payload → 413
  const bigPositions = Array.from({ length: 500 }, (_, i) => ({
    positionId: ("P" + i + "X".repeat(60)).slice(0, 64),
    deviceTimestamp: new Date().toISOString(),
    latitude: 38.7,
    longitude: -9.1,
    _pad: "Y".repeat(1200),
  }));
  const bigBody = JSON.stringify({ deviceSerial: "SX-T", positions: bigPositions });
  console.log(`\nTest 1 — payload ${(bigBody.length / 1024).toFixed(1)} KB → expect 413`);
  const r1 = await fetch(`http://127.0.0.1:${port}/api/telemetry/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer x" },
    body: bigBody,
  });
  const t1 = await r1.text();
  console.log(`  Status: ${r1.status} — ${r1.status === 413 ? "PASS ✓" : `FAIL ✗ body: ${t1.slice(0, 100)}`}`);

  // Test 2: Small payload, bad auth → 401
  const smallBody = JSON.stringify({
    deviceSerial: "SX-T",
    positions: [{ positionId: "P1", deviceTimestamp: new Date().toISOString(), latitude: 38.7, longitude: -9.1 }],
  });
  console.log(`\nTest 2 — small payload (${(smallBody.length / 1024).toFixed(1)} KB) bad token → 401`);
  const r2 = await fetch(`http://127.0.0.1:${port}/api/telemetry/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer invalid-xyz" },
    body: smallBody,
  });
  console.log(`  Status: ${r2.status} — ${r2.status === 401 ? "PASS ✓" : "FAIL ✗"}`);

  // Test 3: heartbeat no auth → 401
  const r3 = await fetch(`http://127.0.0.1:${port}/api/telemetry/heartbeat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  console.log(`\nTest 3 — heartbeat no auth → 401`);
  console.log(`  Status: ${r3.status} — ${r3.status === 401 ? "PASS ✓" : "FAIL ✗"}`);

  server.close();
  await redis.quit();
  console.log("\nTodos os testes HTTP ad-hoc concluídos.");
})();
