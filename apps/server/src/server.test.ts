import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowseResult } from "@ostudio/contracts";
import { createServer, type TimerScheduler, type WebServer } from "./server.js";
import { snapshotForTransport } from "./main.js";

let server: WebServer | undefined;
const developmentEnvironment = {
  OSTUDIO_INSECURE_DEV: "true",
  OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
  OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
};

function fakeTimers(): {
  now: () => number;
  setTime: (value: number) => void;
  scheduled: Array<{ callback: () => void; milliseconds: number }>;
  intervals: Array<{ callback: () => void; milliseconds: number }>;
  timers: TimerScheduler;
} {
  let timestamp = 0;
  const scheduled: Array<{ callback: () => void; milliseconds: number }> = [];
  const intervals: Array<{ callback: () => void; milliseconds: number }> = [];
  return {
    now: () => timestamp,
    setTime: (value) => {
      timestamp = value;
    },
    scheduled,
    intervals,
    timers: {
      setTimeout: (callback, milliseconds) => {
        const entry = { callback, milliseconds };
        scheduled.push(entry);
        return entry;
      },
      clearTimeout: (handle) => {
        const index = scheduled.indexOf(handle as (typeof scheduled)[number]);
        if (index >= 0) scheduled.splice(index, 1);
      },
      setInterval: (callback, milliseconds) => {
        const entry = { callback, milliseconds };
        intervals.push(entry);
        return entry;
      },
      clearInterval: (handle) => {
        const index = intervals.indexOf(handle as (typeof intervals)[number]);
        if (index >= 0) intervals.splice(index, 1);
      },
    },
  };
}

afterEach(async () => {
  await server?.shutdown();
  server = undefined;
});

