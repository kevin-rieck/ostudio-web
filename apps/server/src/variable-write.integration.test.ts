import { expect, it, vi } from "vitest";
import { createApplication } from "@ostudio/application";
import { createNodeOpcuaAdapter } from "@ostudio/node-opcua-adapter";
import type { MutationChallenge, Snapshot } from "@ostudio/contracts";
import {
  addOpcUaTestWritableVariable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../../packages/node-opcua-adapter/src/test-fixture.js";
import { snapshotForTransport } from "./main.js";
import { createServer } from "./server.js";

it("binds deliberate Variable Node Writes to authenticated controller requests and retains private outcomes", async () => {
  const fixture = await createOpcUaTestServer();
  const onWrite = vi.fn((value: number) => (value === 12 ? "rejected" : value === 13 ? "unknown" : "succeeded"));
  const nodeId = "ns=1;s=WriteFixture";
  addOpcUaTestWritableVariable(fixture, nodeId, onWrite);
  let timestamp = Date.now();
  const logger = { info: vi.fn() };
  const application = createApplication({
    clientFactory: createNodeOpcuaAdapter,
    logger,
    savedConnections: { list: async () => [], save: async () => {}, remove: async () => {} },
    clock: { now: () => new Date(timestamp) },
    events: { publish: () => {} },
  });
  const origin = "http://localhost:8080";
  const password = "correct horse battery staple";
  const server = await createServer({
    env: { OSTUDIO_INSECURE_DEV: "true", OSTUDIO_ADMIN_PASSWORD: password, OSTUDIO_PUBLIC_ORIGIN: origin },
    now: () => timestamp,
    controllerLeaseMilliseconds: 90_000,
    runtime: {
      snapshot: () => snapshotForTransport(application.snapshot()),
      setReadOnly: application.setReadOnly,
      restoreReadOnly: application.restoreReadOnly,
      prepareVariableWrite: application.prepareVariableWrite,
      confirmVariableWrite: application.confirmVariableWrite,
      inspectAfterUnknownWrite: application.inspectAfterUnknownWrite,
      disconnect: application.disconnect,
      inspectVariable: async ({ nodeId }) => {
        await application.inspectVariable(nodeId);
      },
    },
  });
  try {
    await fixture.server.start();
    await application.connect({ endpointUrl: fixture.endpointUrl });
    const login = async () => {
      const response = await server.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin },
        payload: { username: "admin", password },
      });
      expect(response.statusCode).toBe(204);
      return String(response.headers["set-cookie"]).split(";")[0]!;
    };
    const cookie = await login();
    const observer = await login();
    let generation = 0;
    const post = (route: string, payload?: object, session = cookie, requestOrigin = origin) =>
      server.inject({
        method: "POST",
        url: `/api/v1${route}?controllerGeneration=${generation}`,
        headers: { origin: requestOrigin, cookie: session },
        payload,
      });
    const snapshot = () =>
      server.inject({ url: "/api/v1/snapshot", headers: { cookie } }).then((result) => result.json<Snapshot>());
    expect((await post("/controller/attach")).statusCode).toBe(200);
    generation = (await snapshot()).controller.controllerGeneration;
    const write = async (value: number, patch: object = {}, session = cookie) => {
      const current = await snapshot();
      return post(
        "/mutations/prepare",
        {
          operationId: `op-${String(value).padStart(20, "0")}`,
          kind: "variable-write",
          targetNodeId: nodeId,
          dataType: "Double",
          value,
          connectionGeneration: current.connection.connectionGeneration,
          safetyGeneration: current.safety.safetyGeneration,
          ...patch,
        },
        session,
      );
    };
    const setReadOnly = async (readOnly: boolean, session = cookie) => {
      const current = await snapshot();
      return post(
        "/safety/read-only",
        {
          readOnly,
          confirmation: "DISABLE_READ_ONLY",
          connectionGeneration: current.connection.connectionGeneration,
          safetyGeneration: current.safety.safetyGeneration,
        },
        session,
      );
    };
    const prepare = async (value: number, session = cookie) => {
      const result = await write(value, {}, session);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).not.toHaveProperty("challenge.value");
      return result.json<{ challenge: MutationChallenge }>().challenge;
    };
    const confirm = (prepared: MutationChallenge, patch: object = {}, session = cookie) =>
      post(
        `/mutations/${prepared.operationId}/confirm`,
        { challenge: prepared.challenge, targetNodeId: nodeId, ...patch },
        session,
      );

    expect((await post("/safety/read-only", { readOnly: false })).json()).toMatchObject({
      code: "confirmation_required",
    });
    expect((await write(10)).json()).toMatchObject({ code: "mutation_not_allowed" });
    expect((await write(10, {}, "")).statusCode).toBe(401);
    expect((await post("/safety/read-only", { readOnly: true }, cookie, "http://elsewhere.test")).statusCode).toBe(403);
    expect((await write(10, {}, observer)).json()).toMatchObject({ code: "controller_generation_mismatch" });
    expect((await setReadOnly(false)).statusCode).toBe(200);
    const success = await prepare(11);
    expect((await confirm(success, { value: 999 })).statusCode).toBe(400);
    expect((await confirm(success)).json()).toMatchObject({ status: "succeeded" });
    expect((await confirm(success)).json()).toMatchObject({ status: "retained", retainedStatus: "succeeded" });
    expect((await write(11)).json()).toMatchObject({ outcome: { status: "retained", retainedStatus: "succeeded" } });
    expect((await confirm(await prepare(12))).json()).toMatchObject({ status: "rejected", code: "write_rejected" });
    const mismatch = await prepare(14);
    expect((await confirm(mismatch, { targetNodeId: "ns=1;s=Other" })).json()).toMatchObject({
      code: "challenge_mismatch",
    });
    expect((await confirm(mismatch)).statusCode).toBe(410);
    const expired = await prepare(15);
    timestamp += 30_001;
    expect((await confirm(expired)).statusCode).toBe(410);
    const stale = await prepare(16);
    const unknown = await prepare(13);
    expect((await confirm(unknown)).json()).toMatchObject({ status: "unknown" });
    expect((await confirm(unknown)).json()).toMatchObject({ status: "retained", retainedStatus: "unknown" });
    expect((await snapshot()).safety).toMatchObject({
      readOnly: true,
      writeInspectionRequired: { nodeId, canInspect: true },
    });
    expect((await confirm(stale)).json()).toMatchObject({ code: "safety_generation_mismatch" });
    expect((await post("/variables/inspect", { nodeId })).statusCode).toBe(200);
    expect((await setReadOnly(false)).json()).toMatchObject({ code: "write_inspection_required" });
    timestamp += 1_000;
    const inspected = await post("/variables/inspect-after-unknown-write", { nodeId });
    expect(inspected.statusCode, inspected.body).toBe(200);
    expect(inspected.json().safety).not.toHaveProperty("writeInspectionRequired");
    expect((await setReadOnly(false)).statusCode).toBe(200);
    const preTakeover = await prepare(17);
    const takeover = await post("/controller/takeover", undefined, observer);
    expect(takeover.statusCode).toBe(200);
    expect((await confirm(preTakeover)).json()).toMatchObject({ code: "controller_generation_mismatch" });
    generation = takeover.json().controllerGeneration;
    expect((await confirm(success, {}, observer)).statusCode).toBe(410);
    expect((await snapshot()).safety.readOnly).toBe(true);
    expect((await setReadOnly(false, observer)).statusCode).toBe(200);
    const preExpiry = await prepare(18, observer);
    timestamp += 90_001;
    expect((await confirm(preExpiry, {}, observer)).json()).toMatchObject({ code: "controller_generation_mismatch" });
    expect((await snapshot()).safety.readOnly).toBe(true);
    expect(onWrite.mock.calls).toEqual([[11], [12], [13]]);
    expect(logger.info.mock.calls.map(([, record]) => record?.outcome)).toEqual(["succeeded", "rejected", "unknown"]);
    expect(
      logger.info.mock.calls.every(
        ([, record]) => !Object.hasOwn(record ?? {}, "value") && !Object.hasOwn(record ?? {}, "readBack"),
      ),
    ).toBe(true);
  } finally {
    await server.shutdown();
    await disposeOpcUaTestServer(fixture);
  }
}, 45_000);
