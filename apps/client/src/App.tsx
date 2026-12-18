import { useEffect, useRef, useState, type FormEvent } from "react";
import { ConnectionManager, EndpointDiscovery, ServerExplorer } from "./WorkspaceScreens.js";
import { DiagnosticReportScreen, SessionTrendScreen, WatchlistScreen } from "./SessionScreens.js";
import {
  ApiClientError,
  createApiClient,
  type CertificateReview,
  type DiagnosticReport,
  type DiscoveredEndpoint,
  type EndpointDiscoveryResult,
  type MountedCredentialInventory,
  type MutationChallenge,
  type OperationOutcome,
  type ScalarWriteType,
  type SavedConnection,
  type Snapshot,
} from "@ostudio/contracts";
import {
  ReadOnlyControls,
  VariableWrite,
  writeDataType,
  writeOutcomeMessage,
  writeRequestError,
} from "./VariableWrite.js";
import { savedSecretForTarget, type SavedConnectionSecret } from "./saved-connection-secret.js";

const api = createApiClient();
const writeApi = createApiClient((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }));

function writeConnectionIdentity(snapshot: Snapshot): string {
  const { endpoint, securityMode, securityPolicy } = snapshot.connection;
  return JSON.stringify([endpoint, securityMode, securityPolicy]);
}

function emptySavedConnection(): SavedConnection {
  return {
    id: "",
    name: "",
    endpoint: "",
    securityPolicy: "None",
    securityMode: "None",
  };
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}