describe("server routes", () => {
  it("projects retained typed Session Trend points through the snapshot route", async () => {
    const source: import("@ostudio/application").ApplicationSnapshot = {
      connection: { state: "connected", connectionGeneration: 1 },
      safety: { readOnly: true, safetyGeneration: 1 },
      watchlist: ["node"],
      inspections: {
        node: {
          nodeId: "node",
          stale: false,
          outOfRange: false,
          value: {
            status: { name: "Good", value: 0 },
            value: { dataType: "UInt64", arrayType: "Scalar", value: "18446744073709551615" },
          },
        },
      },
      trends: {
        node: [
          {
            timestamp: "2026-01-01T00:00:00.000Z",
            timestampSource: "source",
            value: 2.5,
            status: { name: "Good", value: 0 },
            chartEligible: true,
            chartValue: 2.5,
            gapBefore: true,
          },
          {
            timestamp: "2026-01-01T00:00:01.000Z",
            timestampSource: "server",
            value: "18446744073709551615",
            status: { name: "Good", value: 0 },
            chartEligible: false,
            gapBefore: false,
          },
          {
            timestamp: "2026-01-01T00:00:02.000Z",
            timestampSource: "receipt",
            value: 1,
            enumLabel: "On",
            status: { name: "Uncertain", value: 0x40000000 },
            chartEligible: false,
            gapBefore: true,
          },
        ],
      },
      search: { results: [], coverage: "complete", requests: 0, budget: 250 },
      diagnostics: [],
    };
    server = await createServer({
      env: developmentEnvironment,
      runtime: { snapshot: () => snapshotForTransport(source) },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const response = await server.inject({
      method: "GET",
      url: "/api/v1/snapshot",
      headers: { cookie: String(login.headers["set-cookie"]) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      inspections: { node: { liveValue: { displayValue: "18446744073709551615" } } },
      trends: {
        node: [
          { timestampSource: "source", displayValue: "2.5", chartEligible: true, chartValue: 2.5, gapBefore: true },
          { timestampSource: "server", displayValue: "18446744073709551615", chartEligible: false, gapBefore: false },
          { timestampSource: "receipt", displayValue: "On", chartEligible: false, gapBefore: true },
        ],
      },
    });
    expect(response.json().trends.node[1]).not.toHaveProperty("chartValue");
    expect(response.json().trends.node[0]).not.toHaveProperty("value");
  });

  it("requires an origin and password file in production", async () => {
    await expect(createServer({ env: { NODE_ENV: "production" } })).rejects.toThrow(/public origin/i);
    await expect(
      createServer({ env: { NODE_ENV: "production", OSTUDIO_PUBLIC_ORIGIN: "https://studio.example" } }),
    ).rejects.toThrow(/password file/i);
  });

  it("rejects non-localhost insecure development origins", async () => {
    await expect(
      createServer({
        env: {
          OSTUDIO_INSECURE_DEV: "true",
          OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
          OSTUDIO_PUBLIC_ORIGIN: "https://studio.example",
        },
      }),
    ).rejects.toThrow(/localhost-only/i);
  });

  it("emits restrictive browser headers and caps oversized requests", async () => {
    server = await createServer({ env: developmentEnvironment });
    const live = await server.inject({ method: "GET", url: "/health/live" });
    expect(live.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(live.headers["x-frame-options"]).toBe("DENY");
    const oversized = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080", "content-type": "application/json" },
      payload: "x".repeat(1024 * 1024 + 1),
    });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json()).toMatchObject({ code: "request_too_large" });
  });

  it("authenticates the fixed admin with a secure HttpOnly session cookie", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ostudio-auth-"));
    const passwordFile = path.join(directory, "admin-password");
    const assetsDirectory = await mkdtemp(path.join(os.tmpdir(), "ostudio-assets-"));
    await writeFile(passwordFile, "correct horse battery staple");
    await writeFile(path.join(assetsDirectory, "index.html"), "<!doctype html>");
    server = await createServer({
      assetsDirectory,
      env: {
        NODE_ENV: "production",
        OSTUDIO_PUBLIC_ORIGIN: "https://studio.example",
        OPCUA_STUDIO_ADMIN_PASSWORD_FILE: passwordFile,
      },
    });

    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "https://studio.example", "content-type": "application/json" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });

    expect(login.statusCode).toBe(204);
    const cookie = login.headers["set-cookie"];
    expect(cookie).toMatch(/ostudio_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect((await server.inject({ method: "GET", url: "/api/v1/build" })).statusCode).toBe(401);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/build", headers: { cookie: String(cookie) } })).statusCode,
    ).toBe(200);
  });

  it("distinguishes transient browse rate limiting from session-cap results and other runtime errors", async () => {
    let failure: unknown = { code: "browse_budget_exhausted", message: "secret runtime details" };
    const browse = vi.fn(async (): Promise<BrowseResult> => {
      throw failure;
    });
    server = await createServer({ env: developmentEnvironment, runtime: { browse } });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const headers = { origin: "http://localhost:8080", cookie: String(login.headers["set-cookie"]) };
    await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers });
    const request = () =>
      server!.inject({
        method: "POST",
        url: "/api/v1/address-space/browse?controllerGeneration=1",
        headers,
        payload: { nodeId: "i=85" },
      });
    const limited = await request();
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({
      code: "browse_budget_exhausted",
      message: "Rate-Limited Browsing is available again shortly.",
      correlationId: expect.stringMatching(/^cor-[A-Za-z0-9_-]{20,64}$/),
    });
    expect(limited.body).not.toContain("secret runtime details");
    failure = new Error("secret runtime details");
    const other = await request();
    expect(other.statusCode).toBe(502);
    expect(other.json()).toMatchObject({ code: "operation_failed" });
    expect(other.body).not.toContain("secret runtime details");
    const atSessionCap = {
      nodeId: "i=85",
      references: [],
      status: { name: "Good", value: 0 },
      requests: 0,
      truncated: true,
    };
    browse.mockResolvedValueOnce(atSessionCap);
    const capped = await request();
    expect(capped.statusCode).toBe(200);
    expect(capped.json()).toEqual(atSessionCap);
    expect(browse).toHaveBeenCalledTimes(3);
  });

  it("manages Saved Connections through authenticated controller routes", async () => {
    const calls: string[] = [];
    let savedEndpoint = "";
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        listSavedConnections: async () => ({ mode: "durable", savedConnections: [] }),
        saveSavedConnection: async (id, request) => {
          calls.push(`save:${id}`);
          savedEndpoint = request.endpoint;
        },
        deleteSavedConnection: async (id) => {
          calls.push(`delete:${id}`);
        },
        connectSavedConnection: async (id, request) => {
          calls.push(`connect:${id}:${request.userSecret ?? ""}`);
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    expect((await server.inject({ method: "GET", url: "/api/v1/saved-connections" })).statusCode).toBe(401);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/saved-connections", headers: { cookie } })).json(),
    ).toEqual({ mode: "durable", savedConnections: [] });
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    const headers = { origin: "http://localhost:8080", cookie };
    expect(
      (
        await server.inject({
          method: "PUT",
          url: "/api/v1/saved-connections/plc?controllerGeneration=1",
          headers,
          payload: {
            name: "PLC",
            endpoint: "opc.tcp://engineer:secret@plc:4840/path",
            securityPolicy: "None",
            securityMode: "None",
          },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/saved-connections/plc/connect?controllerGeneration=1",
          headers,
          payload: { userSecret: "transient" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.inject({
          method: "DELETE",
          url: "/api/v1/saved-connections/plc/delete?controllerGeneration=1",
          headers,
        })
      ).statusCode,
    ).toBe(204);
    expect(calls).toEqual(["save:plc", "connect:plc:transient", "delete:plc"]);
    expect(savedEndpoint).toBe("opc.tcp://plc:4840/path");
    for (const extra of [{ id: "another-plc" }, { password: "must-not-persist" }, { unexpected: true }]) {
      const response = await server.inject({
        method: "PUT",
        url: "/api/v1/saved-connections/plc?controllerGeneration=1",
        headers,
        payload: {
          name: "PLC",
          endpoint: "opc.tcp://plc:4840",
          securityPolicy: "None",
          securityMode: "None",
          ...extra,
        },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "bad_request" });
    }
    expect(calls).toEqual(["save:plc", "connect:plc:transient", "delete:plc"]);
  });

  it("rejects unsafe secure Saved Connection certificate pins at the HTTP boundary", async () => {
    const saved: Array<import("@ostudio/contracts").SavedConnectionRequest> = [];
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        listSavedConnections: async () => ({ mode: "durable", savedConnections: [] }),
        discover: async ({ endpointUrl }) => ({
          servers: [],
          endpoints: [
            {
              endpointUrl,
              securityMode: "SignAndEncrypt",
              securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
              serverCertificateFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            },
          ],
        }),
        saveSavedConnection: async (_id, request) => {
          saved.push(request);
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const headers = { origin: "http://localhost:8080", cookie };
    await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers });
    const secure = {
      name: "PLC",
      endpoint: "opc.tcp://plc:4840",
      securityPolicy: "Basic256Sha256",
      securityMode: "SignAndEncrypt" as const,
    };
    for (const pin of [undefined, "sha256:abc", "0123456789abcdef0123456789abcdef01234567"]) {
      const response = await server.inject({
        method: "PUT",
        url: "/api/v1/saved-connections/plc?controllerGeneration=1",
        headers,
        payload: { ...secure, ...(pin === undefined ? {} : { serverCertificatePin: pin }) },
      });
      expect(response.statusCode).toBe(400);
    }
    const fingerprint = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const unreviewed = await server.inject({
      method: "PUT",
      url: "/api/v1/saved-connections/valid?controllerGeneration=1",
      headers,
      payload: { ...secure, serverCertificatePin: fingerprint },
    });
    expect(unreviewed.statusCode).toBe(409);
    const reviewed = await server.inject({
      method: "POST",
      url: "/api/v1/saved-connections/valid/certificate-review?controllerGeneration=1",
      headers,
      payload: { endpoint: secure.endpoint, securityPolicy: secure.securityPolicy, securityMode: secure.securityMode },
    });
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json().fingerprint).toBe(fingerprint);
    const valid = await server.inject({
      method: "PUT",
      url: "/api/v1/saved-connections/valid?controllerGeneration=1",
      headers,
      payload: { ...secure, serverCertificatePin: fingerprint, certificateReviewId: reviewed.json().reviewId },
    });
    expect(valid.statusCode).toBe(204);
    const review = await server.inject({
      method: "PUT",
      url: "/api/v1/saved-connections/legacy?controllerGeneration=1",
      headers,
      payload: { ...secure, certificateReviewRequired: true },
    });
    expect(review.statusCode).toBe(204);
    expect(saved).toHaveLength(2);
  });

  it("binds certificate reviews to the discovered endpoint, prior record and controlling generation", async () => {
    const oldPin = `sha256:${"a".repeat(64)}`;
    const newPin = `sha256:${"b".repeat(64)}`;
    let saved = {
      id: "plc",
      name: "PLC",
      endpoint: "opc.tcp://plc:4840",
      securityPolicy: "Basic256Sha256",
      securityMode: "SignAndEncrypt" as const,
      serverCertificatePin: oldPin,
      certificateReviewRequired: true as const,
    } as import("@ostudio/contracts").SavedConnection;
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        listSavedConnections: async () => ({ mode: "durable", savedConnections: [saved] }),
        discover: async ({ endpointUrl }) => ({
          servers: [],
          endpoints: [
            {
              endpointUrl,
              securityMode: "SignAndEncrypt",
              securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
              serverCertificateFingerprint: newPin,
            },
          ],
        }),
        saveSavedConnection: async (id, body) => {
          saved = { id, ...body };
        },
      },
    });
    const login = async () =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const first = { origin: "http://localhost:8080", cookie: await login() };
    const second = { origin: "http://localhost:8080", cookie: await login() };
    const generation = (
      await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers: first })
    ).json().controllerGeneration;
    const reviewBody = {
      endpoint: saved.endpoint,
      securityPolicy: saved.securityPolicy,
      securityMode: saved.securityMode,
    };
    const review = async (headers: typeof first, gen: number) =>
      server!.inject({
        method: "POST",
        url: `/api/v1/saved-connections/plc/certificate-review?controllerGeneration=${gen}`,
        headers,
        payload: reviewBody,
      });
    const save = async (headers: typeof first, gen: number, token: string, endpoint = saved.endpoint) =>
      server!.inject({
        method: "PUT",
        url: `/api/v1/saved-connections/plc?controllerGeneration=${gen}`,
        headers,
        payload: { name: "PLC", ...reviewBody, endpoint, serverCertificatePin: newPin, certificateReviewId: token },
      });
    const initial = await review(first, generation);
    expect(initial.json()).toMatchObject({ fingerprint: newPin, previousFingerprint: oldPin });
    expect((await save(first, generation, initial.json().reviewId, "opc.tcp://other:4840")).statusCode).toBe(409);
    const stale = await review(first, generation);
    const nextGeneration = (
      await server.inject({ method: "POST", url: "/api/v1/controller/takeover", headers: second })
    ).json().controllerGeneration;
    expect((await save(first, generation, stale.json().reviewId)).statusCode).toBe(409);
    expect((await save(second, nextGeneration, stale.json().reviewId)).statusCode).toBe(409);
    const fresh = await review(second, nextGeneration);
    expect((await save(second, nextGeneration, fresh.json().reviewId)).statusCode).toBe(204);
    expect(saved.serverCertificatePin).toBe(newPin);
    expect(saved).not.toHaveProperty("certificateReviewId");
    expect(saved).not.toHaveProperty("certificateReviewRequired");
  });

  it.each(["lease expiry", "logout"])("does not save a reviewed pin after %s during lookup", async (loss) => {
    const clock = fakeTimers();
    clock.setTime(1_000);
    const pin = `sha256:${"b".repeat(64)}`;
    let blockLookup = false;
    let releaseLookup!: () => void;
    let lookupStarted!: () => void;
    const started = new Promise<void>((resolve) => (lookupStarted = resolve));
    const gate = new Promise<void>((resolve) => (releaseLookup = resolve));
    let revoked!: () => void;
    const revocation = new Promise<void>((resolve) => (revoked = resolve));
    const save = vi.fn();
    server = await createServer({
      env: developmentEnvironment,
      now: clock.now,
      timers: clock.timers,
      runtime: {
        setReadOnly: async () => {
          if (blockLookup) revoked();
        },
        listSavedConnections: async () => {
          if (blockLookup) {
            lookupStarted();
            await gate;
          }
          return { mode: "durable", savedConnections: [] };
        },
        discover: async ({ endpointUrl }) => ({
          servers: [],
          endpoints: [
            {
              endpointUrl,
              securityMode: "SignAndEncrypt",
              securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
              serverCertificateFingerprint: pin,
            },
          ],
        }),
        saveSavedConnection: save,
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const headers = { origin: "http://localhost:8080", cookie: String(login.headers["set-cookie"]) };
    await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers });
    const body = { endpoint: "opc.tcp://plc:4840", securityPolicy: "Basic256Sha256", securityMode: "SignAndEncrypt" };
    const review = await server.inject({
      method: "POST",
      url: "/api/v1/saved-connections/plc/certificate-review?controllerGeneration=1",
      headers,
      payload: body,
    });
    expect(review.statusCode).toBe(200);
    blockLookup = true;
    const pending = server.inject({
      method: "PUT",
      url: "/api/v1/saved-connections/plc?controllerGeneration=1",
      headers,
      payload: { name: "PLC", ...body, serverCertificatePin: pin, certificateReviewId: review.json().reviewId },
    });
    await started;
    let logout: Promise<unknown> | undefined;
    if (loss === "lease expiry") clock.setTime(17_000);
    else {
      logout = server.inject({ method: "POST", url: "/api/v1/auth/logout", headers });
      await revocation;
    }
    releaseLookup();
    expect((await pending).statusCode).toBe(409);
    await logout;
    expect(save).not.toHaveBeenCalled();
  });

  it("serializes takeover with an already-started Saved Connection write without reporting success", async () => {
    let releaseWrite!: () => void;
    let writeStarted!: () => void;
    let takeoverRevoked!: () => void;
    const gate = new Promise<void>((resolve) => (releaseWrite = resolve));
    const started = new Promise<void>((resolve) => (writeStarted = resolve));
    const revoked = new Promise<void>((resolve) => (takeoverRevoked = resolve));
    let writing = false;
    const save = vi.fn(async () => {
      writing = true;
      writeStarted();
      await gate;
    });
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        listSavedConnections: async () => ({ mode: "durable", savedConnections: [] }),
        saveSavedConnection: save,
        setReadOnly: async () => {
          if (writing) takeoverRevoked();
        },
      },
    });
    const login = async () =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const first = { origin: "http://localhost:8080", cookie: await login() };
    const second = { origin: "http://localhost:8080", cookie: await login() };
    await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers: first });
    const pending = server.inject({
      method: "PUT",
      url: "/api/v1/saved-connections/plc?controllerGeneration=1",
      headers: first,
      payload: { name: "PLC", endpoint: "opc.tcp://plc:4840", securityMode: "None", securityPolicy: "None" },
    });
    await started;
    let takeoverFinished = false;
    const takeover = server
      .inject({ method: "POST", url: "/api/v1/controller/takeover", headers: second })
      .then((response) => {
        takeoverFinished = true;
        return response;
      });
    await revoked;
    expect(takeoverFinished).toBe(false);
    releaseWrite();
    expect((await pending).statusCode).toBe(409);
    expect((await takeover).statusCode).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("returns typed not-found and bad-request responses for Saved Connection reconnects", async () => {
    const connected: string[] = [];
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        snapshot: () => ({
          sequence: 0,
          buildVersion: "test",
          generatedAt: new Date(0).toISOString(),
          controller: { role: "controller", controllerGeneration: 1 },
          safety: { readOnly: true, safetyGeneration: 1 },
          connection: { state: "disconnected" },
          nodes: [],
          watchlist: [],
          inspections: {},
          trends: {},
        }),
        connectSavedConnection: async (id, request) => {
          connected.push(id);
          if (request.userSecret === "runtime-failure") throw new Error("OPC UA failure");
          return { outcome: "not_found" };
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const headers = { origin: "http://localhost:8080", cookie };
    await server.inject({ method: "POST", url: "/api/v1/controller/attach", headers });
    const missing = await server.inject({
      method: "POST",
      url: "/api/v1/saved-connections/plc/connect?controllerGeneration=1",
      headers,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "saved_connection_not_found" });

    const invalid = await server.inject({
      method: "POST",
      url: "/api/v1/saved-connections/not%20valid/connect?controllerGeneration=1",
      headers,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: "bad_request" });
    for (const field of ["userSecret", "password"]) {
      for (const value of [123, null, {}, "x".repeat(1025)]) {
        const malformed = await server.inject({
          method: "POST",
          url: "/api/v1/saved-connections/plc/connect?controllerGeneration=1",
          headers,
          payload: { [field]: value },
        });
        expect(malformed.statusCode).toBe(400);
        expect(malformed.json()).toMatchObject({ code: "bad_request" });
      }
    }
    expect(connected).toEqual(["plc"]);
    const failed = await server.inject({
      method: "POST",
      url: "/api/v1/saved-connections/plc/connect?controllerGeneration=1",
      headers,
      payload: { userSecret: "runtime-failure" },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ code: "connection_failed" });
  });

  it("uses one generic failed-login response and rejects cross-origin state changes", async () => {
    server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const wrong = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080", "content-type": "application/json" },
      payload: { username: "admin", password: "not-the-password" },
    });
    const unknown = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080", "content-type": "application/json" },
      payload: { username: "nobody", password: "not-the-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toMatchObject({ code: "authentication_required", message: "Invalid username or password." });
    expect(unknown.json()).toMatchObject({ code: "authentication_required", message: "Invalid username or password." });

    const crossOrigin = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "https://evil.example" },
      payload: {},
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(crossOrigin.json()).toMatchObject({ code: "origin_rejected" });
  });

  it("discovers and connects only for the controller, and disconnects in Read-Only Mode", async () => {
    const calls: string[] = [];
    const runtimeSnapshot = (): import("@ostudio/contracts").Snapshot => ({
      sequence: 0,
      buildVersion: "test",
      generatedAt: new Date(0).toISOString(),
      controller: { role: "controller", controllerGeneration: 1 },
      safety: { readOnly: true, safetyGeneration: 2 },
      connection: {
        state: "connected",
        connectionGeneration: 7,
        endpoint: "opc.tcp://plc:4840",
        securityMode: "None",
        securityPolicy: "None",
        identityStatus: "unverified",
      },
      nodes: [],
      watchlist: [],
      inspections: {},
      trends: {},
    });
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        snapshot: runtimeSnapshot,
        discover: async () => ({
          servers: [],
          endpoints: [
            {
              endpointUrl: "opc.tcp://plc:4840",
              securityMode: "None",
              securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#None",
            },
          ],
        }),
        connect: async () => {
          calls.push("connect");
        },
        browse: async ({ nodeId }) => ({
          nodeId,
          references: [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        }),
        search: async () => ({ results: [], coverage: "complete", requests: 0, budget: 250 }),
        setReadOnly: () => {
          calls.push("read-only");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
    });
    const login = async (): Promise<string> =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const controller = await login();
    const observer = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: controller },
    });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/opcua/discover?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie: observer },
          payload: { endpointUrl: "opc.tcp://plc:4840" },
        })
      ).statusCode,
    ).toBe(409);
    const discovered = await server.inject({
      method: "POST",
      url: "/api/v1/opcua/discover?controllerGeneration=1",
      headers: { origin: "http://localhost:8080", cookie: controller },
      payload: { endpointUrl: "opc.tcp://plc:4840" },
    });
    expect(discovered.statusCode).toBe(200);
    const snapshot = await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: observer } });
    expect(snapshot.statusCode).toBe(200);
    expect(snapshot.json()).toMatchObject({
      controller: { role: "observer", controllerGeneration: 1 },
      connection: { state: "connected", connectionGeneration: 7 },
    });
    server.recordConnectionDiagnostic({
      code: "connection_failed",
      endpoint: "opc.tcp://admin:secret@plc:4840/private",
      outcome: "unknown",
    });
    const diagnostics = (
      await server.inject({ method: "GET", url: "/api/v1/diagnostics", headers: { cookie: observer } })
    ).json();
    expect(diagnostics).toMatchObject([
      {
        code: "connection_failed",
        actor: "admin",
        endpoint: "opc.tcp://plc:4840",
        controllerGeneration: 1,
        outcome: "unknown",
      },
    ]);
    expect(diagnostics[0].operationId).toMatch(/^op-[A-Za-z0-9]{20,64}$/);
    expect(diagnostics[0].correlationId).toMatch(/^cor-[A-Za-z0-9]{20,64}$/);
    expect(JSON.stringify(diagnostics)).not.toMatch(/secret|private/);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/opcua/connect?controllerGeneration=0",
          headers: { origin: "http://localhost:8080", cookie: controller },
          payload: { endpointUrl: "opc.tcp://plc:4840" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/opcua/connect?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie: controller },
          payload: { endpointUrl: "opc.tcp://plc:4840" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/opcua/disconnect?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie: controller },
        })
      ).statusCode,
    ).toBe(200);
    expect(calls).toEqual(["connect", "read-only", "disconnect"]);
  });

  it("revokes an in-flight connection before takeover and fences its response", async () => {
    let beginConnect!: () => void;
    let finishConnect!: () => void;
    const started = new Promise<void>((resolve) => {
      beginConnect = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finishConnect = resolve;
    });
    let disconnected = 0;
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        connect: async () => {
          beginConnect();
          await pending;
        },
        setReadOnly: () => undefined,
        disconnect: async () => {
          disconnected += 1;
        },
      },
    });
    const login = async () =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const first = await login();
    const second = await login();
    const post = (url: string, cookie: string, payload?: object) =>
      server!.inject({
        method: "POST",
        url,
        headers: { origin: "http://localhost:8080", cookie },
        payload,
      });
    await post("/api/v1/controller/attach", first);
    const connection = post("/api/v1/opcua/connect?controllerGeneration=1", first, {
      endpointUrl: "opc.tcp://plc:4840",
    });
    await started;
    const takeover = post("/api/v1/controller/takeover", second);
    // Takeover revokes control before waiting for the old OPC UA request to finish.
    await expect
      .poll(
        async () =>
          (await server!.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: first } })).json()
            .controller.role,
      )
      .toBe("observer");
    finishConnect();
    expect((await connection).statusCode).toBe(409);
    expect((await takeover).json()).toMatchObject({ role: "controller" });
    expect(disconnected).toBe(1);
  });

  it("reports liveness without exposing application state", async () => {
    server = await createServer({ env: developmentEnvironment });

    const response = await server.inject({ method: "GET", url: "/health/live" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it.each(["/api/v1/missing", "/health/missing", "/assets/missing.js"])(
    "does not hide a missing reserved route behind the React shell: %s",
    async (url) => {
      server = await createServer({ env: developmentEnvironment });

      const response = await server.inject({
        method: "GET",
        url,
        headers: { accept: "text/html" },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "not_found" });
    },
  );

  it("bootstraps an authenticated session, enforces query-safe CSRF checks, and logs out", async () => {
    server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login?attempt=1",
      headers: { origin: "http://localhost:8080", "content-type": "application/json" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    expect(login.statusCode).toBe(204);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie } })).json(),
    ).toMatchObject({ authenticated: true });
    const invalidBody = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080", "content-type": "application/json" },
      payload: { username: "", password: "correct horse battery staple", extra: true },
    });
    expect(invalidBody.statusCode).toBe(400);
    const crossOrigin = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login?attempt=2",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/auth/logout",
          headers: { origin: "http://localhost:8080", cookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie } })).json(),
    ).toMatchObject({ authenticated: false });
  });

  it("expires controller leases on the clock without another request", async () => {
    const clock = fakeTimers();
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/attach",
          headers: { origin: "http://localhost:8080", cookie },
        })
      ).json(),
    ).toMatchObject({ role: "controller" });
    expect(clock.scheduled).toHaveLength(1);
    clock.setTime(15_000);
    clock.scheduled.shift()!.callback();
    expect((await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie } })).json()).toMatchObject(
      { controller: { role: "observer", controllerGeneration: 2 } },
    );
  });

  it("disconnects immediately when lease loss cannot restore Read-Only Mode", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    let restoreAttempts = 0;
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 10,
      controllerDisconnectGraceMilliseconds: 20,
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
          if (restoreAttempts++ === 0) throw new Error("failed");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
      env: developmentEnvironment,
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    clock.setTime(10);
    clock.scheduled.shift()!.callback();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(["read-only", "disconnect"]);
    expect(clock.scheduled).toHaveLength(0);
  });

  it("starts the disconnect grace period after lease loss and permits only same-browser recovery", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 10,
      controllerDisconnectGraceMilliseconds: 20,
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
      env: developmentEnvironment,
    });
    const login = async (): Promise<string> => {
      const response = await server!.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: "http://localhost:8080" },
        payload: { username: "admin", password: "correct horse battery staple" },
      });
      return String(response.headers["set-cookie"]);
    };
    const first = await login();
    const second = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: first },
    });
    clock.setTime(10);
    clock.scheduled.shift()!.callback();
    await Promise.resolve();
    await Promise.resolve();
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: first } })).json(),
    ).toMatchObject({ controller: { role: "observer" } });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/attach",
          headers: { origin: "http://localhost:8080", cookie: second },
        })
      ).json(),
    ).toMatchObject({ role: "observer" });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/attach",
          headers: { origin: "http://localhost:8080", cookie: first },
        })
      ).json(),
    ).toMatchObject({ role: "observer", recoverable: true });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/recover",
          headers: { origin: "http://localhost:8080", cookie: first },
        })
      ).json(),
    ).toMatchObject({ role: "controller" });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/recover",
          headers: { origin: "http://localhost:8080", cookie: first },
        })
      ).statusCode,
    ).toBe(409);
    expect(calls).toEqual(["read-only", "read-only"]);
    clock.setTime(20);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/takeover",
      headers: { origin: "http://localhost:8080", cookie: second },
    });
    expect(calls).toEqual(["read-only", "read-only", "read-only"]);
  });

  it("disconnects after grace when the expired controller does not recover", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 10,
      controllerDisconnectGraceMilliseconds: 20,
      runtime: {
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
      env: developmentEnvironment,
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const secondLogin = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const secondCookie = String(secondLogin.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    clock.setTime(10);
    clock.scheduled.shift()!.callback();
    await Promise.resolve();
    await Promise.resolve();
    clock.setTime(30);
    clock.scheduled.shift()!.callback();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual(["disconnect"]);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/attach",
          headers: { origin: "http://localhost:8080", cookie: secondCookie },
        })
      ).json(),
    ).toMatchObject({ role: "controller" });
  });

  it("revokes control before reporting an expired authenticated session", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    let releaseReadOnly!: () => void;
    const readOnlyRestored = new Promise<void>((resolve) => {
      releaseReadOnly = resolve;
    });
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
          return readOnlyRestored;
        },
      },
      env: developmentEnvironment,
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    clock.setTime(24 * 60 * 60 * 1000);

    let completed = false;
    const expiredSession = server
      .inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie } })
      .finally(() => {
        completed = true;
      });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(completed).toBe(false);
    releaseReadOnly();
    expect((await expiredSession).json()).toMatchObject({ authenticated: false });
    expect((await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie } })).statusCode).toBe(401);
    expect(calls).toEqual(["read-only"]);
  });

  it("disconnects before reporting an expired session when restoring Read-Only Mode fails", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    let restoreAttempts = 0;
    let releaseDisconnect!: () => void;
    const disconnectCompleted = new Promise<void>((resolve) => {
      releaseDisconnect = resolve;
    });
    server = await createServer({
      now: clock.now,
      timers: clock.timers,
      runtime: {
        setReadOnly: async () => {
          calls.push("read-only");
          if (restoreAttempts++ === 0) throw new Error("failed");
        },
        disconnect: async () => {
          calls.push("disconnect");
          await disconnectCompleted;
        },
      },
      env: developmentEnvironment,
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    clock.setTime(24 * 60 * 60 * 1000);

    let completed = false;
    const expiredSession = server
      .inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie } })
      .finally(() => {
        completed = true;
      });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual(["read-only", "disconnect"]);
    expect(clock.scheduled).toHaveLength(0);
    expect(completed).toBe(false);
    releaseDisconnect();
    expect((await expiredSession).statusCode).toBe(401);
  });

  it("rejects stale lease renewals from the current controller", async () => {
    server = await createServer({ env: developmentEnvironment });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/renew?controllerGeneration=0",
          headers: { origin: "http://localhost:8080", cookie },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/renew?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie },
        })
      ).statusCode,
    ).toBe(204);
  });

  it("does not transfer control when restoring Read-Only Mode fails", async () => {
    let attempts = 0;
    server = await createServer({
      runtime: {
        setReadOnly: () => {
          if (attempts++ === 0) throw new Error("failed");
        },
      },
      env: developmentEnvironment,
    });
    const login = async (): Promise<string> =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const first = await login();
    const second = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: first },
    });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/takeover",
          headers: { origin: "http://localhost:8080", cookie: second },
        })
      ).statusCode,
    ).toBe(500);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: first } })).json(),
    ).toMatchObject({ controller: { role: "observer", controllerGeneration: 2 } });
  });

  it("restores Read-Only Mode and disconnects when an observer logs out", async () => {
    const calls: string[] = [];
    server = await createServer({
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
      env: developmentEnvironment,
    });
    const login = async (): Promise<string> =>
      String(
        (
          await server!.inject({
            method: "POST",
            url: "/api/v1/auth/login",
            headers: { origin: "http://localhost:8080" },
            payload: { username: "admin", password: "correct horse battery staple" },
          })
        ).headers["set-cookie"],
      );
    const first = await login();
    const second = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: first },
    });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/auth/logout",
          headers: { origin: "http://localhost:8080", cookie: second },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: first } })).json(),
    ).toMatchObject({ controller: { role: "controller", controllerGeneration: 1 } });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/renew?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie: first },
        })
      ).statusCode,
    ).toBe(204);
    expect(calls).toEqual([]);
  });

  it("revokes authentication before a slow logout disconnect finishes", async () => {
    let releaseDisconnect!: () => void;
    const disconnecting = new Promise<void>((resolve) => {
      releaseDisconnect = resolve;
    });
    server = await createServer({
      env: developmentEnvironment,
      runtime: { disconnect: () => disconnecting },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    const logout = server.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect((await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie } })).statusCode).toBe(
        401,
      );
    } finally {
      releaseDisconnect();
    }
    expect((await logout).statusCode).toBe(204);
  });

  it("revokes the old browser on takeover", async () => {
    server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const login = async (): Promise<string> => {
      const response = await server!.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: "http://localhost:8080" },
        payload: { username: "admin", password: "correct horse battery staple" },
      });
      return String(response.headers["set-cookie"]);
    };
    const first = await login();
    const second = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: first },
    });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/takeover",
          headers: { origin: "http://localhost:8080", cookie: second },
        })
      ).json(),
    ).toMatchObject({ role: "controller" });
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/controller/renew?controllerGeneration=1",
          headers: { origin: "http://localhost:8080", cookie: first },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("restores Read-Only Mode immediately when logout races a queued command", async () => {
    let beginDiscovery!: () => void;
    let finishDiscovery!: () => void;
    const started = new Promise<void>((resolve) => {
      beginDiscovery = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finishDiscovery = resolve;
    });
    const calls: string[] = [];
    server = await createServer({
      env: developmentEnvironment,
      runtime: {
        discover: async () => {
          beginDiscovery();
          await pending;
          return { servers: [], endpoints: [] };
        },
        setReadOnly: () => {
          calls.push("read-only");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    const command = server.inject({
      method: "POST",
      url: "/api/v1/opcua/discover?controllerGeneration=1",
      headers: { origin: "http://localhost:8080", cookie },
      payload: { endpointUrl: "opc.tcp://plc:4840" },
    });
    await started;
    const logout = server.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual(["read-only"]);
    finishDiscovery();
    expect((await command).statusCode).toBe(409);
    expect((await logout).statusCode).toBe(204);
    expect(calls).toEqual(["read-only", "disconnect"]);
  });

  it("closes a browser's live event stream on logout", async () => {
    server = await createServer({ env: developmentEnvironment });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const stream = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const logout = await server.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { origin: "http://localhost:8080", cookie },
    });
    expect(logout.statusCode).toBe(204);
    expect((await stream).statusCode).toBe(200);
  });

  it("does not deliver events to an expired authenticated browser", async () => {
    const clock = fakeTimers();
    server = await createServer({ env: developmentEnvironment, now: clock.now, timers: clock.timers });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const stream = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie: String(login.headers["set-cookie"]) },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock.setTime(24 * 60 * 60 * 1000);
    server.publishEvent("snapshot-required", { reason: "reconnect" });
    const response = await stream;
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('"reason":"reconnect"');
  });

  it("revokes control when an idle event stream detects authentication expiry", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    server = await createServer({
      env: developmentEnvironment,
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 2 * 24 * 60 * 60 * 1000,
      controllerDisconnectGraceMilliseconds: 20,
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    const stream = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock.setTime(24 * 60 * 60 * 1000);
    expect(clock.intervals).toHaveLength(1);
    clock.intervals[0]!.callback();
    expect((await stream).statusCode).toBe(200);
    await Promise.resolve();
    expect(calls).toEqual(["read-only"]);
    const observerLogin = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    expect(
      (
        await server.inject({
          method: "GET",
          url: "/api/v1/snapshot",
          headers: { cookie: String(observerLogin.headers["set-cookie"]) },
        })
      ).json(),
    ).toMatchObject({ controller: { role: "observer", controllerGeneration: 2 } });
    expect(clock.scheduled).toHaveLength(1);
  });

  it("revokes a controller when authentication expires without an event stream", async () => {
    const clock = fakeTimers();
    const calls: string[] = [];
    server = await createServer({
      env: developmentEnvironment,
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 2 * 24 * 60 * 60 * 1000,
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
        },
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie },
    });
    clock.setTime(12 * 60 * 60 * 1000);
    clock.scheduled[0]!.callback();
    await Promise.resolve();
    expect(calls).toEqual(["read-only"]);
  });

  it("does not revoke an active controller when an observer's event stream expires", async () => {
    const clock = fakeTimers();
    server = await createServer({
      env: developmentEnvironment,
      now: clock.now,
      timers: clock.timers,
      controllerLeaseMilliseconds: 2 * 24 * 60 * 60 * 1000,
    });
    const login = async () => {
      const response = await server!.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: "http://localhost:8080" },
        payload: { username: "admin", password: "correct horse battery staple" },
      });
      return String(response.headers["set-cookie"]);
    };
    const observer = await login();
    const stream = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie: observer },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock.setTime(11 * 60 * 60 * 1000);
    const controller = await login();
    await server.inject({
      method: "POST",
      url: "/api/v1/controller/attach",
      headers: { origin: "http://localhost:8080", cookie: controller },
    });
    clock.setTime(13 * 60 * 60 * 1000);
    clock.intervals[0]!.callback();
    expect((await stream).statusCode).toBe(200);
    expect(
      (await server.inject({ method: "GET", url: "/api/v1/snapshot", headers: { cookie: controller } })).json(),
    ).toMatchObject({ controller: { role: "controller", controllerGeneration: 1 } });
  });

  it("closes an expired backpressured stream before draining queued events", async () => {
    const clock = fakeTimers();
    server = await createServer({ env: developmentEnvironment, now: clock.now, timers: clock.timers });
    let response!: import("node:http").ServerResponse;
    const write = vi.fn(() => false);
    server.addHook("onRequest", async (request, reply) => {
      if (!request.url.startsWith("/api/v1/events")) return;
      response = reply.raw;
      vi.spyOn(response, "write").mockImplementation(write);
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const stream = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie: String(login.headers["set-cookie"]) },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(write).toHaveBeenCalledTimes(1);
    server.publishEvent("snapshot-required", { reason: "reconnect" });
    clock.setTime(24 * 60 * 60 * 1000);
    response.emit("drain");
    expect((await stream).statusCode).toBe(200);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("validates native EventSource attachments without weakening origin checks", async () => {
    server = await createServer({ env: developmentEnvironment });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const eventRequest = (headers: Record<string, string>) =>
      server!.inject({ method: "GET", url: "/api/v1/events?afterSequence=0", headers: { cookie, ...headers } });

    const rejectedHeaders: Array<Record<string, string>> = [
      { origin: "https://evil.example", "sec-fetch-site": "same-origin", host: "localhost:8080" },
      { origin: "null", "sec-fetch-site": "same-origin", host: "localhost:8080" },
      { "sec-fetch-site": "cross-site", host: "localhost:8080" },
      { "sec-fetch-site": "same-site", host: "localhost:8080" },
      { host: "localhost:8080" },
      { "sec-fetch-site": "same-origin", host: "evil.example" },
    ];
    for (const headers of rejectedHeaders) {
      expect((await eventRequest(headers)).statusCode).toBe(403);
    }
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/v1/auth/logout",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);

    const accepted = eventRequest({ "sec-fetch-site": "same-origin", host: "localhost:8080" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await server.shutdown();
    const response = await accepted;
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('"type":"snapshot-required"');
  });

  it("coalesces replaceable snapshot events when replaying an SSE history", async () => {
    server = await createServer({ env: developmentEnvironment });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    server.publishEvent("snapshot-required", { reason: "reconnect" });
    server.publishEvent("snapshot-required", { reason: "reconnect" });
    server.publishEvent("ownership-changed", { role: "observer", controllerGeneration: 2 });
    server.publishEvent("snapshot-required", { reason: "reconnect" });
    const streamRequest = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=1",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await server.shutdown();
    const response = await streamRequest;
    expect(response.body).toMatch(/^: connected\n\n/);
    const events = [...response.body.matchAll(/data: ([^\n]+)/g)].map((match) => JSON.parse(match[1]!));
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.type)).toEqual(["ownership-changed", "snapshot-required"]);
    expect(events.at(-1)).toMatchObject({ sequence: 4, payload: { reason: "reconnect" } });
  });

  it("uses server-owned event sequences and emits a gap resynchronization", async () => {
    server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const login = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const initialRequest = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=0",
      headers: { origin: "http://localhost:8080", cookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await server.shutdown();
    const initial = await initialRequest;
    const initialEvent = JSON.parse(initial.body.slice(initial.body.indexOf("data: ") + 6).trim()) as {
      sequence: number;
    };
    expect(initialEvent.sequence).toBe(1);

    server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    const secondLogin = await server.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "http://localhost:8080" },
      payload: { username: "admin", password: "correct horse battery staple" },
    });
    const secondCookie = String(secondLogin.headers["set-cookie"]);
    for (let index = 0; index < 102; index += 1) server.publishEvent("snapshot-required", { reason: "reconnect" });
    const gapRequest = server.inject({
      method: "GET",
      url: "/api/v1/events?afterSequence=1",
      headers: { origin: "http://localhost:8080", cookie: secondCookie },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await server.shutdown();
    const gap = await gapRequest;
    const gapEvent = JSON.parse(gap.body.slice(gap.body.indexOf("data: ") + 6).trim()) as {
      sequence: number;
      payload: { reason: string };
    };
    expect(gapEvent.sequence).toBeGreaterThan(initialEvent.sequence);
    expect(gapEvent.payload.reason).toBe("gap");
    expect(server.eventSequence()).toBe(gapEvent.sequence);
  });

  it("rejects remote HTTP password-file deployments and missing production assets", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ostudio-production-"));
    const passwordFile = path.join(directory, "admin-password");
    await writeFile(passwordFile, "correct horse battery staple");
    await expect(
      createServer({
        env: { OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080", OPCUA_STUDIO_ADMIN_PASSWORD_FILE: passwordFile },
      }),
    ).rejects.toThrow(/explicit/i);
    await expect(
      createServer({
        env: {
          NODE_ENV: "production",
          OSTUDIO_PUBLIC_ORIGIN: "http://studio.example",
          OPCUA_STUDIO_ADMIN_PASSWORD_FILE: passwordFile,
        },
      }),
    ).rejects.toThrow(/https/i);
    await expect(
      createServer({
        env: {
          NODE_ENV: "production",
          OSTUDIO_PUBLIC_ORIGIN: "https://studio.example",
          OPCUA_STUDIO_ADMIN_PASSWORD_FILE: passwordFile,
        },
        assetsDirectory: path.join(directory, "empty"),
      }),
    ).rejects.toThrow(/assets/i);
  });

  it("ignores spoofed forwarded addresses unless a proxy is explicitly trusted", async () => {
    server = await createServer({ env: developmentEnvironment });
    const request = (password: string, remoteAddress: string, forwarded: string) =>
      server!.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress,
        headers: { origin: "http://localhost:8080", "x-forwarded-for": forwarded },
        payload: { username: "admin", password },
      });
    for (let attempt = 0; attempt < 4; attempt += 1)
      await request("wrong password", "10.0.0.1", `192.0.2.${attempt + 1}`);
    await request("correct horse battery staple", "10.0.0.2", "198.51.100.1");
    const fifth = await request("wrong password", "10.0.0.1", "198.51.100.99");
    expect(fifth.headers["retry-after"]).toBeDefined();
  });

  it("redacts internal failures and emits the contract error code", async () => {
    server = await createServer({ env: developmentEnvironment });
    server.get("/test-internal-error", async () => {
      throw new Error("secret stack detail");
    });
    const response = await server.inject({ method: "GET", url: "/test-internal-error" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: "internal_error" });
    expect(response.body).not.toContain("operationId");
    expect(response.body).not.toContain("secret stack detail");
  });

  it("coordinates fail-safe shutdown and bounded runtime disconnect", async () => {
    const calls: string[] = [];
    server = await createServer({
      runtime: {
        setReadOnly: () => {
          calls.push("read-only");
        },
        disconnect: async () => {
          calls.push("disconnect");
        },
        flushLogs: () => {
          calls.push("flush-logs");
        },
      },
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
    });
    await server.shutdown();
    expect(calls).toEqual(["read-only", "disconnect", "flush-logs"]);
  });
});
