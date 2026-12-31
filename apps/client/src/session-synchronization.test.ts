import { describe, expect, it } from "vitest";
import {
  ApiClientError,
  type ControllerState,
  type DiagnosticReport,
  type MountedCredentialInventory,
  type SavedConnectionList,
  type Snapshot,
} from "@ostudio/contracts";
import {
  createSessionSynchronization,
  type EventStreamConnection,
  type EventStreamHandlers,
  type SessionSynchronizationApi,
  type SessionSynchronizationCallbacks,
  type SessionSynchronizationEnvironment,
} from "./session-synchronization.js";

const AUTHENTICATION_ENDED = "Your session has ended. Sign in again.";

interface FakeTimer {
  callback: () => void;
  cleared: boolean;
  milliseconds: number;
}

class FakeEventStream implements EventStreamConnection {
  handlers: EventStreamHandlers | undefined;
  closed = false;
  constructor(readonly afterSequence: number) {}
  setHandlers(handlers: EventStreamHandlers): void {
    this.handlers = handlers;
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.handlers?.onOpen();
  }
  message(data: string): void {
    this.handlers?.onMessage(data);
  }
  error(): void {
    this.handlers?.onError();
  }
}

function testSnapshot(sequence: number, role: "controller" | "observer" = "controller"): Snapshot {
  return {
    sequence,
    buildVersion: "test",
    generatedAt: "2026-01-01T00:00:00.000Z",
    controller: { role, controllerGeneration: 2 },
    safety: { readOnly: true, safetyGeneration: 1 },
    connection: { state: "disconnected", connectionGeneration: 1 },
    nodes: [],
    watchlist: [],
    inspections: {},
    trends: {},
  };
}

function occursInOrder(log: string[], entries: string[]): boolean {
  let matched = 0;
  for (const entry of log) {
    if (entry === entries[matched]) matched += 1;
  }
  return matched === entries.length;
}

async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness(
  options: {
    attach?: ControllerState;
    attachPending?: boolean;
    snapshots?: Array<Snapshot | ApiClientError>;
    gateSnapshotRefreshes?: boolean;
  } = {},
) {
  const log: string[] = [];
  const intervals: FakeTimer[] = [];
  const timeouts: FakeTimer[] = [];
  const streams: FakeEventStream[] = [];
  const onlineListeners = new Set<() => void>();
  const offlineListeners = new Set<() => void>();
  const savedList: SavedConnectionList = { mode: "durable", savedConnections: [] };
  let online = true;
  let renewError: Error | undefined;
  let snapshotIndex = 0;
  const snapshots = options.snapshots ?? [testSnapshot(7)];
  let snapshotGate: Promise<void> | undefined;
  let releaseGate: (() => void) | undefined;
  if (options.gateSnapshotRefreshes) {
    let resolveGate!: () => void;
    snapshotGate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });
    releaseGate = resolveGate;
  }

  const api: SessionSynchronizationApi = {
    getSnapshot: async () => {
      log.push("getSnapshot");
      await snapshotGate;
      const result = snapshots[snapshotIndex < snapshots.length ? snapshotIndex : snapshots.length - 1]!;
      snapshotIndex += 1;
      if (result instanceof ApiClientError) throw result;
      return result;
    },
    getDiagnosticReport: () => Promise.resolve([] as DiagnosticReport),
    listSavedConnections: () => Promise.resolve(savedList),
    listMountedCredentials: () => Promise.resolve({ certificates: [], keys: [] } satisfies MountedCredentialInventory),
    attachController: () => {
      log.push("attachController");
      return options.attachPending
        ? new Promise<ControllerState>(() => undefined)
        : Promise.resolve(options.attach ?? { role: "observer", controllerGeneration: 2 });
    },
    renewControllerLease: () => {
      log.push("renew");
      return renewError ? Promise.reject(renewError) : Promise.resolve();
    },
  };

  const environment: SessionSynchronizationEnvironment = {
    openEventStream: (afterSequence) => {
      const stream = new FakeEventStream(afterSequence);
      streams.push(stream);
      log.push(`openEventStream:${afterSequence}`);
      return stream;
    },
    setInterval: (callback, milliseconds) => {
      log.push(`setInterval:${milliseconds}`);
      const timer = { callback, cleared: false, milliseconds };
      intervals.push(timer);
      return timer;
    },
    clearInterval: (handle) => {
      (handle as FakeTimer).cleared = true;
    },
    setTimeout: (callback, milliseconds) => {
      log.push(`setTimeout:${milliseconds}`);
      const timer = { callback, cleared: false, milliseconds };
      timeouts.push(timer);
      return timer;
    },
    clearTimeout: (handle) => {
      (handle as FakeTimer).cleared = true;
    },
    isOnline: () => online,
    onOnline: (listener) => {
      onlineListeners.add(listener);
      return () => onlineListeners.delete(listener);
    },
    onOffline: (listener) => {
      offlineListeners.add(listener);
      return () => offlineListeners.delete(listener);
    },
  };

  // Mirrors App.tsx: the caller stops the session when authentication ends.
  let stopSession: () => void = () => undefined;
  const callbacks: SessionSynchronizationCallbacks = {
    onSnapshot: (next) => log.push(`onSnapshot:${next.sequence}`),
    onControllerAdopted: (controller) => log.push(`adopted:${controller.controllerGeneration}`),
    onResynchronizingChanged: (value) => log.push(`resynchronizing:${value}`),
    onAuthenticationEnded: (reason) => {
      log.push(`authenticationEnded:${reason}`);
      stopSession();
    },
    onResynchronized: (data) => log.push(`resynchronized:${data.saved ? data.saved.mode : "skipped"}`),
  };
  const session = createSessionSynchronization({ api, environment, callbacks });
  stopSession = () => session.stop();

  return {
    log,
    session,
    streams,
    intervals,
    timeouts,
    goOffline: () => {
      online = false;
      for (const listener of offlineListeners) listener();
    },
    goOnline: () => {
      online = true;
      for (const listener of onlineListeners) listener();
    },
    onlineListenerCount: () => onlineListeners.size,
    offlineListenerCount: () => offlineListeners.size,
    releaseSnapshotGate: () => releaseGate?.(),
    failRenewal: (error: Error) => {
      renewError = error;
    },
    fireInterval: (index: number) => {
      const timer = intervals[index];
      if (timer && !timer.cleared) timer.callback();
    },
    fireTimeout: (index: number) => {
      const timer = timeouts[index];
      if (timer && !timer.cleared) timer.callback();
    },
    count: (entry: string) => log.filter((item) => item === entry).length,
    resynchronizingEntries: () => log.filter((item) => item.startsWith("resynchronizing:")),
  };
}

