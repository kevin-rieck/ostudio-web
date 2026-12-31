import { describe, expect, it } from "vitest";
import diagnosticFixture from "../../../testdata/conformance/diagnostic-redaction.json";
import searchFixture from "../../../testdata/conformance/search-ordering.json";
import reversedSearchFixture from "../../../testdata/conformance/search-reversed-discovery.json";
import savedConnectionFixture from "../../../testdata/conformance/saved-connection-secret-stripping.json";
import {
  createApplication,
  type ApplicationEvent,
  type OpcUaClient,
  type OpcUaDataValue,
  type OpcUaReadRequest,
  type OpcUaSession,
  type SavedConnection,
  type SavedConnectionStore,
} from "./index.js";

const store: SavedConnectionStore = {
  list: async () => [],
  save: async () => undefined,
  remove: async () => undefined,
};

function client(): OpcUaClient {
  return {
    discover: async () => ({ servers: [], endpoints: [] }),
    connect: async () =>
      ({
        browse: async () => ({
          nodeId: "i=84",
          references: [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        }),
        read: async (request) =>
          Array.isArray(request)
            ? request.map((item) => ({
                ...item,
                attributeId: item.attributeId ?? 13,
                dataValue: { status: { name: "Good", value: 0 } },
              }))
            : { ...request, attributeId: request.attributeId ?? 13, dataValue: { status: { name: "Good", value: 0 } } },
        subscribe: async () => ({ unsubscribe: async () => undefined }),
        write: async () => ({ outcome: "succeeded" }),
        inspectMethod: async () => ({ inputArguments: [], outputArguments: [] }),
        call: async () => ({ outcome: "succeeded" }),
        close: async () => undefined,
      }) as OpcUaSession,
    onConnectionLost: () => () => undefined,
    disconnect: async () => undefined,
  };
}

describe("application facade", () => {
  it("starts fail-safe and publishes an immutable connected snapshot", async () => {
    const events: ApplicationEvent[] = [];
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: (event) => events.push(event) },
    });

    expect(application.snapshot()).toMatchObject({
      connection: { state: "disconnected" },
      safety: { readOnly: true, safetyGeneration: 1 },
    });
    expect(Object.isFrozen(application.snapshot())).toBe(true);

    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });

    expect(application.snapshot()).toMatchObject({
      connection: {
        state: "connected",
        endpointUrl: "opc.tcp://plc:4840",
        securityMode: "None",
        securityPolicy: "None",
        identityStatus: "unverified",
      },
      safety: { readOnly: true, safetyGeneration: 2 },
    });
    expect(events.map((event) => event.type)).toEqual([
      "connection-changed",
      "search-changed",
      "connection-changed",
      "safety-changed",
    ]);
  });

  it("ranks explicit Address Space results before shallow results stably", async () => {
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    const result = await application.search(searchFixture.query, [
      { nodeId: "ns=2;s=unbrowsed-exact", aliasNames: ["pressure"], explicitBrowse: false, distance: 1 },
      { nodeId: "ns=2;s=browsed-substring", displayName: "pressure sensor", explicitBrowse: true, distance: 4 },
      { nodeId: "ns=2;s=browsed-browse", browseName: "pressure", explicitBrowse: true, distance: 3 },
      { nodeId: "ns=2;s=browsed-alias", aliasNames: ["pressure"], explicitBrowse: true, distance: 2 },
      { nodeId: "ns=2;s=unbrowsed-prefix", browseName: "pressure value", explicitBrowse: false, distance: 1 },
    ]);
    expect(result.results.map((candidate) => candidate.nodeId)).toEqual(searchFixture.orderedNodeIds);
  });

  it("merges reversed Address Space discovery without losing explicit membership or shortest distance", async () => {
    const run = async (arrivals: typeof reversedSearchFixture.arrivals) => {
      const application = createApplication({
        clientFactory: client,
        savedConnections: store,
        clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
        events: { publish: () => undefined },
      });
      for (const arrival of arrivals) await application.search(reversedSearchFixture.query, [arrival]);
      return application.search(reversedSearchFixture.query);
    };

    for (const result of [
      await run(reversedSearchFixture.arrivals),
      await run(reversedSearchFixture.reversedArrivals),
    ]) {
      expect(result.results).toMatchObject([
        {
          nodeId: "ns=2;s=shared",
          displayName: "pressure sensor",
          browseName: "pressure",
          explicitBrowse: true,
          distance: 2,
        },
      ]);
    }
  });

  it("assigns a relative distance to explicitly browsed Address Space results", async () => {
    let browseCalls = 0;
    let now = Date.parse("2026-01-01T00:00:01.000Z");
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => {
        browseCalls += 1;
        return {
          nodeId: request.nodeId,
          references:
            browseCalls === 2
              ? [
                  {
                    nodeId: "ns=2;s=explicit",
                    browseName: { namespaceIndex: 2, name: "pressure" },
                    displayName: { text: "pressure" },
                    nodeClass: "Variable",
                    isForward: true,
                  },
                ]
              : [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      config: { shallowBrowseRequestBudget: 2 },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.search("missing");
    now += 1_000;
    await application.browse({ nodeId: "i=85" });
    const result = await application.search("pressure");
    expect(result.results).toMatchObject([
      { nodeId: "ns=2;s=explicit", nodeClass: "Variable", explicitBrowse: true, distance: 1 },
    ]);
    expect(result.requests).toBe(2);
    now += 1_000;
    await expect(application.browse({ nodeId: "i=85" })).resolves.toMatchObject({
      truncated: true,
      references: [{ nodeId: "ns=2;s=explicit" }],
    });
    expect(application.snapshot().search.coverage).toBe("incomplete");
    expect(browseCalls).toBe(2);
  });

  it("retains shallow-browsed node classes when merging search candidates", async () => {
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => ({
        nodeId: request.nodeId,
        references: [
          {
            nodeId: "ns=2;s=temperature",
            browseName: { namespaceIndex: 2, name: "Temperature" },
            displayName: { text: "Temperature" },
            nodeClass: "Variable",
            isForward: true,
          },
        ],
        status: { name: "Good", value: 0 },
        requests: 1,
        truncated: false,
      }),
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date() },
      config: { shallowBrowseRequestBudget: 1 },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const first = await application.search("Temperature");
    expect(first.results).toMatchObject([
      { nodeId: "ns=2;s=temperature", nodeClass: "Variable", explicitBrowse: false },
    ]);
    const merged = await application.search("Temperature", [
      { nodeId: "ns=2;s=temperature", displayName: "Temperature", nodeClass: undefined },
    ]);
    expect(merged.results).toMatchObject([
      { nodeId: "ns=2;s=temperature", nodeClass: "Variable", explicitBrowse: true },
    ]);
  });

  it("limits Address Space Search transport to 10,000 matches", async () => {
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date() },
      events: { publish: () => undefined },
    });
    const result = await application.search(
      "pressure",
      Array.from({ length: 10_001 }, (_, index) => ({ nodeId: `node-${index}`, displayName: "pressure" })),
    );
    expect(result.results).toHaveLength(10_000);
    expect(result.coverage).toBe("incomplete");
  });

  it("orders display exact matches and strips secrets from the Saved Connection fixture", async () => {
    const saved: unknown[] = [];
    const application = createApplication({
      clientFactory: client,
      savedConnections: {
        list: async () => [],
        save: async (value) => {
          saved.push(value);
        },
        remove: async () => undefined,
      },
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    const result = await application.search("pressure", [
      { nodeId: "z", displayName: "pressure", explicitBrowse: true, distance: 1 },
      { nodeId: "😀", displayName: "pressure sensor", explicitBrowse: true, distance: 1 },
      { nodeId: "a", browseName: "pressure", explicitBrowse: true, distance: 1 },
    ]);
    expect(result.results.map((candidate) => [candidate.nodeId, candidate.match])).toEqual([
      ["a", "browse-exact"],
      ["z", "display-exact"],
      ["😀", "prefix"],
    ]);
    const input = { ...savedConnectionFixture.input, id: "1", securityMode: "SignAndEncrypt" as const };
    await application.saveSavedConnection(input);
    expect(saved).toEqual([{ ...savedConnectionFixture.stored, id: "1" }]);
    for (const field of savedConnectionFixture.strippedFields) {
      expect(input).toHaveProperty(field);
      expect(saved[0]).not.toHaveProperty(field);
    }
  });

  it("rejects a path as a mounted credential reference", async () => {
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date() },
      events: { publish: () => undefined },
    });
    await expect(
      application.saveSavedConnection({
        ...savedConnectionFixture.input,
        id: "1",
        securityMode: "SignAndEncrypt",
        clientCertificateReference: "D:\\\\private.key",
      }),
    ).rejects.toThrow(/reference/i);
  });

  it("CRUD does not alter an active OPC UA session", async () => {
    const records = new Map<string, SavedConnection>();
    const application = createApplication({
      clientFactory: client,
      savedConnections: {
        list: async () => [...records.values()],
        save: async (connection) => {
          records.set(connection.id, connection);
        },
        remove: async (id) => {
          records.delete(id);
        },
      },
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.saveSavedConnection({
      id: "plc",
      name: "PLC",
      endpoint: "opc.tcp://plc:4840",
      securityPolicy: "None",
      securityMode: "None",
    });
    await application.removeSavedConnection("plc");
    expect(application.snapshot().connection.state).toBe("connected");
    expect(await application.listSavedConnections()).toEqual([]);
  });

  it("redacts endpoint userinfo from connection state and Saved Connections", async () => {
    const events: ApplicationEvent[] = [];
    const saved: unknown[] = [];
    let adapterRequest: string | undefined;
    const opcua = client();
    opcua.connect = async (request) => {
      adapterRequest = request.endpointUrl;
      return client().connect(request);
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: {
        list: async () => [
          {
            id: "stored",
            name: "Stored",
            endpoint: "opc.tcp://stored:stored-secret@plc.example:4840/path",
            securityPolicy: "None",
            securityMode: "None",
          },
        ],
        save: async (connection) => {
          saved.push(connection);
        },
        remove: async () => undefined,
      },
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: (event) => events.push(event) },
    });

    const originalEndpoint = "opc.tcp://adapter:connect-secret@plc.example:4840/path";
    await application.connect({ endpointUrl: originalEndpoint });
    await application.saveSavedConnection({
      id: "saved",
      name: "Saved",
      endpoint: "opc.tcp://persist:save-secret@plc.example:4840/path",
      securityPolicy: "None",
      securityMode: "None",
    });
    const listed = await application.listSavedConnections();

    expect(adapterRequest).toBe(originalEndpoint);
    expect(application.snapshot().connection.endpointUrl).toBe("opc.tcp://plc.example:4840/path");
    expect(listed[0]?.endpoint).toBe("opc.tcp://plc.example:4840/path");
    expect(saved[0]).toMatchObject({ endpoint: "opc.tcp://plc.example:4840/path" });
    expect(JSON.stringify({ snapshot: application.snapshot(), events, listed, saved })).not.toMatch(
      /connect-secret|stored-secret|save-secret/,
    );
  });

  it("drops shallow-browse results from an old connection and resets its queue", async () => {
    let releaseOldBrowse!: () => void;
    const oldBrowse = new Promise<void>((resolve) => {
      releaseOldBrowse = resolve;
    });
    let connections = 0;
    const browsed: string[] = [];
    const opcua = client();
    opcua.connect = async (request) => {
      const session = await client().connect(request);
      connections += 1;
      return {
        ...session,
        browse: async (browseRequest) => {
          browsed.push(browseRequest.nodeId);
          if (connections === 1) await oldBrowse;
          return {
            nodeId: browseRequest.nodeId,
            references: [],
            status: { name: "Good", value: 0 },
            requests: 1,
            truncated: false,
          };
        },
      };
    };
    let now = 0;
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    const pendingSearch = application.search("missing");
    await Promise.resolve();
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    releaseOldBrowse();
    await pendingSearch;
    expect(application.snapshot().search.requests).toBe(0);
    now = 1_000;
    await application.search("missing-again");
    expect(browsed).toEqual(["i=85", "i=85"]);
  });

  it("drops a stale shallow-browse index from an old connection", async () => {
    let releaseOldBrowse!: () => void;
    const oldBrowse = new Promise<void>((resolve) => {
      releaseOldBrowse = resolve;
    });
    let connections = 0;
    const opcua = client();
    opcua.connect = async (request) => {
      const session = await client().connect(request);
      connections += 1;
      return {
        ...session,
        browse: async (browseRequest) => {
          const oldSession = connections === 1;
          if (oldSession) await oldBrowse;
          return {
            nodeId: browseRequest.nodeId,
            references: oldSession
              ? [
                  {
                    nodeId: "ns=2;s=stale",
                    browseName: { namespaceIndex: 2, name: "pressure" },
                    displayName: { text: "pressure" },
                    nodeClass: "Object",
                    isForward: true,
                  },
                ]
              : [],
            status: { name: "Good", value: 0 },
            requests: 1,
            truncated: false,
          };
        },
      };
    };
    let now = 0;
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    const pendingSearch = application.search("pressure");
    await Promise.resolve();
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    releaseOldBrowse();
    await pendingSearch;
    now = 1_000;
    const result = await application.search("pressure");
    expect(result.results.map((candidate) => candidate.nodeId)).toEqual([]);
  });

  it("continues rate-limited shallow browsing when a matching result already exists", async () => {
    let now = 0;
    const browsed: string[] = [];
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => {
        browsed.push(request.nodeId);
        return {
          nodeId: request.nodeId,
          references:
            request.nodeId === "i=85"
              ? [
                  {
                    nodeId: "ns=2;s=child",
                    browseName: { namespaceIndex: 2, name: "pressure" },
                    displayName: { text: "pressure" },
                    nodeClass: "Object",
                    isForward: true,
                  },
                ]
              : [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const first = await application.search("pressure");
    expect(first.results.map((result) => result.nodeId)).toEqual(["ns=2;s=child"]);
    expect(first.coverage).toBe("incomplete");
    now = 1_000;
    const second = await application.search("pressure");
    expect(second.coverage).toBe("incomplete");
    expect(browsed).toEqual(["i=85", "ns=2;s=child"]);
  });

  it("preserves shallow-browse traversal distance in deterministic search ordering", async () => {
    let now = 0;
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => ({
        nodeId: request.nodeId,
        references:
          request.nodeId === "i=85"
            ? [
                {
                  nodeId: "ns=2;s=near",
                  browseName: { namespaceIndex: 2, name: "pressure" },
                  displayName: { text: "near" },
                  nodeClass: "Object",
                  isForward: true,
                },
              ]
            : request.nodeId === "ns=2;s=near"
              ? [
                  {
                    nodeId: "ns=2;s=far",
                    browseName: { namespaceIndex: 2, name: "pressure" },
                    displayName: { text: "far" },
                    nodeClass: "Object",
                    isForward: true,
                  },
                ]
              : [],
        status: { name: "Good", value: 0 },
        requests: 1,
        truncated: false,
      }),
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.search("pressure");
    now = 1_000;
    await application.search("pressure");
    now = 2_000;
    const result = await application.search("pressure");
    expect(result.results.map(({ nodeId, distance }) => [nodeId, distance])).toEqual([
      ["ns=2;s=near", 1],
      ["ns=2;s=far", 2],
    ]);
  });

  it("exposes no direct mutation facade and counts shallow browsing one request at a time", async () => {
    let browseCalls = 0;
    let browseMaxRequests: number | undefined;
    const opcua = client();
    const browseNodeIds: string[] = [];
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => {
        browseCalls += 1;
        browseNodeIds.push(request.nodeId);
        browseMaxRequests = request.maxRequests;
        return {
          nodeId: request.nodeId,
          references:
            request.nodeId === "i=85"
              ? [
                  {
                    nodeId: "ns=2;s=child",
                    browseName: { namespaceIndex: 2, name: "child" },
                    displayName: { text: "child" },
                    nodeClass: "Object",
                    isForward: true,
                  },
                ]
              : [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        };
      },
    });
    let now = 0;
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      timers: {
        setTimeout: (callback) => {
          callback();
          return 1;
        },
        clearTimeout: () => undefined,
      },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    expect("write" in application).toBe(false);
    await application.search("missing");
    expect(browseCalls).toBe(1);
    expect(browseMaxRequests).toBe(1);
    now = 1_000;
    await application.search("missing-again");
    expect(browseCalls).toBe(2);
    expect(browseNodeIds).toEqual(["i=85", "ns=2;s=child"]);
  });

  it("records only bounded, redacted diagnostics for connection failures", async () => {
    const messages: Array<{ message: string; details?: Record<string, unknown> }> = [];
    const application = createApplication({
      clientFactory: () => ({
        ...client(),
        connect: async () => {
          throw new Error("password=must-not-survive C:\\certs\\client.key");
        },
      }),
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      logger: {
        info: (message, details) => messages.push({ message, details }),
        error: (message, details) => messages.push({ message, details }),
      },
      events: { publish: () => undefined },
    });
    await expect(application.connect({ endpointUrl: "opc.tcp://admin:secret@plc.example:4840" })).rejects.toThrow();
    const diagnostic = application.snapshot().diagnostics[0];
    expect(diagnostic).toMatchObject({
      endpoint: diagnosticFixture.safeRecord.endpoint,
      outcome: diagnosticFixture.safeRecord.outcome,
    });
    for (const field of diagnosticFixture.removedFields) expect(diagnostic).not.toHaveProperty(field);
    expect(JSON.stringify(application.snapshot().diagnostics)).not.toMatch(/must-not-survive|client\\.key|secret/);
    expect(JSON.stringify(messages)).not.toMatch(/must-not-survive|client\\.key|secret/);
  });

  it("bounds concurrent safe reads", async () => {
    let active = 0;
    let maximum = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const session = await connect(request);
      const read: OpcUaSession["read"] = (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        active += 1;
        maximum = Math.max(maximum, active);
        await gate;
        active -= 1;
        if (Array.isArray(request))
          return request.map((item) => ({
            ...item,
            attributeId: item.attributeId ?? 13,
            dataValue: { status: { name: "Good", value: 0 } },
          }));
        return {
          ...request,
          attributeId: request.attributeId ?? 13,
          dataValue: { status: { name: "Good", value: 0 } },
        };
      }) as OpcUaSession["read"];
      return { ...session, read };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      config: { maxSafeReadConcurrency: 2 },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const pending = Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        application.inspectVariable(`ns=2;s=level-${index}`, { nodeId: `ns=2;s=level-${index}` }),
      ),
    );
    for (let attempt = 0; attempt < 10 && maximum < 2; attempt += 1) await Promise.resolve();
    expect(maximum).toBe(2);
    release();
    await pending;
  });

  it("enforces the Watchlist bound without evicting existing nodes", async () => {
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      config: { watchlistLimit: 2 },
      events: { publish: () => undefined },
    });
    await application.addToWatchlist("ns=2;s=one");
    await application.addToWatchlist("ns=2;s=two");
    await expect(application.addToWatchlist("ns=2;s=three")).rejects.toMatchObject({ code: "watchlist_limit_reached" });
    expect(application.snapshot().watchlist).toEqual(["ns=2;s=one", "ns=2;s=two"]);
  });

  it("does not infer Variable Node ValueRank or ArrayDimensions from the current Variant", async () => {
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const session = await connect(request);
      return {
        ...session,
        read: (async (readRequest: OpcUaReadRequest | OpcUaReadRequest[]) => {
          const result = {
            nodeId: "ns=2;s=array",
            attributeId: 13,
            dataValue: {
              status: { name: "Good", value: 0 },
              value: { dataType: "Double" as const, arrayType: "Array" as const, value: [1, 2], dimensions: [2] },
            },
          };
          return Array.isArray(readRequest) ? readRequest.map(() => result) : result;
        }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const inspection = await application.inspectVariable("ns=2;s=array", { nodeId: "ns=2;s=array" });
    expect(inspection.metadata).toMatchObject({ dataType: "Double" });
    expect(inspection.metadata).not.toHaveProperty("valueRank");
    expect(inspection.metadata).not.toHaveProperty("arrayDimensions");
  });

  it("bounds retained inspections while preserving the focused Variable Node and Watchlist", async () => {
    const application = createApplication({
      clientFactory: client,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      config: { watchlistLimit: 2 },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    for (const nodeId of ["ns=2;s=watched-one", "ns=2;s=watched-two"]) {
      await application.inspectVariable(nodeId, { nodeId });
      await application.addToWatchlist(nodeId);
    }
    for (let index = 0; index < 105; index += 1)
      await application.inspectVariable(`ns=2;s=inspection-${index}`, { nodeId: `ns=2;s=inspection-${index}` });
    await application.inspectVariable("ns=2;s=watched-one", { nodeId: "ns=2;s=watched-one" });
    await application.inspectVariable("ns=2;s=inspection-105", { nodeId: "ns=2;s=inspection-105" });
    const inspections = application.snapshot().inspections;
    expect(Object.keys(inspections)).toHaveLength(100);
    expect(inspections).toHaveProperty("ns=2;s=inspection-105");
    expect(inspections).toHaveProperty("ns=2;s=watched-one");
    expect(inspections).toHaveProperty("ns=2;s=watched-two");
    expect(inspections).not.toHaveProperty("ns=2;s=inspection-0");
  });

  it("retains all 100 watched inspections and the focused node across subscription updates", async () => {
    const handlers = new Map<string, (value: OpcUaDataValue) => void>();
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      subscribe: async ({ nodeId }, handler) => {
        handlers.set(nodeId, handler);
        return { unsubscribe: async () => undefined };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    for (let index = 0; index < 100; index += 1) {
      const nodeId = `watched-${index}`;
      await application.inspectVariable(nodeId, { nodeId, range: { high: 10 } });
      await application.addToWatchlist(nodeId);
      await application.subscribe(nodeId);
    }
    for (let index = 0; index < 5; index += 1) {
      const nodeId = `focused-${index}`;
      await application.inspectVariable(nodeId, { nodeId });
    }
    handlers.get("watched-0")?.({
      status: { name: "Good", value: 0 },
      value: { dataType: "Double", arrayType: "Scalar", value: 20 },
    });
    const inspections = application.snapshot().inspections;
    expect(Object.keys(inspections)).toHaveLength(101);
    for (let index = 0; index < 100; index += 1) expect(inspections).toHaveProperty(`watched-${index}`);
    expect(inspections).toHaveProperty("focused-4");
    expect(inspections).not.toHaveProperty("focused-0");
    expect(inspections["watched-0"]).toMatchObject({ value: { value: { value: 20 } }, outOfRange: true });
  });

  it("validates and inspects Variable Node attributes and engineering properties, retrying rate-limited browsing", async () => {
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    let nodeClass = 2;
    let badNodeClassStatus = false;
    let invalidMetadata = false;
    let browseFailure = false;
    const reads: OpcUaReadRequest[][] = [];
    const browses: string[] = [];
    const delays: number[] = [];
    const publishedBrowseIds: (string | undefined)[] = [];
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      browse: async ({ nodeId }) => {
        browses.push(nodeId);
        if (browseFailure) throw new Error("browse failed");
        const names = nodeId === "parent" ? ["level"] : ["EURange", "EngineeringUnits"];
        return {
          nodeId,
          references: names.map((name) => ({
            nodeId: name,
            browseName: { namespaceIndex: 2, name },
            displayName: { text: name === "level" ? "Tank level" : name },
            nodeClass: "Variable" as const,
            isForward: true,
          })),
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        };
      },
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const items = Array.isArray(request) ? request : [request];
        reads.push(items);
        const results = items.map((item) => {
          const attributeId = item.attributeId ?? 13;
          const value =
            item.nodeId === "EURange"
              ? invalidMetadata
                ? { low: "bad", high: 10 }
                : { low: 0, high: 10 }
              : item.nodeId === "EngineeringUnits"
                ? invalidMetadata
                  ? { displayName: { text: 123 } }
                  : { displayName: { text: "bar" } }
                : attributeId === 2
                  ? nodeClass
                  : attributeId === 14
                    ? invalidMetadata
                      ? "ns=2;i=11"
                      : "i=11"
                    : attributeId === 15
                      ? invalidMetadata
                        ? -4
                        : 1
                      : attributeId === 16
                        ? invalidMetadata
                          ? [3, -1]
                          : [3]
                        : 12;
          return {
            ...item,
            attributeId,
            dataValue: {
              status: { name: attributeId === 2 && badNodeClassStatus ? "Bad" : "Good", value: 0 },
              value: { dataType: "Double" as const, arrayType: "Scalar" as const, value },
            },
          };
        });
        return Array.isArray(request) ? results : results[0]!;
      }) as OpcUaSession["read"],
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      timers: {
        setTimeout: (callback, delay) => {
          delays.push(delay);
          now += delay;
          callback();
          return 0;
        },
        clearTimeout: () => undefined,
      },
      events: { publish: (event) => publishedBrowseIds.push(event.snapshot.browsed?.nodeId) },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.browse({ nodeId: "parent" });
    publishedBrowseIds.length = 0;
    const inspection = await application.inspectVariable("level");
    expect(delays).toEqual([1_000]);
    expect(browses).toEqual(["parent", "level"]);
    expect(application.snapshot().browsed).toMatchObject({ nodeId: "parent", references: [{ nodeId: "level" }] });
    expect(publishedBrowseIds.length).toBeGreaterThan(0);
    expect(publishedBrowseIds.every((nodeId) => nodeId === "parent")).toBe(true);
    expect(reads.map((items) => items.map((item) => [item.nodeId, item.attributeId ?? 13]))).toEqual([
      [
        ["level", 2],
        ["level", 14],
        ["level", 15],
        ["level", 16],
      ],
      [
        ["EURange", 13],
        ["EngineeringUnits", 13],
      ],
      [["level", 13]],
    ]);
    expect(inspection).toMatchObject({
      metadata: {
        browseName: { namespaceIndex: 2, name: "level" },
        displayName: { text: "Tank level" },
        dataType: "Double",
        valueRank: 1,
        arrayDimensions: [3],
        range: { low: 0, high: 10 },
        engineeringUnit: "bar",
      },
      outOfRange: true,
    });
    nodeClass = 1;
    await expect(application.inspectVariable("level")).rejects.toMatchObject({ code: "invalid_request" });
    nodeClass = 2;
    badNodeClassStatus = true;
    await expect(application.inspectVariable("level")).rejects.toMatchObject({ code: "invalid_request" });
    expect(browses).toEqual(["parent", "level"]);
    badNodeClassStatus = false;
    invalidMetadata = true;
    now += 1_000;
    const invalid = await application.inspectVariable("level");
    expect(invalid.metadata).toMatchObject({ dataType: "Double", range: { high: 10 } });
    expect(invalid.metadata).not.toHaveProperty("valueRank");
    expect(invalid.metadata).not.toHaveProperty("arrayDimensions");
    expect(invalid.metadata).not.toHaveProperty("engineeringUnit");
    now += 1_000;
    browseFailure = true;
    await expect(application.inspectVariable("level")).rejects.toThrow("browse failed");
    expect(delays).toEqual([1_000]);
  });

  it("resolves Variable Node Inspection names from an earlier browse without Address Space Search", async () => {
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const session = await connect(request);
      return {
        ...session,
        browse: async ({ nodeId }) => ({
          ...(await session.browse({ nodeId })),
          nodeId,
          references:
            nodeId === "parent-a"
              ? [
                  {
                    nodeId: "level",
                    browseName: { namespaceIndex: 2, name: "level" },
                    displayName: { text: "Tank level" },
                    nodeClass: "Variable",
                    isForward: true,
                  },
                ]
              : [],
        }),
        read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
          if (!Array.isArray(request)) return session.read(request);
          return (await session.read(request)).map((item) =>
            item.attributeId === 2
              ? {
                  ...item,
                  dataValue: {
                    ...item.dataValue,
                    value: { dataType: "Int32", arrayType: "Scalar", value: 2 } as const,
                  },
                }
              : item,
          );
        }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.browse({ nodeId: "parent-a" });
    now += 1_000;
    await application.browse({ nodeId: "parent-b" });
    now += 1_000;

    expect(application.snapshot().search.results).toEqual([]);
    expect((await application.inspectVariable("level")).metadata).toMatchObject({
      browseName: { name: "level" },
      displayName: { text: "Tank level" },
    });
    expect(application.snapshot().browsed?.nodeId).toBe("parent-b");
  });

  it("does not retry inspection browsing on a replacement session", async () => {
    let resume!: () => void;
    let timerStarted!: () => void;
    const timerReady = new Promise<void>((resolve) => {
      timerStarted = resolve;
    });
    let connections = 0;
    let replacementBrowses = 0;
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const session = await connect(request);
      connections += 1;
      const isReplacement = connections > 1;
      return {
        ...session,
        browse: async (browseRequest) => {
          if (isReplacement) replacementBrowses += 1;
          return session.browse(browseRequest);
        },
        read: (async (readRequest: OpcUaReadRequest | OpcUaReadRequest[]) => {
          const items = Array.isArray(readRequest) ? readRequest : [readRequest];
          const results = items.map((item) => ({
            ...item,
            attributeId: item.attributeId ?? 13,
            dataValue: {
              status: { name: "Good", value: 0 },
              value: { dataType: "Int32" as const, arrayType: "Scalar" as const, value: 2 },
            },
          }));
          return Array.isArray(readRequest) ? results : results[0]!;
        }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      timers: {
        setTimeout: (callback) => {
          resume = callback;
          timerStarted();
          return 0;
        },
        clearTimeout: () => undefined,
      },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    await application.browse({ nodeId: "parent" });
    const pending = application.inspectVariable("level");
    const rejected = expect(pending).rejects.toMatchObject({ code: "connection_required" });
    await timerReady;
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    resume();
    await rejected;
    expect(replacementBrowses).toBe(0);
    expect(application.snapshot().inspections).toEqual({});
  });

  it("classifies only declared finite numeric scalar samples as chart coordinates", async () => {
    const handlers = new Map<string, (value: OpcUaDataValue) => void>();
    const declarations: Record<string, string> = {
      double: "i=11",
      integer: "i=6",
      enum: "ns=2;i=9001",
      unknown: "ns=2;i=9002",
      uint64: "i=9",
      int64: "i=8",
      boolean: "i=1",
      string: "i=12",
      array: "i=11",
      matrix: "i=11",
    };
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const read = (item: OpcUaReadRequest) => ({
          ...item,
          attributeId: item.attributeId ?? 13,
          dataValue: {
            status: { name: "Good", value: 0 },
            value: {
              dataType: "NodeId" as const,
              arrayType: "Scalar" as const,
              value: declarations[item.nodeId] ?? null,
            },
          },
        });
        return Array.isArray(request) ? request.map(read) : read(request);
      }) as OpcUaSession["read"],
      subscribe: async ({ nodeId }, handler) => {
        handlers.set(nodeId, handler);
        return { unsubscribe: async () => undefined };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const samples: Array<[string, NonNullable<OpcUaDataValue["value"]>, number | undefined]> = [
      ["double", { dataType: "Double", arrayType: "Scalar", value: 1.5 }, 1.5],
      ["integer", { dataType: "Int32", arrayType: "Scalar", value: 3 }, 3],
      ["enum", { dataType: "Int32", arrayType: "Scalar", value: 3 }, undefined],
      ["unknown", { dataType: "Double", arrayType: "Scalar", value: 3 }, undefined],
      ["uint64", { dataType: "UInt64", arrayType: "Scalar", value: "18446744073709551615" }, undefined],
      ["int64", { dataType: "Int64", arrayType: "Scalar", value: "-9223372036854775808" }, undefined],
      ["boolean", { dataType: "Boolean", arrayType: "Scalar", value: true }, undefined],
      ["string", { dataType: "String", arrayType: "Scalar", value: "3" }, undefined],
      ["array", { dataType: "Double", arrayType: "Array", value: [3] }, undefined],
      ["matrix", { dataType: "Double", arrayType: "Matrix", value: [3], dimensions: [1, 1] }, undefined],
    ];
    for (const [nodeId, value, chartValue] of samples) {
      await application.subscribe(nodeId);
      handlers.get(nodeId)!({ status: { name: "Good", value: 0 }, value });
      expect(application.getTrend(nodeId)[0]).toMatchObject({
        value: value.value,
        chartEligible: chartValue !== undefined,
        gapBefore: true,
      });
      expect(application.getTrend(nodeId)[0]?.chartValue).toBe(chartValue);
    }
  });

  it("marks timestamp provenance and boundaries for quality, missing data, restart and loss, not quiet time", async () => {
    const handlers: Array<(value: OpcUaDataValue) => void> = [];
    let lose = () => {};
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lose = () => listener({ code: "connection_lost", message: "lost" });
      return () => {};
    };
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const read = (item: OpcUaReadRequest) => ({
          ...item,
          attributeId: item.attributeId ?? 13,
          dataValue: {
            status: { name: "Good", value: 0 },
            value:
              item.attributeId === 14
                ? { dataType: "NodeId" as const, arrayType: "Scalar" as const, value: "i=11" }
                : { dataType: "Double" as const, arrayType: "Scalar" as const, value: 1 },
          },
        });
        return Array.isArray(request) ? request.map(read) : read(request);
      }) as OpcUaSession["read"],
      subscribe: async (_request, handler) => {
        handlers.push(handler);
        return { unsubscribe: async () => {} };
      },
    });
    let now = new Date("2026-01-01T00:00:00Z");
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => now },
      events: { publish: () => {} },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.inspectVariable("node", { nodeId: "node" });
    await application.subscribe("node");
    const good = {
      status: { name: "Good", value: 0 },
      value: { dataType: "Double" as const, arrayType: "Scalar" as const, value: 2 },
    };
    handlers[0]!({ ...good, sourceTimestamp: "2026-01-01T00:00:01Z", serverTimestamp: "2026-01-01T00:00:02Z" });
    now = new Date("2026-02-01T00:00:00Z");
    handlers[0]!({ ...good, serverTimestamp: "2026-01-01T00:00:02Z" });
    handlers[0]!({ ...good, status: { name: "Uncertain", value: 0x40000000 } });
    handlers[0]!(good);
    handlers[0]!({ ...good, status: { name: "Bad", value: 0x80000000 } });
    handlers[0]!({ ...good, value: { ...good.value, value: "NaN" } });
    handlers[0]!({ ...good, value: { ...good.value, value: Infinity } });
    handlers[0]!({ status: good.status });
    handlers[0]!(good);
    expect(
      application
        .getTrend("node")
        .map(({ timestampSource, chartEligible, gapBefore }) => [timestampSource, chartEligible, gapBefore]),
    ).toEqual([
      ["source", true, true],
      ["server", true, false],
      ["receipt", false, false],
      ["receipt", true, true],
      ["receipt", false, false],
      ["receipt", false, true],
      ["receipt", false, true],
      ["receipt", false, true],
      ["receipt", true, true],
    ]);
    await application.unsubscribe("node");
    handlers[0]!(good);
    await application.subscribe("node");
    handlers[1]!(good);
    expect(application.getTrend("node")).toHaveLength(10);
    expect(application.getTrend("node").at(-1)).toMatchObject({ chartEligible: true, gapBefore: true });
    lose();
    handlers[1]!(good);
    expect(application.getTrend("node")).toHaveLength(10);
    expect(application.snapshot().inspections.node?.stale).toBe(true);
    expect(application.snapshot().connection.state).toBe("connection-lost");
  });

  it("uses trusted enum property labels without charting integer enum codes", async () => {
    let handler!: (value: OpcUaDataValue) => void;
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      browse: async ({ nodeId }) => ({
        nodeId,
        status: { name: "Good", value: 0 },
        requests: 1,
        truncated: false,
        references: [
          {
            nodeId: "labels",
            browseName: { namespaceIndex: 0, name: "EnumStrings" },
            displayName: { text: "EnumStrings" },
            nodeClass: "Variable" as const,
            referenceTypeId: "i=46",
            isForward: true,
          },
          {
            nodeId: "values",
            browseName: { namespaceIndex: 0, name: "EnumValues" },
            displayName: { text: "EnumValues" },
            nodeClass: "Variable" as const,
            referenceTypeId: "i=46",
            isForward: true,
          },
        ],
      }),
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const read = (item: OpcUaReadRequest) => ({
          ...item,
          attributeId: item.attributeId ?? 13,
          dataValue: {
            status: { name: "Good", value: 0 },
            value:
              item.nodeId === "labels"
                ? {
                    dataType: "LocalizedText" as const,
                    arrayType: "Array" as const,
                    value: [{ text: "Off" }, { text: "On" }],
                  }
                : item.nodeId === "values"
                  ? {
                      dataType: "ExtensionObject" as const,
                      arrayType: "Array" as const,
                      value: [{ value: "7", displayName: { text: "Fault" } }],
                    }
                  : item.attributeId === 14
                    ? { dataType: "NodeId" as const, arrayType: "Scalar" as const, value: "i=6" }
                    : {
                        dataType: "Int32" as const,
                        arrayType: "Scalar" as const,
                        value: item.attributeId === 2 ? 2 : 1,
                      },
          },
        });
        return Array.isArray(request) ? request.map(read) : read(request);
      }) as OpcUaSession["read"],
      subscribe: async (_request, next) => {
        handler = next;
        return { unsubscribe: async () => {} };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01") },
      events: { publish: () => {} },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.inspectVariable("node");
    await application.subscribe("node");
    handler({ status: { name: "Good", value: 0 }, value: { dataType: "Int32", arrayType: "Scalar", value: 1 } });
    handler({ status: { name: "Good", value: 0 }, value: { dataType: "Int32", arrayType: "Scalar", value: 7 } });
    handler({ status: { name: "Good", value: 0 }, value: { dataType: "Int32", arrayType: "Scalar", value: 9 } });
    expect(application.getTrend("node")).toMatchObject([
      { value: 1, enumLabel: "On", chartEligible: false },
      { value: 7, enumLabel: "Fault", chartEligible: false },
      { value: 9, chartEligible: false },
    ]);
    expect(application.getTrend("node")[2]?.enumLabel).toBeUndefined();
  });

  it.each(["enum", "engineering", "loss"] as const)(
    "preserves inspection behavior when %s metadata reading fails",
    async (failure) => {
      let handler!: (value: OpcUaDataValue) => void;
      let lost!: () => void;
      let started!: () => void;
      let release!: () => void;
      const enumReadStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const pendingEnumRead = new Promise<void>((resolve) => {
        release = resolve;
      });
      const opcua = client();
      opcua.onConnectionLost = (listener) => {
        lost = () => listener({ code: "connection_lost", message: "lost" });
        return () => {};
      };
      const connect = opcua.connect;
      opcua.connect = async (request) => ({
        ...(await connect(request)),
        browse: async ({ nodeId }) => ({
          nodeId,
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
          references: [
            {
              nodeId: "range",
              browseName: { namespaceIndex: 0, name: "EURange" },
              displayName: { text: "EURange" },
              nodeClass: "Variable" as const,
              referenceTypeId: "i=46",
              isForward: true,
            },
            {
              nodeId: "labels",
              browseName: { namespaceIndex: 0, name: "EnumStrings" },
              displayName: { text: "EnumStrings" },
              nodeClass: "Variable" as const,
              referenceTypeId: "i=46",
              isForward: true,
            },
          ],
        }),
        read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
          const items = Array.isArray(request) ? request : [request];
          if (items.some((item) => item.nodeId === "range") && failure === "engineering")
            throw new Error("engineering read failed");
          if (items.some((item) => item.nodeId === "labels")) {
            if (failure === "loss") {
              started();
              await pendingEnumRead;
            }
            throw new Error("enum read failed");
          }
          const results = items.map((item) => ({
            ...item,
            attributeId: item.attributeId ?? 13,
            dataValue: {
              status: { name: "Good", value: 0 },
              value:
                item.nodeId === "range"
                  ? { dataType: "ExtensionObject" as const, arrayType: "Scalar" as const, value: { low: 0, high: 10 } }
                  : item.attributeId === 14
                    ? { dataType: "NodeId" as const, arrayType: "Scalar" as const, value: "i=6" }
                    : {
                        dataType: "Int32" as const,
                        arrayType: "Scalar" as const,
                        value: item.attributeId === 2 ? 2 : 1,
                      },
            },
          }));
          return Array.isArray(request) ? results : results[0]!;
        }) as OpcUaSession["read"],
        subscribe: async (_request, next) => {
          handler = next;
          return { unsubscribe: async () => {} };
        },
      });
      const application = createApplication({
        clientFactory: () => opcua,
        savedConnections: store,
        clock: { now: () => new Date("2026-01-01") },
        events: { publish: () => {} },
      });
      await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
      const inspection = application.inspectVariable("node");
      if (failure === "engineering") {
        await expect(inspection).rejects.toThrow("engineering read failed");
      } else if (failure === "loss") {
        const rejected = expect(inspection).rejects.toMatchObject({ code: "connection_required" });
        await enumReadStarted;
        lost();
        release();
        await rejected;
        expect(application.snapshot().inspections).toEqual({});
      } else {
        await expect(inspection).resolves.toMatchObject({
          value: { value: { value: 1 } },
          metadata: { range: { low: 0, high: 10 } },
          enumLabels: {},
        });
        await application.addToWatchlist("node");
        await application.subscribe("node");
        handler({ status: { name: "Good", value: 0 }, value: { dataType: "Int32", arrayType: "Scalar", value: 1 } });
        expect(application.snapshot().watchlist).toEqual(["node"]);
        expect(application.getTrend("node")[0]).toMatchObject({ value: 1, chartEligible: false });
        expect(application.getTrend("node")[0]?.enumLabel).toBeUndefined();
      }
    },
  );

  it.each([
    ["EnumStrings", "ok", "Declared"],
    ["EnumValues", "ok", "Declared"],
    ["EnumStrings", "bad-status", undefined],
    ["EnumStrings", "browse-error", undefined],
    ["EnumStrings", "read-error", undefined],
    ["EnumStrings", "budget", undefined],
    ["EnumStrings", "invalid-type", undefined],
    ["EnumStrings", "invalid-guid", undefined],
    ["EnumStrings", "invalid-namespace", undefined],
    ["EnumStrings", "bad-type-status", undefined],
    ["EnumStrings", "wrong-reference", undefined],
  ] as const)("looks up %s DataType labels with %s and falls back safely", async (propertyName, mode, expected) => {
    let now = Date.parse("2026-01-01T00:00:00.000Z");
    let handler!: (value: OpcUaDataValue) => void;
    const requests: Array<{ nodeId: string; referenceTypeId?: string; maxRequests?: number }> = [];
    const browseTimes: number[] = [];
    const reads: string[] = [];
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      browse: async (request) => {
        requests.push(request);
        browseTimes.push(now);
        if (request.nodeId === "ns=2;i=1001" && mode === "browse-error") throw new Error("unavailable");
        const typeBrowse = request.nodeId === "ns=2;i=1001";
        return {
          nodeId: request.nodeId,
          status: {
            name: mode === "bad-status" && typeBrowse ? "Bad" : "Good",
            value: mode === "bad-status" && typeBrowse ? 0x80000000 : 0,
          },
          requests: 1,
          truncated: false,
          references: typeBrowse
            ? [
                {
                  nodeId: "rogue",
                  browseName: { namespaceIndex: 0, name: propertyName },
                  displayName: { text: propertyName },
                  nodeClass: "Variable" as const,
                  referenceTypeId: "i=47",
                  isForward: true,
                },
                {
                  nodeId: "labels",
                  browseName: { namespaceIndex: 0, name: propertyName },
                  displayName: { text: propertyName },
                  nodeClass: "Variable" as const,
                  referenceTypeId: mode === "wrong-reference" ? "i=47" : "i=46",
                  isForward: true,
                },
                {
                  nodeId: "inverse",
                  browseName: { namespaceIndex: 0, name: propertyName },
                  displayName: { text: propertyName },
                  nodeClass: "Variable" as const,
                  referenceTypeId: "i=46",
                  isForward: false,
                },
              ]
            : [
                {
                  nodeId: "instance-rogue",
                  browseName: { namespaceIndex: 0, name: "EnumStrings" },
                  displayName: { text: "EnumStrings" },
                  nodeClass: "Variable" as const,
                  referenceTypeId: "i=47",
                  isForward: true,
                },
              ],
        };
      },
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const items = Array.isArray(request) ? request : [request];
        if (mode === "read-error" && items.some((item) => item.nodeId === "labels")) throw new Error("unavailable");
        const results = items.map((item) => {
          reads.push(item.nodeId);
          const value =
            item.nodeId === "labels"
              ? propertyName === "EnumStrings"
                ? {
                    dataType: "LocalizedText" as const,
                    arrayType: "Array" as const,
                    value: [{ text: "Zero" }, { text: "Declared" }],
                  }
                : {
                    dataType: "ExtensionObject" as const,
                    arrayType: "Array" as const,
                    value: [{ value: "1", displayName: { text: "Declared" } }],
                  }
              : item.attributeId === 14
                ? {
                    dataType: "NodeId" as const,
                    arrayType: "Scalar" as const,
                    value:
                      mode === "invalid-type"
                        ? "not-a-node-id"
                        : mode === "invalid-guid"
                          ? "g=--"
                          : mode === "invalid-namespace"
                            ? "ns=999999;i=1"
                            : "ns=2;i=1001",
                  }
                : { dataType: "Int32" as const, arrayType: "Scalar" as const, value: item.attributeId === 2 ? 2 : 1 };
          return {
            ...item,
            attributeId: item.attributeId ?? 13,
            dataValue: {
              status: { name: "Good", value: mode === "bad-type-status" && item.attributeId === 14 ? 0x80000000 : 0 },
              value,
            },
          };
        });
        return Array.isArray(request) ? results : results[0]!;
      }) as OpcUaSession["read"],
      subscribe: async (_request, next) => {
        handler = next;
        return { unsubscribe: async () => {} };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => {} },
      timers: {
        setTimeout: (callback, delay) => {
          now += delay;
          callback();
          return 0;
        },
        clearTimeout: () => {},
      },
      ...(mode === "budget" ? { config: { shallowBrowseRequestBudget: 1 } } : {}),
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const inspection = await application.inspectVariable("node");
    await application.subscribe("node");
    handler({ status: { name: "Good", value: 0 }, value: { dataType: "Int32", arrayType: "Scalar", value: 1 } });
    expect(inspection.enumLabels?.["1"]).toBe(expected);
    expect(application.getTrend("node")[0]).toMatchObject({
      value: 1,
      chartEligible: false,
      ...(expected ? { enumLabel: expected } : {}),
    });
    expect(reads).not.toContain("rogue");
    expect(reads).not.toContain("inverse");
    expect(reads).not.toContain("instance-rogue");
    expect(application.snapshot().browsed).toBeUndefined();
    if (mode === "budget" || mode === "bad-type-status" || mode.startsWith("invalid-"))
      expect(requests).toHaveLength(1);
    else {
      expect(requests[1]).toMatchObject({
        nodeId: "ns=2;i=1001",
        referenceTypeId: "i=46",
        direction: "forward",
        includeSubtypes: false,
        maxRequests: 1,
      });
      expect(browseTimes[1]! - browseTimes[0]!).toBeGreaterThanOrEqual(1_000);
    }
    expect(application.snapshot().search.requests).toBe(requests.length);
  });

  it("rejects a DataType lookup completed after connection loss", async () => {
    let now = Date.parse("2026-01-01T00:00:00Z");
    let lost!: () => void;
    let started!: () => void;
    let release!: () => void;
    const browseStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pendingBrowse = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lost = () => listener({ code: "connection_lost", message: "lost" });
      return () => {};
    };
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      browse: async ({ nodeId }) => {
        if (nodeId === "ns=2;i=1001") {
          started();
          await pendingBrowse;
        }
        return { nodeId, status: { name: "Good", value: 0 }, requests: 1, truncated: false, references: [] };
      },
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const read = (item: OpcUaReadRequest) => ({
          ...item,
          attributeId: item.attributeId ?? 13,
          dataValue: {
            status: { name: "Good", value: 0 },
            value:
              item.attributeId === 14
                ? { dataType: "NodeId" as const, arrayType: "Scalar" as const, value: "ns=2;i=1001" }
                : { dataType: "Int32" as const, arrayType: "Scalar" as const, value: 2 },
          },
        });
        return Array.isArray(request) ? request.map(read) : read(request);
      }) as OpcUaSession["read"],
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date(now) },
      events: { publish: () => {} },
      timers: {
        setTimeout: (callback, delay) => {
          now += delay;
          callback();
          return 0;
        },
        clearTimeout: () => {},
      },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const inspection = application.inspectVariable("node");
    const rejected = expect(inspection).rejects.toMatchObject({ code: "connection_required" });
    await browseStarted;
    lost();
    release();
    await rejected;
    expect(application.snapshot().inspections).toEqual({});
  });

  it.each([
    ["budget", "Int32", false],
    ["truncated", "Int32", false],
    ["bad", "Int32", false],
    ["uncertain", "Int32", false],
    ["complete", "Int32", true],
    ["truncated", "Float", true],
    ["truncated", "Double", true],
    ["cached-enum", "Int32", false],
  ] as const)("keeps %s instance enum metadata conservative for %s values", async (mode, dataType, eligible) => {
    let handler!: (value: OpcUaDataValue) => void;
    const browsedNodes: string[] = [];
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      browse: async ({ nodeId }) => {
        browsedNodes.push(nodeId);
        return {
          nodeId,
          status: {
            name: mode === "bad" ? "Bad" : mode === "uncertain" ? "Uncertain" : "Good",
            value: mode === "bad" ? 0x80000000 : mode === "uncertain" ? 0x40000000 : 0,
          },
          requests: 1,
          truncated: mode === "truncated",
          references:
            (mode === "budget" || mode === "cached-enum") && nodeId === "node"
              ? [
                  {
                    nodeId: "labels",
                    browseName: { namespaceIndex: 0, name: "EnumStrings" },
                    displayName: { text: "EnumStrings" },
                    nodeClass: "Variable" as const,
                    referenceTypeId: "i=46",
                    isForward: true,
                  },
                ]
              : [],
        };
      },
      read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) => {
        const read = (item: OpcUaReadRequest) => ({
          ...item,
          attributeId: item.attributeId ?? 13,
          dataValue: {
            status: { name: "Good", value: 0 },
            value:
              item.nodeId === "labels"
                ? {
                    dataType: "LocalizedText" as const,
                    arrayType: "Array" as const,
                    value: [{ text: "Zero" }, { text: "One" }],
                  }
                : item.attributeId === 14
                  ? {
                      dataType: "NodeId" as const,
                      arrayType: "Scalar" as const,
                      value: dataType === "Int32" ? "i=6" : dataType === "Float" ? "i=10" : "i=11",
                    }
                  : { dataType, arrayType: "Scalar" as const, value: item.attributeId === 2 ? 2 : 1 },
          },
        });
        return Array.isArray(request) ? request.map(read) : read(request);
      }) as OpcUaSession["read"],
      subscribe: async (_request, next) => {
        handler = next;
        return { unsubscribe: async () => {} };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01") },
      events: { publish: () => {} },
      ...(["budget", "cached-enum"].includes(mode) ? { config: { shallowBrowseRequestBudget: 1 } } : {}),
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    if (mode === "budget") await application.browse({ nodeId: "other" });
    if (mode === "cached-enum") await application.browse({ nodeId: "node" });
    const inspection = await application.inspectVariable("node");
    await application.addToWatchlist("node");
    await application.subscribe("node");
    handler({ status: { name: "Good", value: 0 }, value: { dataType, arrayType: "Scalar", value: 1 } });
    expect(inspection.value?.value?.value).toBe(1);
    expect(application.getTrend("node")[0]).toMatchObject({ value: 1, chartEligible: eligible });
    expect(application.getTrend("node")[0]?.chartValue).toBe(eligible ? 1 : undefined);
    if (mode === "cached-enum") {
      expect(inspection.enumLabels).toEqual({ "0": "Zero", "1": "One" });
      expect(application.getTrend("node")[0]?.enumLabel).toBe("One");
      expect(inspection.enumMetadataIncomplete).toBeUndefined();
    } else {
      expect(inspection.enumMetadataIncomplete).toBe(mode === "complete" ? undefined : true);
    }
    if (mode === "budget") expect(browsedNodes).toEqual(["other"]);
    if (mode === "cached-enum") expect(browsedNodes).toEqual(["node"]);
  });

  it("bounds Session Trend nodes and retains current Watchlist trends", async () => {
    const handlers = new Map<string, (value: OpcUaDataValue) => void>();
    const opcua = client();
    const connect = opcua.connect;
    opcua.connect = async (request) => ({
      ...(await connect(request)),
      subscribe: async ({ nodeId }, handler) => {
        handlers.set(nodeId, handler);
        return { unsubscribe: async () => undefined };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.addToWatchlist("ns=2;s=watched");
    await application.subscribe("ns=2;s=watched");
    handlers.get("ns=2;s=watched")?.({
      status: { name: "Good", value: 0 },
      value: { dataType: "Double", arrayType: "Scalar", value: 1 },
    });
    for (let index = 0; index < 100; index += 1) {
      const nodeId = `ns=2;s=historical-${index}`;
      await application.subscribe(nodeId);
      handlers.get(nodeId)?.({
        status: { name: "Good", value: 0 },
        value: { dataType: "Double", arrayType: "Scalar", value: index },
      });
    }
    const trends = application.snapshot().trends;
    expect(Object.keys(trends)).toHaveLength(100);
    expect(trends).toHaveProperty("ns=2;s=watched");
    expect(trends).toHaveProperty("ns=2;s=historical-99");
    expect(trends).not.toHaveProperty("ns=2;s=historical-0");
  });

  it("keeps only 500 Session Trend points and tears down Watchlist subscriptions", async () => {
    let handler: ((value: OpcUaDataValue) => void) | undefined;
    let unsubscribeCalls = 0;
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      subscribe: async (_request, next) => {
        handler = next;
        return {
          unsubscribe: async () => {
            unsubscribeCalls += 1;
          },
        };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.addToWatchlist("ns=2;s=level");
    await application.subscribe("ns=2;s=level");
    for (let index = 0; index < 501; index += 1) {
      handler?.({
        status: { name: "Good", value: 0 },
        value: { dataType: "Double", arrayType: "Scalar", value: index },
        sourceTimestamp: new Date(index * 1_000).toISOString(),
      });
    }
    expect(application.snapshot().trends["ns=2;s=level"]).toHaveLength(500);
    expect(application.getTrend("ns=2;s=level")[0]?.value).toBe(1);
    expect(application.getTrend("ns=2;s=level").at(-1)?.value).toBe(500);
    await application.unsubscribe("ns=2;s=level");
    handler?.({
      status: { name: "Good", value: 0 },
      value: { dataType: "Double", arrayType: "Scalar", value: 501 },
    });
    await application.removeFromWatchlist("ns=2;s=level");
    expect(unsubscribeCalls).toBe(1);
    expect(application.snapshot().watchlist).toEqual([]);
    expect(application.getTrend("ns=2;s=level")).toHaveLength(500);
  });

  it("rejects a connection lost before the session handoff completes", async () => {
    let lost = (): void => undefined;
    let disconnects = 0;
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lost = () => listener({ code: "connection_lost", message: "lost" });
      return () => undefined;
    };
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const result = await connect(request);
      lost();
      return result;
    };
    opcua.disconnect = async () => {
      disconnects += 1;
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date() },
      events: { publish: () => undefined },
    });
    await expect(application.connect({ endpointUrl: "opc.tcp://plc:4840" })).rejects.toMatchObject({
      code: "connection_required",
    });
    expect(application.snapshot()).toMatchObject({ connection: { state: "disconnected" }, safety: { readOnly: true } });
    expect(disconnects).toBe(1);
  });

  it("marks an inspected value stale after loss and reports range violations", async () => {
    let lost = (): void => undefined;
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lost = () => listener({ code: "connection_lost", message: "lost" });
      return () => undefined;
    };
    const connect = opcua.connect;
    opcua.connect = async (request) => {
      const session = await connect(request);
      const value: OpcUaDataValue = {
        status: { name: "Good", value: 0 },
        value: { dataType: "Double", arrayType: "Scalar", value: 12 },
      };
      return {
        ...session,
        read: (async (request: OpcUaReadRequest | OpcUaReadRequest[]) =>
          Array.isArray(request)
            ? request.map((item) => ({ ...item, attributeId: item.attributeId ?? 13, dataValue: value }))
            : { ...request, attributeId: request.attributeId ?? 13, dataValue: value }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    const inspection = await application.inspectVariable("ns=2;s=level", {
      nodeId: "ns=2;s=level",
      range: { high: 10 },
    });
    expect(inspection.outOfRange).toBe(true);
    lost();
    for (let attempt = 0; attempt < 5; attempt += 1) await Promise.resolve();
    expect(application.snapshot().inspections["ns=2;s=level"]?.stale).toBe(true);
  });

  it("invalidates immediately when connection loss interrupts a hanging browse", async () => {
    let lost = (): void => undefined;
    let releaseBrowse!: () => void;
    let browseStarted!: () => void;
    const browseEntered = new Promise<void>((resolve) => {
      browseStarted = resolve;
    });
    const hangingBrowse = new Promise<void>((resolve) => {
      releaseBrowse = resolve;
    });
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lost = () => listener({ code: "connection_lost", message: "lost" });
      return () => undefined;
    };
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      browse: async (request) => {
        browseStarted();
        await hangingBrowse;
        return {
          nodeId: request.nodeId,
          references: [],
          status: { name: "Good", value: 0 },
          requests: 1,
          truncated: false,
        };
      },
    });
    const events: ApplicationEvent[] = [];
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: (event) => events.push(event) },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.setReadOnly(false, true);
    await application.inspectVariable("ns=2;s=level", { nodeId: "ns=2;s=level" });
    const pendingBrowse = application.browse({ nodeId: "i=85" });
    await browseEntered;

    const lossEventStart = events.length;
    lost();

    const lossEvents = events.slice(lossEventStart);
    expect(lossEvents[0]).toMatchObject({
      type: "connection-changed",
      snapshot: {
        connection: { state: "connection-lost" },
        safety: { readOnly: true, safetyGeneration: 4 },
        inspections: { "ns=2;s=level": { stale: true } },
      },
    });
    expect(lossEvents.map((event) => event.type)).toEqual([
      "connection-changed",
      "safety-changed",
      "diagnostic-changed",
    ]);
    expect(application.snapshot()).toMatchObject({
      connection: { state: "connection-lost" },
      safety: { readOnly: true },
    });
    releaseBrowse();
    await expect(pendingBrowse).rejects.toMatchObject({ code: "connection_required" });
  });

  it("restores Read-Only Mode before connection-loss cleanup finishes", async () => {
    let lost = (): void => undefined;
    let releaseCleanup!: () => void;
    let cleanupStarted = false;
    const cleanup = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const opcua = client();
    opcua.onConnectionLost = (listener) => {
      lost = () => listener({ code: "connection_lost", message: "lost" });
      return () => undefined;
    };
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      subscribe: async () => ({
        unsubscribe: async () => {
          cleanupStarted = true;
          await cleanup;
        },
      }),
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.subscribe("ns=2;s=level");
    await application.setReadOnly(false, true);
    lost();
    for (let attempt = 0; attempt < 10 && !cleanupStarted; attempt += 1) await Promise.resolve();
    expect(cleanupStarted).toBe(true);
    expect(application.snapshot()).toMatchObject({
      connection: { state: "connection-lost" },
      safety: { readOnly: true },
    });
    await expect(application.read({ nodeId: "ns=2;s=level" })).rejects.toMatchObject({ code: "connection_required" });
    releaseCleanup();
  });

  it("restores Read-Only Mode when disconnect cleanup rejects", async () => {
    const opcua = client();
    opcua.disconnect = async () => {
      throw new Error("disconnect failed");
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.setReadOnly(false, true);

    await expect(application.disconnect()).rejects.toThrow("disconnect failed");
    expect(application.snapshot()).toMatchObject({
      connection: { state: "disconnected" },
      safety: { readOnly: true },
    });
  });

  it("restores Read-Only Mode when close cleanup rejects", async () => {
    const opcua = client();
    opcua.disconnect = async () => {
      throw new Error("close failed");
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://plc:4840" });
    await application.setReadOnly(false, true);

    await expect(application.close()).rejects.toThrow("close failed");
    expect(application.snapshot()).toMatchObject({
      connection: { state: "disconnected" },
      safety: { readOnly: true },
    });
  });

  it("does not run a queued Safe Read against a reconnected session", async () => {
    let releaseOldRead!: () => void;
    const oldRead = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    let connections = 0;
    let newReadCalls = 0;
    const opcua = client();
    opcua.connect = async (request) => {
      const session = await client().connect(request);
      connections += 1;
      if (connections === 1) {
        return {
          ...session,
          read: (async (readRequest: OpcUaReadRequest | OpcUaReadRequest[]) => {
            await oldRead;
            const result = { status: { name: "Good", value: 0 } };
            return Array.isArray(readRequest)
              ? readRequest.map((item) => ({ ...item, attributeId: item.attributeId ?? 13, dataValue: result }))
              : { ...readRequest, attributeId: readRequest.attributeId ?? 13, dataValue: result };
          }) as OpcUaSession["read"],
        };
      }
      return {
        ...session,
        read: (async (readRequest: OpcUaReadRequest | OpcUaReadRequest[]) => {
          newReadCalls += 1;
          const result = { status: { name: "Good", value: 0 } };
          return Array.isArray(readRequest)
            ? readRequest.map((item) => ({ ...item, attributeId: item.attributeId ?? 13, dataValue: result }))
            : { ...readRequest, attributeId: readRequest.attributeId ?? 13, dataValue: result };
        }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      config: { maxSafeReadConcurrency: 1 },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    const pendingInspection = application.inspectVariable("ns=2;s=old", { nodeId: "ns=2;s=old" });
    await Promise.resolve();
    const pendingRead = application.read({ nodeId: "ns=2;s=queued" });
    const pendingReadAfterReconnect = application.read({ nodeId: "ns=2;s=queued-again" });
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    releaseOldRead();
    await pendingInspection;
    await expect(pendingRead).rejects.toMatchObject({ code: "connection_required" });
    let bothSettled = false;
    void Promise.allSettled([pendingReadAfterReconnect]).then(() => {
      bothSettled = true;
    });
    for (let attempt = 0; attempt < 10; attempt += 1) await Promise.resolve();
    expect(bothSettled).toBe(true);
    expect(newReadCalls).toBe(0);
  });

  it("discards a Variable Node Inspection that completes after reconnect", async () => {
    let releaseOldRead!: () => void;
    const oldRead = new Promise<void>((resolve) => {
      releaseOldRead = resolve;
    });
    let connections = 0;
    const opcua = client();
    opcua.connect = async (request) => {
      const session = await client().connect(request);
      connections += 1;
      if (connections !== 1) return session;
      return {
        ...session,
        read: (async (readRequest: OpcUaReadRequest | OpcUaReadRequest[]) => {
          await oldRead;
          const value = {
            status: { name: "Good", value: 0 },
            value: { dataType: "Double" as const, arrayType: "Scalar" as const, value: 12 },
          };
          return Array.isArray(readRequest)
            ? readRequest.map((item) => ({ ...item, attributeId: item.attributeId ?? 13, dataValue: value }))
            : { ...readRequest, attributeId: readRequest.attributeId ?? 13, dataValue: value };
        }) as OpcUaSession["read"],
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    const pendingInspection = application.inspectVariable("ns=2;s=old", { nodeId: "ns=2;s=old" });
    await Promise.resolve();
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    releaseOldRead();
    await pendingInspection;
    expect(application.snapshot().inspections).toEqual({});
  });

  it("tears down a subscription that finishes establishing after reconnect", async () => {
    let releaseSubscribe!: () => void;
    const pendingSubscribe = new Promise<void>((resolve) => {
      releaseSubscribe = resolve;
    });
    let oldHandler: ((value: OpcUaDataValue) => void) | undefined;
    let subscriptionStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      subscriptionStarted = resolve;
    });
    let unsubscribeCalls = 0;
    let connections = 0;
    const opcua = client();
    opcua.connect = async (request) => {
      const session = await client().connect(request);
      connections += 1;
      if (connections !== 1) return session;
      return {
        ...session,
        subscribe: async (_request, handler) => {
          oldHandler = handler;
          subscriptionStarted();
          await pendingSubscribe;
          return {
            unsubscribe: async () => {
              unsubscribeCalls += 1;
            },
          };
        },
      };
    };
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://old:4840" });
    const pending = application.subscribe("ns=2;s=old");
    await started;
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://new:4840" });
    releaseSubscribe();
    await pending;
    oldHandler?.({ status: { name: "Good", value: 0 }, value: { dataType: "Double", arrayType: "Scalar", value: 10 } });
    expect(unsubscribeCalls).toBe(1);
    expect(application.getTrend("ns=2;s=old")).toEqual([]);
  });

  it("recomputes range state from subscription updates and clears session state on reconnect", async () => {
    let handler: ((value: OpcUaDataValue) => void) | undefined;
    const opcua = client();
    opcua.connect = async () => ({
      ...(await client().connect({ endpointUrl: "opc.tcp://plc:4840" })),
      subscribe: async (_request, next) => {
        handler = next;
        return { unsubscribe: async () => undefined };
      },
    });
    const application = createApplication({
      clientFactory: () => opcua,
      savedConnections: store,
      clock: { now: () => new Date("2026-01-01T00:00:00.000Z") },
      events: { publish: () => undefined },
    });
    await application.connect({ endpointUrl: "opc.tcp://first:4840" });
    await application.addToWatchlist("ns=2;s=old");
    const inspection = await application.inspectVariable("ns=2;s=level", {
      nodeId: "ns=2;s=level",
      range: { high: 10 },
    });
    expect(inspection.outOfRange).toBe(false);
    await application.subscribe("ns=2;s=level");
    handler?.({
      status: { name: "Good", value: 0 },
      value: { dataType: "Double", arrayType: "Scalar", value: 20 },
      sourceTimestamp: "2026-01-01T00:00:01.000Z",
    });
    expect(application.snapshot().inspections["ns=2;s=level"]?.outOfRange).toBe(true);
    await application.disconnect();
    await application.connect({ endpointUrl: "opc.tcp://second:4840" });
    expect(application.snapshot().watchlist).toEqual([]);
    expect(application.snapshot().inspections).toEqual({});
    expect(application.snapshot().search.requests).toBe(0);
    expect(application.snapshot().connection.connectionGeneration).toBe(2);
  });
});
