import { describe, expect, it, vi } from "vitest";
import { createApplication } from "@ostudio/application";
import { createNodeOpcuaAdapter } from "@ostudio/node-opcua-adapter";
import {
  addOpcUaTestEnumVariable,
  addOpcUaTestUInt64Variable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../../packages/node-opcua-adapter/src/test-fixture.js";
import { snapshotForTransport } from "./main.js";
import { createServer } from "./server.js";

describe("Session Trend transport", () => {
  it("projects real OPC UA UInt64 and declared enum metadata through inspection and Session Trend", async () => {
    const fixture = await createOpcUaTestServer();
    const nodeId = "ns=1;s=UInt64Boundary";
    const enumNodeId = "ns=1;s=StructureTypeValue";
    addOpcUaTestUInt64Variable(fixture, nodeId);
    addOpcUaTestEnumVariable(fixture, enumNodeId);
    await fixture.server.start();
    const application = createApplication({
      clientFactory: createNodeOpcuaAdapter,
      // Test metadata transport without racing the one-second production browse throttle.
      config: { shallowBrowseIntervalMilliseconds: 1 },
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
      await application.inspectVariable(enumNodeId);
      await application.subscribe(enumNodeId);
      await vi.waitFor(() => expect(application.getTrend(enumNodeId).length).toBeGreaterThan(0), { timeout: 10_000 });
      const enumResponse = await server.inject({
        method: "GET",
        url: "/api/v1/snapshot",
        headers: { cookie: String(login.headers["set-cookie"]) },
      });
      expect(enumResponse.json()).toMatchObject({
        inspections: { [enumNodeId]: { liveValue: { displayValue: "StructureWithOptionalFields" } } },
        trends: { [enumNodeId]: [{ displayValue: "StructureWithOptionalFields", chartEligible: false }] },
      });
    } finally {
      await server.shutdown();
      await application.close();
      await disposeOpcUaTestServer(fixture);
    }
  }, 45_000);
});
