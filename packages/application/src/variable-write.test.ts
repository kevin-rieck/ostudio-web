import { describe, expect, it, vi } from "vitest";
import limits from "../../../testdata/conformance/limits.json";
import scalars from "../../../testdata/conformance/scalar-normalization.json";
import {
  createApplication,
  type OpcUaDataType,
  type OpcUaMutationResult,
  type OpcUaReadRequest,
  type OpcUaReadResult,
  type OpcUaWriteRequest,
} from "./index.js";
import { normalizeScalarWrite, normalizeWriteNodeId } from "./variable-write.js";

const endpointUrl = "opc.tcp://plc:4840";
const nodeId = "ns=2;s=Target";
const operationId = "op-firstvariablewrite000";
const token = "server-token";

function setup() {
  let now = 0;
  let timeout: (() => void) | undefined;
  let loseConnection = () => {};
  const logger = { info: vi.fn() };
  const readMetadata = vi.fn();
  const write = vi.fn(async (request: OpcUaWriteRequest): Promise<OpcUaMutationResult> => ({
    outcome: request.beforeWrite?.() ? "succeeded" : "rejected",
  }));
  const data = (id: number) => {
    const attributes: Record<number, [OpcUaDataType, number | string | null]> = {
      2: ["Int32", 2],
      14: ["NodeId", "ns=0;i=8"],
      15: ["Int32", -1],
      16: ["Null", null],
      17: ["Byte", 3],
      18: ["Byte", 3],
      13: ["Int64", "1234567890123456789"],
    };
    const [dataType, value] = attributes[id] ?? ["Null", null];
    return { status: { name: "Good", value: 0 }, value: { dataType, arrayType: "Scalar" as const, value } };
  };
  const readOne = ({ nodeId, attributeId = 13 }: OpcUaReadRequest) => ({
    nodeId,
    attributeId,
    dataValue: data(attributeId),
  });
  async function read(request: OpcUaReadRequest): Promise<OpcUaReadResult>;
  async function read(request: OpcUaReadRequest[]): Promise<OpcUaReadResult[]>;
  async function read(request: OpcUaReadRequest | OpcUaReadRequest[]): Promise<OpcUaReadResult | OpcUaReadResult[]> {
    if (!Array.isArray(request)) return readOne(request);
    readMetadata(request);
    return request.map(readOne);
  }
  const app = createApplication({
    clock: { now: () => new Date(now) },
    events: { publish: () => undefined },
    logger,
    timers: {
      setTimeout: (callback) => (timeout = callback),
      clearTimeout: () => {
        timeout = undefined;
      },
    },
    savedConnections: { list: async () => [], save: async () => {}, remove: async () => {} },
    clientFactory: () => ({
      connect: async () => ({
        write,
        read,
        browse: async () => ({
          nodeId,
          references: [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        }),
        subscribe: async () => ({ unsubscribe: async () => {} }),
        inspectMethod: async () => ({ inputArguments: [], outputArguments: [] }),
        call: async () => ({ outcome: "rejected" }),
        close: async () => {},
      }),
      discover: async () => ({ endpoints: [], servers: [] }),
      disconnect: async () => {},
      onConnectionLost: (callback) => {
        loseConnection = () => callback({ message: "lost", code: "connection_lost" });
        return () => {};
      },
    }),
  });
  const authority = { authenticatedSession: {}, controllerGeneration: 1, isCurrent: () => true };
  const generations = () => ({
    connectionGeneration: app.snapshot().connection.connectionGeneration,
    safetyGeneration: app.snapshot().safety.safetyGeneration,
  });
  const enable = () => app.setReadOnly(false, "DISABLE_READ_ONLY", generations(), authority.isCurrent);
  const prepare = (id = operationId, dataType = "Int64", targetNodeId = nodeId) =>
    app.prepareVariableWrite(
      {
        operationId: id,
        targetNodeId,
        dataType,
        value: "9223372036854775807",
        ...generations(),
      },
      authority,
      token,
    );
  const confirm = (id = operationId, target = nodeId, principal = authority) =>
    app.confirmVariableWrite(id, token, target, principal, "cor-test");
  return {
    app,
    logger,
    write,
    readMetadata,
    authority,
    prepare,
    confirm,
    enable,
    generations,
    advance: (ms: number) => {
      now += ms;
    },
    expireWrite: () => timeout?.(),
    lose: () => loseConnection(),
  };
}

describe("Variable Node Write scalar normalization", () => {
  it("consumes the cross-target scalar fixtures and rejects malformed representations", () => {
    for (const { dataType, input, normalized } of scalars.cases)
      expect(normalizeScalarWrite(dataType, input)?.value).toBe(normalized);
    for (const { dataType, input } of scalars.rejected) expect(normalizeScalarWrite(dataType, input)).toBeUndefined();
    expect(normalizeScalarWrite("UInt64", "18446744073709551616")).toBeUndefined();
    expect(normalizeScalarWrite("Double", Infinity)).toBeUndefined();
    expect(normalizeScalarWrite("Float", 1e-100)).toBeUndefined();
    expect(normalizeScalarWrite("DateTime", "2026-02-31T00:00:00Z")).toBeUndefined();
    expect(normalizeScalarWrite("DateTime", "2026-02-01T00:00:00Z")?.value).toBe("2026-02-01T00:00:00.000Z");
    expect(normalizeScalarWrite("ByteString", "ZE==")).toBeUndefined();
    expect(normalizeScalarWrite("ByteString", "ZA==")?.value).toBe("ZA==");
    expect(normalizeScalarWrite("String", "\ud800")).toBeUndefined();
    expect(normalizeWriteNodeId("i=00084")).toBe("ns=0;i=84");
    expect(normalizeWriteNodeId("ns=0002;s=Target ")).toBe("ns=2;s=Target ");
    expect(normalizeWriteNodeId("ns=65536;s=Target")).toBeUndefined();
    expect(normalizeWriteNodeId("ns=2;s=Target\ud800")).toBeUndefined();
  });
});

describe("Variable Node Write application safety", () => {
  it("requires explicit fresh disable, rereads metadata, binds target and input, and retains duplicates", async () => {
    const { app, authority, generations, prepare, confirm, write, readMetadata, logger, enable } = setup();
    await app.connect({ endpointUrl });
    await expect(app.setReadOnly(false)).rejects.toMatchObject({ code: "confirmation_required" });
    await expect(prepare()).rejects.toMatchObject({ code: "mutation_not_allowed" });
    const old = generations();
    await enable();
    await expect(app.setReadOnly(false, "DISABLE_READ_ONLY", old, authority.isCurrent)).rejects.toMatchObject({
      code: "safety_generation_mismatch",
    });
    await expect(prepare(operationId, "String")).rejects.toMatchObject({ code: "write_metadata_mismatch" });
    const prepared = await prepare(operationId, "Int64", "ns=02;s=Target");
    expect(prepared).toMatchObject({
      challenge: { operationId, challenge: token, targetNodeId: nodeId, controllerGeneration: 1, ...generations() },
    });
    expect(JSON.stringify(prepared)).not.toContain("9223372036854775807");
    expect(readMetadata).toHaveBeenLastCalledWith(
      [2, 14, 15, 16, 17, 18].map((attributeId) => ({ nodeId, attributeId })),
    );
    await expect(confirm(operationId, nodeId, { ...authority, authenticatedSession: {} })).rejects.toMatchObject({
      code: "challenge_expired",
    });
    const [first, duplicate] = await Promise.all([confirm(), confirm()]);
    expect(first).toMatchObject({ operationId, status: "succeeded", correlationId: "cor-test" });
    expect(duplicate).toEqual({ ...first, status: "retained", retainedStatus: "succeeded" });
    await expect(prepare()).resolves.toEqual({ outcome: duplicate });
    expect(write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        nodeId,
        value: { dataType: "Int64", arrayType: "Scalar", value: "9223372036854775807" },
      }),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/9223372036854775807|1234567890123456789|server-token/);
  });

  it("invalidates mismatches, expiry, safety and controller changes, and reconnect", async () => {
    const { app, authority, prepare, confirm, enable, advance, write } = setup();
    await app.connect({ endpointUrl });
    await enable();
    await prepare("mismatch");
    await expect(confirm("mismatch", "ns=2;s=Other")).rejects.toMatchObject({ code: "challenge_mismatch" });
    await expect(confirm("mismatch")).rejects.toMatchObject({ code: "challenge_expired" });
    await prepare("expired");
    advance(30_000);
    await expect(confirm("expired")).rejects.toMatchObject({ code: "challenge_expired" });
    await prepare("safety");
    await app.setReadOnly(true);
    await enable();
    await expect(confirm("safety")).rejects.toMatchObject({ code: "safety_generation_mismatch" });
    await prepare("takeover");
    await expect(confirm("takeover", nodeId, { ...authority, controllerGeneration: 2 })).rejects.toMatchObject({
      code: "controller_generation_mismatch",
    });
    await prepare("reconnect");
    await app.disconnect();
    await app.connect({ endpointUrl });
    await enable();
    await expect(confirm("reconnect")).rejects.toMatchObject({ code: "challenge_expired" });
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects at the session bound without evicting results or reusing expired preparations", async () => {
    const { app, prepare, confirm, enable, advance, write } = setup();
    const cap = limits.limits.find((limit) => limit.name === "mutationIdsPerSession")!;
    await app.connect({ endpointUrl });
    await enable();
    await prepare();
    await confirm();
    for (let index = 1; index < cap.maximum; index++) await prepare(`op-${index}`);
    advance(30_000);
    await expect(prepare("overflow")).rejects.toMatchObject({ code: cap.overMaximum });
    await expect(confirm()).resolves.toMatchObject({ status: "retained", retainedStatus: "succeeded" });
    expect(write).toHaveBeenCalledTimes(1);
    await app.disconnect();
    await app.connect({ endpointUrl });
    await enable();
    await expect(prepare("overflow-after-reconnect")).rejects.toMatchObject({ code: cap.overMaximum });
  });

  it.each(["timeout", "connection loss", "takeover"])(
    "retains unknown on %s after dispatch and requires deliberate inspection on the original server",
    async (reason) => {
      const { app, prepare, confirm, enable, expireWrite, lose, write, logger, advance: setupAdvance } = setup();
      await app.connect({ endpointUrl });
      await enable();
      await prepare();
      let complete!: (result: OpcUaMutationResult) => void;
      write.mockImplementationOnce(async ({ beforeWrite }) => {
        expect(beforeWrite?.()).toBe(true);
        return new Promise((resolve) => {
          complete = resolve;
        });
      });
      const pending = confirm();
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      if (reason === "timeout") expireWrite();
      else if (reason === "connection loss") lose();
      else app.restoreReadOnly();
      await expect(pending).resolves.toMatchObject({ status: "unknown" });
      complete({ outcome: "succeeded" });
      await expect(confirm()).resolves.toMatchObject({ status: "retained", retainedStatus: "unknown" });
      expect(app.snapshot().safety).toMatchObject({
        readOnly: true,
        writeInspectionRequired: { nodeId, canInspect: reason !== "connection loss" },
      });
      await expect(enable()).rejects.toMatchObject({ code: "write_inspection_required" });
      await app.disconnect();
      await app.connect({ endpointUrl: "opc.tcp://other:4840" });
      await expect(app.inspectAfterUnknownWrite(nodeId, () => true)).rejects.toMatchObject({
        code: "write_inspection_required",
      });
      await expect(enable()).rejects.toMatchObject({ code: "write_inspection_required" });
      await app.disconnect();
      await app.connect({ endpointUrl });
      await app.inspectVariable(nodeId);
      await expect(enable()).rejects.toMatchObject({ code: "write_inspection_required" });
      setupAdvance(1_000);
      await app.inspectAfterUnknownWrite(nodeId, () => true);
      expect(app.snapshot().safety.writeInspectionRequired).toBeUndefined();
      await enable();
      expect(write).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(
        /9223372036854775807|1234567890123456789|server-token/,
      );
    },
  );

  it("consumes a challenge before adapter execution and never dispatches after interrupted revalidation", async () => {
    const { app, prepare, confirm, enable, write } = setup();
    await app.connect({ endpointUrl });
    await enable();
    await prepare();
    let resume!: () => void;
    const sent = vi.fn();
    write.mockImplementationOnce(async ({ beforeWrite }) => {
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      if (beforeWrite?.()) sent();
      return { outcome: "rejected" };
    });
    const pending = confirm();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    app.restoreReadOnly();
    await expect(pending).resolves.toMatchObject({ status: "rejected" });
    resume();
    await expect(confirm()).resolves.toMatchObject({ status: "retained", retainedStatus: "rejected" });
    expect(sent).not.toHaveBeenCalled();
    expect(app.snapshot().safety.writeInspectionRequired).toBeUndefined();
  });
});
