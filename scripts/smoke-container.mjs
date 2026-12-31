/* global process, fetch, AbortSignal */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.getuid(), 1000);
assert.equal(process.getgid(), 1000);
assert.equal(process.env.NODE_ENV, "production");
const mounts = readFileSync("/proc/self/mountinfo", "utf8").split("\n");
for (const path of ["/", "/certs"]) {
  assert.ok(
    mounts.some((line) => line.split(" ")[4] === path && line.split(" ")[5].split(",").includes("ro")),
    path,
  );
}
for (const tool of ["/usr/bin/gcc", "/usr/bin/make", "/usr/local/bin/npm", "/usr/bin/npm"]) {
  assert.equal(existsSync(tool), false, tool);
}

const base = "http://127.0.0.1:8080";
const headers = { origin: "https://studio.invalid" };
async function request(path, method = "GET", body) {
  const response = await fetch(base + path, {
    method,
    headers: body ? { ...headers, "content-type": "application/json" } : headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
  return response;
}
for (let i = 0; i < 60; i++) {
  if (await fetch(base + "/health/ready", { signal: AbortSignal.timeout(1000) }).catch(() => false)) break;
  await delay(500);
}
assert.deepEqual(await (await request("/health/ready")).json(), { status: "ready" });
assert.deepEqual(await (await request("/health/live")).json(), { status: "ok" });
assert.match(await (await request("/")).text(), /id="root"/);
const saved = "/api/v1/saved-connections";
assert.equal((await fetch(base + saved)).status, 401);
const login = await request("/api/v1/auth/login", "POST", {
  username: "admin",
  password: readFileSync("/data/password", "utf8"),
});
const cookie = login.headers.get("set-cookie");
assert.match(cookie, /; Secure/i);
headers.cookie = cookie.split(";")[0];
if (process.argv[2] === "save") {
  const { createOpcUaTestServer, disposeOpcUaTestServer } = await import("./test-fixture.ts");
  const fixture = await createOpcUaTestServer();
  await fixture.server.start();
  await request("/api/v1/controller/attach", "POST");
  try {
    const endpointUrl = fixture.endpointUrl;
    await request("/api/v1/opcua/discover?controllerGeneration=1", "POST", { endpointUrl });
    const connected = await request("/api/v1/opcua/connect?controllerGeneration=1", "POST", { endpointUrl });
    assert.equal((await connected.json()).connection.state, "connected");
    await request("/api/v1/opcua/disconnect?controllerGeneration=1", "POST", {});
  } finally {
    await disposeOpcUaTestServer(fixture);
  }
  await request(`${saved}/smoke?controllerGeneration=1`, "PUT", {
    name: "Smoke",
    endpoint: "opc.tcp://plc.invalid:4840",
    securityPolicy: "None",
    securityMode: "None",
  });
}
const result = await (await request(saved)).json();
assert.equal(result.mode, "durable");
assert.deepEqual(
  result.savedConnections.map((item) => item.id),
  ["smoke"],
);
