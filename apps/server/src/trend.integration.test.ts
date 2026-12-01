import { describe, expect, it, vi } from "vitest";
import { createApplication } from "@ostudio/application";
import { createNodeOpcuaAdapter } from "@ostudio/node-opcua-adapter";
import {
  addOpcUaTestUInt64Variable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../../packages/node-opcua-adapter/src/test-fixture.js";
import { snapshotForTransport } from "./main.js";
import { createServer } from "./server.js";

describe("Session Trend transport", () => {
  it("preserves a real OPC UA UInt64 maximum through inspection, retention and HTTP snapshot", async () => {
    const fixture = await createOpcUaTestServer();
    const nodeId = "ns=1;s=UInt64Boundary";
    addOpcUaTestUInt64Variable(fixture, nodeId);
    await fixture.server.start();
    const application = createApplication({
      clientFactory: createNodeOpcuaAdapter,
      savedConnections: { list: async () => [], save: async () => {}, remove: async () => {} },
      clock: { now: () => new Date() },
      events: { publish: () => {} },
    });
    const server = await createServer({
      env: {
        OSTUDIO_INSECURE_DEV: "true",
        OSTUDIO_ADMIN_PASSWORD: "correct horse battery staple",
        OSTUDIO_PUBLIC_ORIGIN: "http://localhost:8080",
      },
      runtime: { snapshot: () => snapshotForTransport(application.snapshot()) },
    });
    try {
      await application.connect({ endpointUrl: fixture.endpointUrl, securityMode: "None" });
      await application.inspectVariable(nodeId);
      await application.subscribe(nodeId);
      await vi.waitFor(() => expect(application.getTrend(nodeId).length).toBeGreaterThan(0), { timeout: 10_000 });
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
        inspections: { [nodeId]: { liveValue: { displayValue: "18446744073709551615" } } },
        trends: { [nodeId]: [{ displayValue: "18446744073709551615", chartEligible: false, gapBefore: true }] },
      });
      expect(response.json().trends[nodeId][0]).not.toHaveProperty("chartValue");
    } finally {
      await server.shutdown();
      await application.close();
      await disposeOpcUaTestServer(fixture);
    }
  }, 45_000);
});