describe("session synchronization", () => {
  it("refreshes authoritatively and opens the event stream at the snapshot sequence for an observer", async () => {
    const harness = createHarness({
      attach: { role: "observer", controllerGeneration: 2 },
      snapshots: [testSnapshot(7, "observer")],
    });
    await settle();

    expect(
      occursInOrder(harness.log, [
        "attachController",
        "getSnapshot",
        "resynchronized:durable",
        "onSnapshot:7",
        "openEventStream:7",
      ]),
    ).toBe(true);
    expect(harness.intervals).toHaveLength(0);
    expect(harness.resynchronizingEntries()).toEqual([]);
  });

  it("starts controller lease renewal when attached as controller", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();

    expect(harness.intervals.some((timer) => timer.milliseconds === 5_000)).toBe(true);
    harness.fireInterval(0);
    await settle();
    expect(harness.count("renew")).toBe(1);
  });

  it("marks Live Values stale for a gap event and resynchronizes after the refresh", async () => {
    const harness = createHarness({
      attach: { role: "controller", controllerGeneration: 2 },
      snapshots: [testSnapshot(7), testSnapshot(7), testSnapshot(8)],
    });
    await settle();
    harness.streams[0]!.open();
    await settle();
    harness.streams[0]!.message(JSON.stringify({ type: "snapshot-required", payload: { reason: "gap" } }));
    await settle();

    expect(occursInOrder(harness.log, ["resynchronizing:true", "onSnapshot:8", "resynchronizing:false"])).toBe(true);
    expect(harness.log.at(-1)).toBe("resynchronizing:false");
  });

  it("refreshes on live value events without marking values stale", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();
    harness.streams[0]!.message(JSON.stringify({ type: "live-value-changed", payload: {} }));
    await settle();

    expect(harness.resynchronizingEntries()).toEqual([]);
    expect(harness.count("getSnapshot")).toBe(2);
  });

  it("closes a failed stream and reconnects after the retry delay", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();
    harness.streams[0]!.error();
    await settle();

    expect(harness.streams[0]!.closed).toBe(true);
    expect(harness.resynchronizingEntries()).toContain("resynchronizing:true");
    expect(harness.timeouts.some((timer) => timer.milliseconds === 1_000 && !timer.cleared)).toBe(true);

    harness.fireTimeout(0);
    await settle();
    expect(harness.streams).toHaveLength(2);
    expect(harness.streams[1]!.closed).toBe(false);
  });

  it("ends authentication without reconnecting when a refresh is rejected as unauthenticated", async () => {
    const harness = createHarness({ snapshots: [new ApiClientError(401)] });
    await settle();

    expect(harness.log).toContain(`authenticationEnded:${AUTHENTICATION_ENDED}`);
    expect(harness.timeouts).toHaveLength(0);
    expect(harness.streams).toHaveLength(0);
  });

  it("stops cleanly and ignores further work", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();
    harness.session.stop();

    expect(harness.streams[0]!.closed).toBe(true);
    expect(harness.intervals[0]!.cleared).toBe(true);
    expect(harness.onlineListenerCount()).toBe(0);
    expect(harness.offlineListenerCount()).toBe(0);

    const fetches = harness.count("getSnapshot");
    await expect(harness.session.refreshSnapshot()).resolves.toBeUndefined();
    expect(harness.count("getSnapshot")).toBe(fetches);
  });

  it("skips applying the Saved Connection list when it changed during an in-flight refresh", async () => {
    const harness = createHarness({ gateSnapshotRefreshes: true });
    await settle(3);
    harness.session.markSavedConnectionsChanged();
    harness.releaseSnapshotGate();
    await settle();

    expect(harness.log).toContain("resynchronized:skipped");
    expect(harness.log).not.toContain("resynchronized:durable");
    expect(harness.log).toContain("onSnapshot:7");
  });

  it("refetches before applying when the stream is interrupted during an in-flight refresh", async () => {
    const harness = createHarness({ gateSnapshotRefreshes: true });
    await settle(3);
    harness.goOffline();
    harness.releaseSnapshotGate();
    await settle();

    expect(harness.count("getSnapshot")).toBe(2);
    expect(harness.count("onSnapshot:7")).toBe(1);
    expect(harness.count("resynchronized:skipped") + harness.count("resynchronized:durable")).toBe(1);
  });

  it("marks values stale and refreshes when the controller lease renewal fails", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();
    harness.failRenewal(new Error("lease expired"));
    harness.fireInterval(0);
    await settle();

    expect(occursInOrder(harness.log, ["renew", "resynchronizing:true", "getSnapshot"])).toBe(true);
    expect(harness.intervals[0]!.cleared).toBe(true);
  });

  it("adopts a recovered controller and renews its lease", async () => {
    const harness = createHarness({
      attach: { role: "observer", controllerGeneration: 2 },
      snapshots: [testSnapshot(7, "observer")],
    });
    await settle();
    expect(harness.intervals).toHaveLength(0);

    harness.session.adoptController({ role: "controller", controllerGeneration: 9 });
    expect(harness.log).toContain("adopted:9");
    expect(harness.intervals).toHaveLength(1);

    harness.fireInterval(0);
    await settle();
    expect(harness.count("renew")).toBe(1);
  });

  it("clears the resynchronizing state only while the event stream is healthy and online", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();

    harness.session.clearResynchronizing();
    expect(harness.resynchronizingEntries()).toEqual([]);

    harness.streams[0]!.open();
    await settle();
    const entries = harness.resynchronizingEntries().length;
    harness.session.clearResynchronizing();
    expect(harness.resynchronizingEntries()).toHaveLength(entries + 1);
    expect(harness.resynchronizingEntries().at(-1)).toBe("resynchronizing:false");

    harness.goOffline();
    await settle();
    const offlineEntries = harness.resynchronizingEntries().length;
    harness.session.clearResynchronizing();
    expect(harness.resynchronizingEntries()).toHaveLength(offlineEntries);
  });

  it("reconnects immediately when the browser goes back online", async () => {
    const harness = createHarness({ attach: { role: "controller", controllerGeneration: 2 } });
    await settle();
    harness.goOffline();
    await settle();
    harness.goOnline();
    await settle();

    expect(harness.streams[0]!.closed).toBe(true);
    expect(harness.timeouts[0]!.cleared).toBe(true);
    expect(harness.count("openEventStream:7")).toBe(2);
    expect(harness.streams[1]!.closed).toBe(false);
  });
});