function NavIcon({ name }: { name: "connections" | "address" | "search" | "watchlist" | "trend" | "diagnostics" }) {
  const paths = {
    connections: (
      <>
        <path d="M5 3v18M12 3v18M19 3v18" />
        <path d="M3 7h4v4H3zM10 13h4v4h-4zM17 7h4v4h-4z" />
      </>
    ),
    address: (
      <>
        <path d="M4 3h6v6H4zM14 15h6v6h-6zM14 3h6v6h-6zM7 9v9h7M17 9v6" />
      </>
    ),
    search: (
      <>
        <circle cx="10" cy="10" r="6" />
        <path d="m15 15 5 5" />
      </>
    ),
    watchlist: (
      <>
        <path d="M4 3h16v18H4zM8 17v-4M12 17V8M16 17v-7" />
      </>
    ),
    trend: <path d="m3 17 5-5 4 3 8-9" />,
    diagnostics: (
      <>
        <path d="M3 4h18v16H3zM7 9l3 3-3 3M12 16h5" />
      </>
    ),
  };
  return (
    <svg
      className="nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

export function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string>();
  const [writeMessage, setWriteMessage] = useState<string>();
  const [unacknowledgedWrite, setUnacknowledgedWrite] = useState<{ nodeId: string; identity: string }>();
  const [insecureDevelopment, setInsecureDevelopment] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [resynchronizing, setResynchronizing] = useState(false);
  const connectionKey = JSON.stringify([snapshot?.connection.endpoint, snapshot?.connection.connectionGeneration]);
  const [selection, setSelection] = useState<{ nodeId: string; connectionKey: string }>();
  const selectedNodeId = selection?.connectionKey === connectionKey ? selection.nodeId : undefined;
  const controllerRole = snapshot?.controller.role ?? "observer";
  const [discovery, setDiscovery] = useState<{ requestedUrl: string; result: EndpointDiscoveryResult }>();
  const [managerDiscovery, setManagerDiscovery] = useState<{
    id: string;
    endpoint: string;
    result: EndpointDiscoveryResult;
  }>();
  const [endpointUrl, setEndpointUrl] = useState("");
  const [workspaceLocation, setWorkspaceLocation] = useState(window.location.hash || "#connections");
  const [savedConnections, setSavedConnections] = useState<SavedConnection[]>([]);
  const savedConnectionsRevision = useRef(0);
  const [storageMode, setStorageMode] = useState<"durable" | "ephemeral">("durable");
  const [savedDraft, setSavedDraft] = useState<SavedConnection>(emptySavedConnection);
  const [mounted, setMounted] = useState<MountedCredentialInventory>({ certificates: [], keys: [] });
  const [review, setReview] = useState<{ id: string; result: CertificateReview; accepted: boolean }>();
  const [connectionDialogOpen, setConnectionDialogOpen] = useState(false);
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>();
  const connectionDialog = useRef<HTMLDialogElement>(null);
  const controllerGeneration = snapshot?.controller.controllerGeneration;
  const safetyGeneration = snapshot?.safety.safetyGeneration;
  const readOnly = snapshot?.safety.readOnly;
  const writeInspection = snapshot?.safety.writeInspectionRequired;

  useEffect(() => {
    if (
      !unacknowledgedWrite ||
      controllerRole !== "controller" ||
      controllerGeneration === undefined ||
      readOnly !== false ||
      resynchronizing
    )
      return;
    // This non-mutating fail-safe can be attempted again after resynchronization, never the write itself.
    let active = true;
    void writeApi
      .setReadOnly({ readOnly: true }, controllerGeneration)
      .then((next) => {
        if (active) acceptSnapshot(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [unacknowledgedWrite, controllerRole, controllerGeneration, readOnly, safetyGeneration, resynchronizing]);

  useEffect(() => {
    const dialog = connectionDialog.current;
    if (!dialog) return;
    if (connectionDialogOpen && !dialog.open) dialog.showModal();
    if (!connectionDialogOpen && dialog.open) dialog.close();
  }, [connectionDialogOpen]);

  useEffect(() => {
    setReview(undefined);
  }, [snapshot?.controller.controllerGeneration, controllerRole, connectionDialogOpen]);

  const [savedSecret, setSavedSecret] = useState<SavedConnectionSecret>();
  const [diagnostics, setDiagnostics] = useState<DiagnosticReport>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [working, setWorking] = useState(false);
  const [signOutMessage, setSignOutMessage] = useState<string>();
  const authenticationRevision = useRef(0);
  const eventStreamHealthy = useRef(false);
  const sessionControls = useRef<
    | {
        setGeneration(generation: number): void;
        startRenewal(): void;
        refreshSnapshot(): Promise<Snapshot | undefined>;
        stop(): void;
      }
    | undefined
  >(undefined);

  useEffect(() => {
    const updateLocation = (): void => setWorkspaceLocation(window.location.hash || "#connections");
    window.addEventListener("hashchange", updateLocation);
    return () => window.removeEventListener("hashchange", updateLocation);
  }, []);

  useEffect(() => {
    void api
      .getAuthenticationSession()
      .then((session) => {
        setAuthenticated(session.authenticated);
        setInsecureDevelopment(session.insecureDevelopment);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    eventStreamHealthy.current = false;
    if (!authenticated) return;
    let stopped = false;
    let connecting = false;
    let reconnectRequested = false;
    let source: EventSource | undefined;
    let renewTimer: number | undefined;
    let retryTimer: number | undefined;
    let controllerGeneration: number | undefined;
    let snapshotRevision = 0;
    let interruptionRevision = 0;
    let refreshPromise: Promise<Snapshot | undefined> | undefined;
    const stopRenewal = (): void => {
      if (renewTimer !== undefined) window.clearInterval(renewTimer);
      renewTimer = undefined;
    };
    const markValuesStale = (): void => {
      interruptionRevision += 1;
      setResynchronizing(true);
    };
    const refreshSnapshot = (): Promise<Snapshot | undefined> => {
      snapshotRevision += 1;
      if (refreshPromise) return refreshPromise;
      const protectedRefresh = <T,>(request: Promise<T>): Promise<T> =>
        request.catch((error: unknown) => {
          if (!stopped && error instanceof ApiClientError && error.status === 401) {
            endAuthentication("Your session has ended. Sign in again.");
          }
          throw error;
        });
      const refresh = async (): Promise<Snapshot | undefined> => {
        while (!stopped) {
          const revision = snapshotRevision;
          const interruption = interruptionRevision;
          const savedRevision = savedConnectionsRevision.current;
          const [current, report, saved, inventory] = await Promise.all([
            protectedRefresh(api.getSnapshot()),
            protectedRefresh(api.getDiagnosticReport()),
            protectedRefresh(api.listSavedConnections()),
            protectedRefresh(api.listMountedCredentials()),
          ]);
          if (stopped) return current;
          if (interruption !== interruptionRevision) continue;
          setDiagnostics(report);
          setMounted(inventory);
          if (savedRevision === savedConnectionsRevision.current) {
            setSavedConnections(saved.savedConnections);
            setStorageMode(saved.mode);
          }
          acceptSnapshot(current);
          if (eventStreamHealthy.current && navigator.onLine) setResynchronizing(false);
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
      renewTimer = window.setInterval(() => {
        void api.renewControllerLease(controllerGeneration!).catch(() => {
          if (stopped) return;
          stopRenewal();
          markValuesStale();
          void refreshSnapshot().catch(() => undefined);
        });
      }, 5_000);
    };
    const retry = (): void => {
      if (!stopped && retryTimer === undefined)
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          void connectEvents();
        }, 1_000);
    };
    const connectEvents = async (): Promise<void> => {
      if (stopped) return;
      if (connecting) {
        reconnectRequested = true;
        return;
      }
      connecting = true;
      interruptionRevision += 1;
      eventStreamHealthy.current = false;
      source?.close();
      source = undefined;
      try {
        const current = await refreshSnapshot();
        if (stopped || !current) return;
        const eventSource = new EventSource(`/api/v1/events?afterSequence=${current.sequence}`);
        source = eventSource;
        eventSource.onopen = () => {
          if (source !== eventSource) return;
          eventStreamHealthy.current = true;
          void refreshSnapshot().catch(retry);
        };
        eventSource.onmessage = (event) => {
          if (source !== eventSource) return;
          const envelope = JSON.parse(event.data) as { type: string; payload: { reason?: string } };
          if (envelope.type === "snapshot-required" && envelope.payload.reason === "gap") markValuesStale();
          void refreshSnapshot().catch(() => {
            if (stopped) return;
            markValuesStale();
            retry();
          });
        };
        eventSource.onerror = () => {
          if (source !== eventSource) return;
          eventSource.close();
          source = undefined;
          eventStreamHealthy.current = false;
          markValuesStale();
          retry();
        };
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
      eventStreamHealthy.current = false;
      markValuesStale();
      source?.close();
      source = undefined;
      retry();
    };
    const onOnline = (): void => {
      eventStreamHealthy.current = false;
      markValuesStale();
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      retryTimer = undefined;
      void connectEvents();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    sessionControls.current = {
      setGeneration: (generation) => {
        controllerGeneration = generation;
      },
      startRenewal,
      refreshSnapshot,
      stop,
    };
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
      eventStreamHealthy.current = false;
      source?.close();
      stopRenewal();
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      sessionControls.current = undefined;
    }
    return stop;
  }, [authenticated]);

  function acceptSnapshot(next: Snapshot): void {
    setSnapshot((current) => {
      const previousGeneration = current?.connection.connectionGeneration;
      const nextGeneration = next.connection.connectionGeneration;
      return current &&
        ((previousGeneration !== undefined && nextGeneration !== undefined && nextGeneration < previousGeneration) ||
          next.sequence < current.sequence ||
          next.controller.controllerGeneration < current.controller.controllerGeneration ||
          next.safety.safetyGeneration < current.safety.safetyGeneration)
        ? current
        : next;
    });
  }

  function endAuthentication(reason?: string): void {
    sessionControls.current?.stop();
    authenticationRevision.current += 1;
    setAuthenticated(false);
    setPassword("");
    setSnapshot(undefined);
    setResynchronizing(false);
    setSelection(undefined);
    setDiscovery(undefined);
    setManagerDiscovery(undefined);
    setEndpointUrl("");
    setSavedConnections([]);
    setStorageMode("durable");
    setSavedDraft(emptySavedConnection());
    setMounted({ certificates: [], keys: [] });
    setReview(undefined);
    setSelectedConnectionId(undefined);
    setSavedSecret(undefined);
    setConnectionDialogOpen(false);
    setDiagnostics([]);
    setSearchQuery("");
    setWorking(false);
    setSignOutMessage(undefined);
    setWriteMessage(undefined);
    setUnacknowledgedWrite(undefined);
    setMessage(reason);
  }

  async function login(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setMessage(undefined);
    try {
      await api.loginAdmin({ username, password });
      const session = await api.getAuthenticationSession();
      setAuthenticated(session.authenticated);
      setInsecureDevelopment(session.insecureDevelopment);
      setPassword("");
    } catch (error) {
      setMessage(failureMessage(error, "Sign-in failed."));
    }
  }

  async function withWorking<Result>(
    action: (wait: <T>(request: Promise<T>) => Promise<T>) => Promise<Result>,
    fallback: string,
    onError = setMessage,
  ): Promise<Result | undefined> {
    const revision = authenticationRevision.current;
    const stillAuthenticated = () => revision === authenticationRevision.current;
    async function wait<T>(request: Promise<T>): Promise<T> {
      const result = await request.catch((error: unknown) => {
        if (!stillAuthenticated()) throw new Error("The authentication session changed.");
        throw error;
      });
      if (!stillAuthenticated()) throw new Error("The authentication session changed.");
      return result;
    }
    setMessage(undefined);
    setSignOutMessage(undefined);
    setWorking(true);
    try {
      return await action(wait);
    } catch (error) {
      if (stillAuthenticated()) onError(failureMessage(error, fallback));
    } finally {
      if (stillAuthenticated()) setWorking(false);
    }
  }

  async function discoverEndpoints(): Promise<void> {
    setDiscovery(undefined);
    await withWorking(async (wait) => {
      const result = await wait(api.discoverOpcUaEndpoints({ endpointUrl }, snapshot!.controller.controllerGeneration));
      setDiscovery({ requestedUrl: endpointUrl, result });
    }, "Endpoint discovery failed.");
  }

  function configureEndpoint(endpoint: DiscoveredEndpoint, connection = emptySavedConnection()): void {
    editSaved({
      ...connection,
      endpoint: endpoint.endpointUrl,
      securityMode: endpoint.securityMode,
      securityPolicy: endpoint.securityPolicyUri,
      ...(endpoint.securityMode === "None"
        ? { clientCertificateReference: undefined, clientKeyReference: undefined }
        : {}),
      serverCertificatePin:
        connection.endpoint === endpoint.endpointUrl &&
        connection.securityMode === endpoint.securityMode &&
        connection.securityPolicy === endpoint.securityPolicyUri
          ? connection.serverCertificatePin
          : undefined,
    });
  }

  async function connect(): Promise<void> {
    if (!anonymousEndpoint) return;
    await withWorking(async (wait) => {
      const current = await wait(
        api.connectOpcUa({ endpointUrl: anonymousEndpoint.endpointUrl }, snapshot!.controller.controllerGeneration),
      );
      acceptSnapshot(current);
      clearResynchronizing();
    }, "The OPC UA Server connection failed.");
  }

  function editSaved(connection: SavedConnection): void {
    setReview(undefined);
    setSavedDraft({ ...connection });
    setSavedSecret(undefined);
    setMessage(undefined);
    setConnectionDialogOpen(true);
  }

  function newSaved(): void {
    setReview(undefined);
    setSavedDraft(emptySavedConnection());
    setSavedSecret(undefined);
  }

  function updateDraftIdentity(
    changes: Partial<Pick<SavedConnection, "endpoint" | "securityPolicy" | "securityMode">>,
  ): void {
    setReview(undefined);
    setSavedDraft((current) => ({
      ...current,
      ...changes,
      serverCertificatePin: undefined,
      ...(changes.securityMode === "None"
        ? { clientCertificateReference: undefined, clientKeyReference: undefined }
        : {}),
    }));
  }

  async function reviewCertificate(): Promise<void> {
    await withWorking(async (wait) => {
      const id = savedDraft.id || review?.id || crypto.randomUUID();
      setReview(undefined);
      const result = await wait(
        api.reviewSavedConnectionCertificate(
          id,
          {
            endpoint: savedDraft.endpoint,
            securityPolicy: savedDraft.securityPolicy,
            securityMode: savedDraft.securityMode,
          },
          snapshot!.controller.controllerGeneration,
        ),
      );
      setReview({ id, result, accepted: false });
    }, "Certificate review could not be started.");
  }

  const acceptedReview = review?.accepted ? review : undefined;
  const trustedPin = acceptedReview ? acceptedReview.result.fingerprint : savedDraft.serverCertificatePin;

  async function saveSaved(): Promise<void> {
    await withWorking(async (wait) => {
      const id = savedDraft.id || acceptedReview?.id || crypto.randomUUID();
      await wait(
        api.saveSavedConnection(
          id,
          {
            name: savedDraft.name,
            endpoint: savedDraft.endpoint,
            securityPolicy: savedDraft.securityPolicy,
            securityMode: savedDraft.securityMode,
            ...(savedDraft.username ? { username: savedDraft.username } : {}),
            ...(savedDraft.clientCertificateReference
              ? { clientCertificateReference: savedDraft.clientCertificateReference }
              : {}),
            ...(savedDraft.clientKeyReference ? { clientKeyReference: savedDraft.clientKeyReference } : {}),
            ...(acceptedReview ? { certificateReviewId: acceptedReview.result.reviewId } : {}),
            ...(trustedPin ? { serverCertificatePin: trustedPin } : {}),
            ...(savedDraft.certificateReviewRequired && !acceptedReview ? { certificateReviewRequired: true } : {}),
          },
          snapshot!.controller.controllerGeneration,
        ),
      );
      savedConnectionsRevision.current += 1;
      setSavedSecret(undefined);
      setSavedDraft((current) => ({
        ...current,
        id,
        serverCertificatePin: trustedPin,
        certificateReviewRequired: acceptedReview ? undefined : current.certificateReviewRequired,
      }));
      setReview(undefined);
      setSelectedConnectionId(id);
      setManagerDiscovery(undefined);
      const saved = await wait(api.listSavedConnections());
      setSavedConnections(saved.savedConnections);
      setStorageMode(saved.mode);
      setEndpointUrl(
        saved.savedConnections.find((connection) => connection.id === id)?.endpoint ?? savedDraft.endpoint,
      );
      setConnectionDialogOpen(false);
    }, "The Saved Connection could not be saved.");
  }

  async function deleteSaved(id: string): Promise<void> {
    if (!window.confirm("Delete this Saved Connection?")) return;
    await withWorking(async (wait) => {
      await wait(api.deleteSavedConnection(id, snapshot!.controller.controllerGeneration));
      savedConnectionsRevision.current += 1;
      setSavedConnections((current) => current.filter((connection) => connection.id !== id));
      if (savedDraft.id === id) newSaved();
      setSelectedConnectionId(undefined);
      setSavedSecret(undefined);
      setManagerDiscovery(undefined);
    }, "The Saved Connection could not be deleted.");
  }

  async function connectSaved(connection: SavedConnection): Promise<void> {
    const userSecret = savedSecretForTarget(savedSecret, connection.id);
    setSavedSecret(undefined);
    await withWorking(async (wait) => {
      const current = await wait(
        api.connectSavedConnection(
          connection.id,
          userSecret ? { userSecret } : {},
          snapshot!.controller.controllerGeneration,
        ),
      );
      acceptSnapshot(current);
    }, "The Saved Connection could not be connected.");
  }

  async function disconnect(): Promise<void> {
    await withWorking(async (wait) => {
      const current = await wait(api.disconnectOpcUa(snapshot!.controller.controllerGeneration));
      acceptSnapshot(current);
      clearResynchronizing();
      setSelection(undefined);
      setDiscovery(undefined);
    }, "The OPC UA Server could not be disconnected.");
  }

  async function browse(nodeId: string) {
    return withWorking(async (wait) => {
      try {
        return await wait(api.browseAddressSpace({ nodeId }, snapshot!.controller.controllerGeneration));
      } catch (error) {
        if (
          error instanceof ApiClientError &&
          error.status === 429 &&
          error.error?.code === "browse_budget_exhausted"
        ) {
          return { rateLimited: error.message };
        }
        throw error;
      }
    }, "Address Space browsing failed.");
  }

  async function search(): Promise<void> {
    await withWorking(async (wait) => {
      await wait(api.searchAddressSpace({ query: searchQuery }, snapshot!.controller.controllerGeneration));
      if (sessionControls.current) await wait(sessionControls.current.refreshSnapshot());
      clearResynchronizing();
    }, "Address Space Search failed.");
  }

  async function inspectVariable(nodeId: string): Promise<void> {
    setSelection({ nodeId, connectionKey });
    if (controllerRole !== "controller" || !snapshot || snapshot.connection.state !== "connected") return;
    await withWorking(async (wait) => {
      acceptSnapshot(await wait(api.inspectVariable({ nodeId }, snapshot.controller.controllerGeneration)));
      clearResynchronizing();
    }, "Variable Node Inspection failed.");
  }

  async function setReadOnly(enabled: boolean): Promise<void> {
    if (!snapshot || controllerRole !== "controller") return;
    if (!enabled && (unacknowledgedWrite || writeInspection || snapshot.connection.connectionGeneration === undefined))
      return;
    await withWorking(
      async (wait) => {
        acceptSnapshot(
          await wait(
            writeApi.setReadOnly(
              enabled
                ? { readOnly: true }
                : {
                    readOnly: false,
                    confirmation: "DISABLE_READ_ONLY",
                    connectionGeneration: snapshot.connection.connectionGeneration,
                    safetyGeneration: snapshot.safety.safetyGeneration,
                  },
              snapshot.controller.controllerGeneration,
            ),
          ),
        );
      },
      "Read-Only Mode could not be changed.",
      setWriteMessage,
    );
  }

  function showWriteOutcome(outcome: OperationOutcome): void {
    setWriteMessage(writeOutcomeMessage(outcome));
    void sessionControls.current?.refreshSnapshot().catch(() => undefined);
  }

  async function prepareWrite(nodeId: string, dataType: ScalarWriteType, value: string | number | boolean) {
    if (!snapshot || snapshot.connection.connectionGeneration === undefined || !canWrite || !eventStreamHealthy.current)
      return;
    setWriteMessage(undefined);
    const revision = authenticationRevision.current;
    return withWorking(
      async (wait) => {
        try {
          const result = await wait(
            writeApi.prepareMutation(
              {
                operationId: `op-${crypto.randomUUID().replaceAll("-", "")}`,
                kind: "variable-write",
                targetNodeId: nodeId,
                dataType,
                value,
                connectionGeneration: snapshot.connection.connectionGeneration!,
                safetyGeneration: snapshot.safety.safetyGeneration,
              },
              snapshot.controller.controllerGeneration,
            ),
          );
          if ("challenge" in result) return result.challenge;
          showWriteOutcome(result.outcome);
        } catch (error) {
          if (revision === authenticationRevision.current)
            setWriteMessage(
              writeRequestError(error) ?? "Variable Node Write preparation failed. No value was written.",
            );
        }
      },
      "Variable Node Write preparation failed. No value was written.",
      setWriteMessage,
    );
  }

  async function confirmWrite(challenge: MutationChallenge, nodeId: string): Promise<void> {
    if (
      !snapshot ||
      !canWrite ||
      !eventStreamHealthy.current ||
      working ||
      selectedNodeId !== nodeId ||
      challenge.controllerGeneration !== snapshot.controller.controllerGeneration ||
      challenge.connectionGeneration !== snapshot.connection.connectionGeneration ||
      challenge.safetyGeneration !== snapshot.safety.safetyGeneration
    )
      return;
    setWriteMessage(undefined);
    const revision = authenticationRevision.current;
    await withWorking(
      async (wait) => {
        let outcome: OperationOutcome;
        try {
          outcome = await wait(
            writeApi.confirmMutation(
              challenge.operationId,
              { challenge: challenge.challenge, targetNodeId: nodeId },
              snapshot.controller.controllerGeneration,
            ),
          );
          if (
            outcome.operationId !== challenge.operationId ||
            !["succeeded", "rejected", "unknown", "retained"].includes(outcome.status) ||
            (outcome.status === "retained" &&
              !["succeeded", "rejected", "unknown"].includes(outcome.retainedStatus ?? ""))
          )
            throw new Error("Unrecognized Variable Node Write response.");
        } catch (error) {
          if (revision !== authenticationRevision.current) return;
          const rejection = writeRequestError(error);
          if (rejection) {
            setWriteMessage(rejection);
            void sessionControls.current?.refreshSnapshot().catch(() => undefined);
          } else {
            setUnacknowledgedWrite({ nodeId: challenge.targetNodeId, identity: writeConnectionIdentity(snapshot) });
            setWriteMessage(
              "Variable Node Write outcome unknown. The response was lost. Do not retry; inspect the affected Variable Node.",
            );
          }
          return;
        }
        if (outcome.status === "unknown" || outcome.retainedStatus === "unknown") {
          setUnacknowledgedWrite({ nodeId: challenge.targetNodeId, identity: writeConnectionIdentity(snapshot) });
        }
        showWriteOutcome(outcome);
      },
      "Variable Node Write confirmation failed.",
      setWriteMessage,
    );
  }

  async function inspectWrite(nodeId: string): Promise<void> {
    if (!snapshot || !canInspectWrite || working) return;
    await withWorking(
      async (wait) => {
        const next = await wait(
          writeApi.inspectAfterUnknownWrite({ nodeId }, snapshot.controller.controllerGeneration),
        );
        acceptSnapshot(next);
        setUnacknowledgedWrite(undefined);
        setSelection({ nodeId, connectionKey });
        setWriteMessage(
          "Fresh Variable Node Inspection completed. Review the Live Value before disabling Read-Only Mode.",
        );
        window.location.hash = "#address-space";
      },
      "A fresh Variable Node Inspection could not be completed.",
      setWriteMessage,
    );
  }

  async function addToWatchlist(nodeId: string): Promise<void> {
    if (!snapshot) return;
    await withWorking(async (wait) => {
      acceptSnapshot(await wait(api.addToWatchlist({ nodeId }, snapshot.controller.controllerGeneration)));
      clearResynchronizing();
    }, "The Variable Node could not be added to the Watchlist.");
  }

  async function removeFromWatchlist(nodeId: string): Promise<void> {
    if (!snapshot) return;
    await withWorking(async (wait) => {
      acceptSnapshot(await wait(api.removeFromWatchlist({ nodeId }, snapshot.controller.controllerGeneration)));
      clearResynchronizing();
    }, "The Variable Node could not be removed from the Watchlist.");
  }

  async function recoverControl(): Promise<void> {
    await withWorking(async (wait) => {
      const controller = await wait(api.recoverController());
      sessionControls.current?.setGeneration(controller.controllerGeneration);
      setSnapshot((current) => current && { ...current, controller });
      sessionControls.current?.startRenewal();
    }, "Control recovery failed.");
  }

  async function takeOver(): Promise<void> {
    await withWorking(async (wait) => {
      const controller = await wait(api.takeOverController());
      sessionControls.current?.setGeneration(controller.controllerGeneration);
      setSnapshot((current) => current && { ...current, controller });
      sessionControls.current?.startRenewal();
    }, "Control transfer failed.");
  }

  async function logout(): Promise<void> {
    await withWorking(
      async (wait) => {
        await wait(api.logoutAdmin());
        endAuthentication();
      },
      "Sign-out failed.",
      setSignOutMessage,
    );
  }

  const searchScreen = workspaceLocation === "#search";
  const explorerScreen = workspaceLocation === "#address-space" || searchScreen;
  const watchlistScreen = workspaceLocation === "#watchlist-heading";
  const trendScreen = workspaceLocation === "#session-trend";
  const diagnosticScreen = workspaceLocation === "#diagnostic-report";
  const managerScreen = !explorerScreen && !watchlistScreen && !trendScreen && !diagnosticScreen;
  const selectedNode = snapshot?.nodes.find((node) => node.nodeId === selectedNodeId);
  const safetyKey = `${connectionKey}:${controllerGeneration}:${safetyGeneration}`;
  const currentController =
    snapshot?.connection.state === "connected" && controllerRole === "controller" && !resynchronizing;
  const writeBlocked = !!(writeInspection || unacknowledgedWrite);
  const canWrite = currentController && readOnly === false && !writeBlocked;
  const writeType = canWrite && selectedNodeId && writeDataType(snapshot, selectedNodeId);
  const affectedNode = writeInspection?.nodeId ?? unacknowledgedWrite?.nodeId;
  const matchingWriteConnection =
    writeInspection?.canInspect ??
    !!(snapshot && unacknowledgedWrite && writeConnectionIdentity(snapshot) === unacknowledgedWrite.identity);
  const canInspectWrite = currentController && readOnly && matchingWriteConnection;
  const advertised = discovery?.requestedUrl === endpointUrl ? discovery.result : undefined;
  const anonymousEndpoint = advertised?.endpoints.find(
    (endpoint) => endpoint.endpointUrl === endpointUrl && endpoint.securityMode === "None",
  );
  const endpointDiscovery = controllerRole === "controller" && (
    <EndpointDiscovery
      endpointUrl={endpointUrl}
      working={working}
      canConnect={Boolean(anonymousEndpoint) && snapshot?.connection.state === "disconnected"}
      onChange={(value) => {
        setEndpointUrl(value);
        setDiscovery(undefined);
      }}
      onDiscover={() => void discoverEndpoints()}
      onConnect={() => void connect()}
    />
  );
  const clearResynchronizing = (): void => {
    if (eventStreamHealthy.current && navigator.onLine) setResynchronizing(false);
  };

  return (
    <div className={authenticated ? "app" : "login-page"}>
      {authenticated ? (
        <>
          <div className="workspace">
            <aside className="sidebar">
              <div className="sidebar-brand">
                <span className="sidebar-brand-icon" aria-hidden="true">
                  <svg
                    className="nav-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <rect x="3" y="3" width="18" height="18" rx="1" />
                    <path d="M3 11h18M6 7h2M6 15h2" />
                  </svg>
                </span>
                <strong>OPC UA Studio</strong>
              </div>
              <nav className="sidebar-nav" aria-label="Workspace">
                <a href="#connections" aria-current={managerScreen ? "location" : undefined}>
                  <NavIcon name="connections" /> Connection Manager
                </a>
                <a href="#address-space" aria-current={workspaceLocation === "#address-space" ? "location" : undefined}>
                  <NavIcon name="address" /> Address Space
                </a>
                <a href="#search" aria-current={searchScreen ? "location" : undefined}>
                  <NavIcon name="search" /> Search
                </a>
                <a href="#watchlist-heading" aria-current={watchlistScreen ? "location" : undefined}>
                  <NavIcon name="watchlist" /> Watchlist
                </a>
                <a href="#session-trend" aria-current={trendScreen ? "location" : undefined}>
                  <NavIcon name="trend" /> Session Trend
                </a>
                <a href="#diagnostic-report" aria-current={diagnosticScreen ? "location" : undefined}>
                  <NavIcon name="diagnostics" /> Diagnostic Logs
                </a>
              </nav>
            </aside>
            <div className="workspace-content">
              <header className="topbar">
                <div className="topbar-session">
                  <div className="topbar-session-status" role="status" aria-label="Session status">
                    <span className="topbar-state" data-state={snapshot?.connection.state}>
                      {snapshot?.connection.state ?? "Loading session…"}
                    </span>{" "}
                    {snapshot && (
                      <span className={snapshot.safety.readOnly ? "read-only-badge" : "changes-badge"}>
                        {snapshot.safety.readOnly ? "Read-Only Mode" : "Read-Only Mode Off"}
                      </span>
                    )}
                  </div>
                  {snapshot?.connection.endpoint && (
                    <span className="topbar-endpoint">{snapshot.connection.endpoint}</span>
                  )}
                </div>
                <button type="button" className="topbar-action" onClick={() => void logout()} disabled={working}>
                  Sign out
                </button>
              </header>
              {currentController && (
                <div className="workspace-notice">
                  <ReadOnlyControls
                    key={safetyKey}
                    readOnly={readOnly ?? true}
                    disabled={working || (readOnly === true && writeBlocked)}
                    onSet={(enabled) => void setReadOnly(enabled)}
                  />
                </div>
              )}
              {writeMessage && (
                <p className="workspace-notice" role="status">
                  {writeMessage}
                </p>
              )}
              {affectedNode && (
                <div className="warning workspace-notice" role="alert">
                  <p>
                    Variable Node Write outcome unknown. Do not retry. Inspect <code>{affectedNode}</code> on the
                    original OPC UA Server before disabling Read-Only Mode.
                  </p>
                  {!matchingWriteConnection && (
                    <p>Reconnect to the original OPC UA Server to complete the inspection.</p>
                  )}
                  {matchingWriteConnection && readOnly === false && (
                    <p>Read-Only Mode must be restored before inspection.</p>
                  )}
                  {canInspectWrite && (
                    <button type="button" disabled={working} onClick={() => void inspectWrite(affectedNode)}>
                      Inspect after unknown write
                    </button>
                  )}
                </div>
              )}
              {signOutMessage && (
                <p className="error workspace-notice" role="alert">
                  {signOutMessage}
                </p>
              )}
              {insecureDevelopment && (
                <p className="warning workspace-notice" role="status">
                  Insecure development mode is enabled. Do not expose this server publicly.
                </p>
              )}
              {snapshot?.connection.state === "connected" && snapshot.connection.identityStatus === "unverified" && (
                <p className="warning workspace-notice" role="status">
                  SecurityPolicy None: OPC UA Server identity is unverified.
                </p>
              )}
              {resynchronizing && !explorerScreen && (
                <p className="warning workspace-notice" role="status">
                  Live Values are stale while OPC UA Studio resynchronizes from an authoritative snapshot.
                </p>
              )}
              {managerScreen && (
                <ConnectionManager
                  snapshot={snapshot}
                  connections={savedConnections}
                  endpointDiscovery={endpointDiscovery}
                  advertised={controllerRole === "controller" ? advertised : undefined}
                  onConfigure={configureEndpoint}
                  storageMode={storageMode}
                  selectedId={selectedConnectionId}
                  secret={savedSecret}
                  discovery={
                    managerDiscovery &&
                    (
                      savedConnections.find((connection) => connection.id === selectedConnectionId) ??
                      savedConnections[0]
                    )?.id === managerDiscovery.id &&
                    savedConnections.find((connection) => connection.id === managerDiscovery.id)?.endpoint ===
                      managerDiscovery.endpoint
                      ? managerDiscovery.result
                      : undefined
                  }
                  message={connectionDialogOpen ? undefined : message}
                  working={working}
                  onSelect={(connection) => {
                    setSelectedConnectionId(connection.id);
                    setSavedSecret(undefined);
                    setManagerDiscovery(undefined);
                    setMessage(undefined);
                  }}
                  onSecret={setSavedSecret}
                  onCreate={() => {
                    newSaved();
                    setMessage(undefined);
                    setConnectionDialogOpen(true);
                  }}
                  onEdit={editSaved}
                  onDelete={(id) => void deleteSaved(id)}
                  onConnect={(connection) => void connectSaved(connection)}
                  onDisconnect={() => void disconnect()}
                  onControl={() => void (snapshot?.controller.recoverable ? recoverControl() : takeOver())}
                  onDiscover={(connection) => {
                    setManagerDiscovery(undefined);
                    void withWorking(async (wait) => {
                      const result = await wait(
                        api.discoverOpcUaEndpoints(
                          { endpointUrl: connection.endpoint },
                          snapshot!.controller.controllerGeneration,
                        ),
                      );
                      setManagerDiscovery({ id: connection.id, endpoint: connection.endpoint, result });
                    }, "Endpoint discovery failed.");
                  }}
                  onUseEndpoint={(connection, endpoint) => configureEndpoint(endpoint, connection)}
                />
              )}
              <ServerExplorer
                key={`${snapshot?.connection.state}-${connectionKey}`}
                visible={explorerScreen}
                searchOnly={searchScreen}
                snapshot={snapshot}
                selectedNodeId={selectedNodeId}
                selectedNode={selectedNode}
                variableWrite={
                  writeType && selectedNodeId ? (
                    <VariableWrite
                      key={`${safetyKey}:${selectedNodeId}:${writeType}`}
                      nodeId={selectedNodeId}
                      dataType={writeType}
                      working={working}
                      onPrepare={(value) => prepareWrite(selectedNodeId, writeType, value)}
                      onConfirm={(challenge, id) => void confirmWrite(challenge, id)}
                    />
                  ) : undefined
                }
                resynchronizing={resynchronizing}
                working={working}
                message={message}
                searchQuery={searchQuery}
                onSearchQuery={setSearchQuery}
                onBrowse={browse}
                onSearch={() => void search()}
                onInspect={(id) => void inspectVariable(id)}
                onAdd={(id) => void addToWatchlist(id)}
                onRemove={(id) => void removeFromWatchlist(id)}
                onCopyError={() => setMessage("Node identifier could not be copied.")}
              />
              {watchlistScreen && (
                <WatchlistScreen
                  snapshot={snapshot}
                  resynchronizing={resynchronizing}
                  working={working}
                  message={message}
                  onSelect={(nodeId) => {
                    void inspectVariable(nodeId);
                    window.location.hash = "#address-space";
                  }}
                  onRemove={(id) => void removeFromWatchlist(id)}
                />
              )}
              {trendScreen && (
                <SessionTrendScreen
                  snapshot={snapshot}
                  resynchronizing={resynchronizing}
                  selectedNodeId={selectedNodeId}
                />
              )}
              {diagnosticScreen && <DiagnosticReportScreen diagnostics={diagnostics} loading={!snapshot} />}
            </div>
          </div>
          <dialog
            ref={connectionDialog}
            className="connection-dialog"
            aria-labelledby="dialog-title"
            onCancel={(event) => {
              if (working) {
                event.preventDefault();
                return;
              }
              setConnectionDialogOpen(false);
              setMessage(undefined);
            }}
          >
            <div className="dialog-header">
              <div>
                <h2 id="dialog-title">{savedDraft.id ? "Edit Saved Connection" : "Create Connection"}</h2>
                <p>
                  {savedDraft.id
                    ? "Update the non-secret details used to reconnect."
                    : "Save non-secret server details without connecting."}
                </p>
              </div>
              <button
                type="button"
                className="dialog-close secondary"
                aria-label="Close"
                disabled={working}
                onClick={() => {
                  setConnectionDialogOpen(false);
                  setMessage(undefined);
                }}
              >
                ×
              </button>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveSaved();
              }}
            >
              <div className="dialog-body">
                {message && connectionDialogOpen && (
                  <p className="error" role="alert">
                    {message}
                  </p>
                )}
                {savedDraft.certificateReviewRequired && !acceptedReview && (
                  <div className="warning" role="alert">
                    <p>
                      This Saved Connection contains legacy certificate details. Review the endpoint, security settings,
                      and server certificate SHA-256 pin before accepting and saving.
                    </p>
                  </div>
                )}
                <fieldset>
                  <legend>Server details</legend>
                  <label>
                    Saved Connection name *
                    <input
                      value={savedDraft.name}
                      onChange={(event) => setSavedDraft((current) => ({ ...current, name: event.target.value }))}
                      placeholder="e.g. Packaging Line"
                      maxLength={256}
                      required
                    />
                  </label>
                  <label>
                    Endpoint URL *
                    <input
                      value={savedDraft.endpoint}
                      disabled={working}
                      onChange={(event) => updateDraftIdentity({ endpoint: event.target.value })}
                      placeholder="opc.tcp://localhost:4840"
                      maxLength={2048}
                      required
                    />
                  </label>
                </fieldset>
                <fieldset>
                  <legend>Security</legend>
                  <div className="form-row">
                    <label>
                      Security policy
                      <input
                        value={savedDraft.securityPolicy}
                        disabled={working}
                        onChange={(event) => updateDraftIdentity({ securityPolicy: event.target.value })}
                        maxLength={256}
                        required
                      />
                    </label>
                    <label>
                      Security mode
                      <select
                        value={savedDraft.securityMode}
                        disabled={working}
                        onChange={(event) =>
                          updateDraftIdentity({ securityMode: event.target.value as SavedConnection["securityMode"] })
                        }
                      >
                        <option value="None">None</option>
                        <option value="Sign">Sign</option>
                        <option value="SignAndEncrypt">Sign and Encrypt</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-row">
                    <label>
                      Client Certificate
                      <select
                        disabled={working || savedDraft.securityMode === "None"}
                        value={savedDraft.clientCertificateReference ?? ""}
                        onChange={(event) =>
                          setSavedDraft((current) => ({
                            ...current,
                            clientCertificateReference: event.target.value || undefined,
                          }))
                        }
                      >
                        <option value="">Select mounted Client Certificate</option>
                        {mounted.certificates.map((item) => (
                          <option key={item.reference} value={item.reference}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Private key
                      <select
                        disabled={working || savedDraft.securityMode === "None"}
                        value={savedDraft.clientKeyReference ?? ""}
                        onChange={(event) =>
                          setSavedDraft((current) => ({
                            ...current,
                            clientKeyReference: event.target.value || undefined,
                          }))
                        }
                      >
                        <option value="">Select mounted private key</option>
                        {mounted.keys.map((item) => (
                          <option key={item.reference} value={item.reference}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="field-help endpoint">Trusted server certificate: {trustedPin ?? "not accepted"}</p>
                  {connectionDialogOpen && savedDraft.securityMode === "None" && (
                    <p className="warning" role="status">
                      SecurityPolicy None: OPC UA Server identity is unverified.
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={
                      working || controllerRole !== "controller" || !savedDraft.endpoint || !savedDraft.securityPolicy
                    }
                    onClick={() => void reviewCertificate()}
                  >
                    Review OPC UA Server identity
                  </button>
                  {review && !review.accepted && (
                    <div className="warning endpoint" role="alert">
                      {review.result.previousFingerprint && (
                        <p>Previously accepted: {review.result.previousFingerprint}</p>
                      )}
                      <p>
                        {review.result.fingerprint
                          ? `Discovered SHA-256 fingerprint: ${review.result.fingerprint}`
                          : "SecurityPolicy None: OPC UA Server identity is unverified."}
                      </p>
                      <button
                        type="button"
                        disabled={working || controllerRole !== "controller"}
                        onClick={() => setReview({ ...review, accepted: true })}
                      >
                        Accept reviewed OPC UA Server identity
                      </button>
                    </div>
                  )}
                </fieldset>
                <fieldset>
                  <legend>Authentication</legend>
                  <label>
                    Username (optional)
                    <input
                      value={savedDraft.username ?? ""}
                      onChange={(event) => setSavedDraft((current) => ({ ...current, username: event.target.value }))}
                      placeholder="OPC UA username"
                      maxLength={256}
                      autoComplete="off"
                    />
                  </label>
                  <p className="password-notice">Enter the password when reconnecting. It is never saved.</p>
                </fieldset>
              </div>
              <div className="dialog-actions">
                <span>* Required fields</span>
                <button
                  type="button"
                  className="secondary"
                  disabled={working}
                  onClick={() => {
                    setConnectionDialogOpen(false);
                    setMessage(undefined);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    working ||
                    controllerRole !== "controller" ||
                    (savedDraft.securityMode !== "None" && !trustedPin && !savedDraft.certificateReviewRequired)
                  }
                >
                  {savedDraft.id ? "Save Saved Connection" : "Save Connection"}
                </button>
              </div>
            </form>
          </dialog>
        </>
      ) : (
        <main className="shell">
          <h1>OPC UA Studio</h1>
          <p>Inspect OPC UA Servers and monitor Live Values.</p>
          {insecureDevelopment && (
            <p className="warning" role="status">
              Insecure development mode is enabled. Do not expose this server publicly.
            </p>
          )}
          <h2>Sign in</h2>
          <form onSubmit={login}>
            <label>
              Username
              <input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                required
              />
            </label>
            <label>
              Admin password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
            <button type="submit">Sign in</button>
          </form>
          {message && (
            <p className="error" role="alert">
              {message}
            </p>
          )}
        </main>
      )}
    </div>
  );
}
