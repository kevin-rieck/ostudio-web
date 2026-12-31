import {
  ApiClientError,
  type ApiClient,
  type ControllerState,
  type DiagnosticReport,
  type MountedCredentialInventory,
  type SavedConnectionList,
  type Snapshot,
} from "@ostudio/contracts";

const CONTROLLER_LEASE_RENEWAL_MS = 5_000;
const EVENT_STREAM_RETRY_MS = 1_000;
const AUTHENTICATION_ENDED_MESSAGE = "Your session has ended. Sign in again.";

export interface EventStreamHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onError(): void;
}

export interface EventStreamConnection {
  setHandlers(handlers: EventStreamHandlers): void;
  close(): void;
}

export interface SessionSynchronizationEnvironment {
  openEventStream(afterSequence: number): EventStreamConnection;
  setInterval(callback: () => void, milliseconds: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  isOnline(): boolean;
  onOnline(listener: () => void): () => void;
  onOffline(listener: () => void): () => void;
}

export const browserSynchronizationEnvironment: SessionSynchronizationEnvironment = {
  openEventStream(afterSequence) {
    const source = new EventSource(`/api/v1/events?afterSequence=${afterSequence}`);
    return {
      setHandlers: (handlers) => {
        source.onopen = () => handlers.onOpen();
        source.onmessage = (event) => handlers.onMessage(event.data);
        source.onerror = () => handlers.onError();
      },
      close: () => source.close(),
    };
  },
  setInterval: (callback, milliseconds) => window.setInterval(callback, milliseconds),
  clearInterval: (handle) => window.clearInterval(handle as number),
  setTimeout: (callback, milliseconds) => window.setTimeout(callback, milliseconds),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  isOnline: () => navigator.onLine,
  onOnline(listener) {
    window.addEventListener("online", listener);
    return () => window.removeEventListener("online", listener);
  },
  onOffline(listener) {
    window.addEventListener("offline", listener);
    return () => window.removeEventListener("offline", listener);
  },
};

export interface SessionResynchronization {
  diagnostics: DiagnosticReport;
  mounted: MountedCredentialInventory;
  saved: SavedConnectionList | undefined;
}

export interface SessionSynchronizationCallbacks {
  onSnapshot(next: Snapshot): void;
  onControllerAdopted(controller: ControllerState): void;
  onResynchronizingChanged(resynchronizing: boolean): void;
  onAuthenticationEnded(reason: string): void;
  onResynchronized(data: SessionResynchronization): void;
}

export type SessionSynchronizationApi = Pick<
  ApiClient,
  | "getSnapshot"
  | "getDiagnosticReport"
  | "listSavedConnections"
  | "listMountedCredentials"
  | "attachController"
  | "renewControllerLease"
>;

export interface SessionSynchronization {
  refreshSnapshot(): Promise<Snapshot | undefined>;
  adoptController(controller: ControllerState): void;
  clearResynchronizing(): void;
  markSavedConnectionsChanged(): void;
  stop(): void;
}

// Owns the Troubleshooting Session recovery lifecycle: Server-Sent Event
// delivery, authoritative snapshot refreshes, controller lease renewal, and
// reconnection. The caller keeps React state and stops the session when
// authentication ends.
export function createSessionSynchronization(options: {
  api: SessionSynchronizationApi;
  environment: SessionSynchronizationEnvironment;
  callbacks: SessionSynchronizationCallbacks;
}): SessionSynchronization {
  const { api, environment, callbacks } = options;
  let stopped = false;
  let connecting = false;
  let reconnectRequested = false;
  let source: EventStreamConnection | undefined;
  let renewTimer: unknown;
  let retryTimer: unknown;
  let controllerGeneration: number | undefined;
  let snapshotRevision = 0;
  let interruptionRevision = 0;
  let savedConnectionsRevision = 0;
  let refreshPromise: Promise<Snapshot | undefined> | undefined;
  let eventStreamHealthy = false;

  const stopRenewal = (): void => {
    if (renewTimer !== undefined) environment.clearInterval(renewTimer);
    renewTimer = undefined;
  };
  const markValuesStale = (): void => {
    interruptionRevision += 1;
    callbacks.onResynchronizingChanged(true);
  };
  const refreshSnapshot = (): Promise<Snapshot | undefined> => {
    snapshotRevision += 1;
    if (refreshPromise) return refreshPromise;
    const protectedRefresh = <T>(request: Promise<T>): Promise<T> =>
      request.catch((error: unknown) => {
        if (!stopped && error instanceof ApiClientError && error.status === 401) {
          callbacks.onAuthenticationEnded(AUTHENTICATION_ENDED_MESSAGE);
        }
        throw error;
      });
    const refresh = async (): Promise<Snapshot | undefined> => {
      while (!stopped) {
        const revision = snapshotRevision;
        const interruption = interruptionRevision;
        const savedRevision = savedConnectionsRevision;
        const [current, diagnostics, saved, mounted] = await Promise.all([
          protectedRefresh(api.getSnapshot()),
          protectedRefresh(api.getDiagnosticReport()),
          protectedRefresh(api.listSavedConnections()),
          protectedRefresh(api.listMountedCredentials()),
        ]);
        if (stopped) return current;
        if (interruption !== interruptionRevision) continue;
        callbacks.onResynchronized({
          diagnostics,
          mounted,
          saved: savedRevision === savedConnectionsRevision ? saved : undefined,
        });
        callbacks.onSnapshot(current);
        if (eventStreamHealthy && environment.isOnline()) callbacks.onResynchronizingChanged(false);
        controllerGeneration = current.controller.controllerGeneration;
        if (current.controller.role === "controller") startRenewal();
        else stopRenewal();
        if (revision === snapshotRevision) return current;
      }
    };
    refreshPromise = refresh().finally(() => {
      refreshPromise = undefined;
    });
    return refreshPromise;
  };
  const startRenewal = (): void => {
    if (controllerGeneration === undefined || renewTimer !== undefined) return;
    renewTimer = environment.setInterval(() => {
      void api.renewControllerLease(controllerGeneration!).catch(() => {
        if (stopped) return;
        stopRenewal();
        markValuesStale();
        void refreshSnapshot().catch(() => undefined);
      });
    }, CONTROLLER_LEASE_RENEWAL_MS);
  };
  const retry = (): void => {
    if (!stopped && retryTimer === undefined)
      retryTimer = environment.setTimeout(() => {
        retryTimer = undefined;
        void connectEvents();
      }, EVENT_STREAM_RETRY_MS);
  };
  const connectEvents = async (): Promise<void> => {
    if (stopped) return;
    if (connecting) {
      reconnectRequested = true;
      return;
    }
    connecting = true;
    interruptionRevision += 1;
    eventStreamHealthy = false;
    source?.close();
    source = undefined;
    try {
      const current = await refreshSnapshot();
      if (stopped || !current) return;
      const connection = environment.openEventStream(current.sequence);
      source = connection;
      connection.setHandlers({
        onOpen: () => {
          if (source !== connection) return;
          eventStreamHealthy = true;
          void refreshSnapshot().catch(retry);
        },
        onMessage: (data) => {
          if (source !== connection) return;
          const envelope = JSON.parse(data) as { type: string; payload: { reason?: string } };
          if (envelope.type === "snapshot-required" && envelope.payload.reason === "gap") markValuesStale();
          void refreshSnapshot().catch(() => {
            if (stopped) return;
            markValuesStale();
            retry();
          });
        },
        onError: () => {
          if (source !== connection) return;
          connection.close();
          source = undefined;
          eventStreamHealthy = false;
          markValuesStale();
          retry();
        },
      });
    } catch {
      retry();
    } finally {
      connecting = false;
      if (reconnectRequested) {
        reconnectRequested = false;
        void connectEvents();
      }
    }
  };
  const onOffline = (): void => {
    eventStreamHealthy = false;
    markValuesStale();
    source?.close();
    source = undefined;
    retry();
  };
  const onOnline = (): void => {
    eventStreamHealthy = false;
    markValuesStale();
    if (retryTimer !== undefined) environment.clearTimeout(retryTimer);
    retryTimer = undefined;
    void connectEvents();
  };
  const unsubscribeOnline = environment.onOnline(onOnline);
  const unsubscribeOffline = environment.onOffline(onOffline);

  void api
    .attachController()
    .then((controller) => {
      if (stopped) return;
      controllerGeneration = controller.controllerGeneration;
      if (controller.role === "controller") startRenewal();
      void connectEvents();
    })
    .catch(() => {
      void connectEvents();
    });

  function stop(): void {
    if (stopped) return;
    stopped = true;
    eventStreamHealthy = false;
    source?.close();
    stopRenewal();
    unsubscribeOnline();
    unsubscribeOffline();
    if (retryTimer !== undefined) environment.clearTimeout(retryTimer);
  }

  return {
    refreshSnapshot,
    adoptController(controller) {
      controllerGeneration = controller.controllerGeneration;
      callbacks.onControllerAdopted(controller);
      startRenewal();
    },
    clearResynchronizing() {
      if (eventStreamHealthy && environment.isOnline()) callbacks.onResynchronizingChanged(false);
    },
    markSavedConnectionsChanged() {
      savedConnectionsRevision += 1;
    },
    stop,
  };
}
