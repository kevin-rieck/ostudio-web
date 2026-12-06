import { useEffect, useState, type ReactNode } from "react";
import type {
  AddressSpaceNode,
  DiscoveredEndpoint,
  EndpointDiscoveryResult,
  SavedConnection,
  Snapshot,
} from "@ostudio/contracts";
import { VariableObservation } from "./VariableObservation.js";
import type { SavedConnectionSecret } from "./saved-connection-secret.js";

function EndpointOptions({
  endpoints,
  working,
  action,
  onSelect,
}: {
  endpoints: DiscoveredEndpoint[];
  working: boolean;
  action: string;
  onSelect(endpoint: DiscoveredEndpoint): void;
}) {
  if (!endpoints.length) return <p>No endpoints discovered.</p>;
  return (
    <ul className="endpoint-options">
      {endpoints.map((endpoint) => (
        <li key={`${endpoint.endpointUrl}-${endpoint.securityMode}-${endpoint.securityPolicyUri}`}>
          <strong title={endpoint.securityPolicyUri}>
            {endpoint.securityMode} ·{" "}
            {endpoint.securityPolicyUri.replace(/^http:\/\/opcfoundation\.org\/UA\/SecurityPolicy#/, "")}
          </strong>
          <p className="endpoint">{endpoint.endpointUrl}</p>
          <p className="endpoint muted">
            Server certificate SHA-256 fingerprint: {endpoint.serverCertificateFingerprint ?? "Not provided"}
          </p>
          <button type="button" className="secondary" disabled={working} onClick={() => onSelect(endpoint)}>
            {action}
          </button>
        </li>
      ))}
    </ul>
  );
}

interface EndpointDiscoveryProps {
  endpointUrl: string;
  working: boolean;
  canConnect: boolean;
  onChange(url: string): void;
  onDiscover(): void;
  onConnect(): void;
}

export function EndpointDiscovery(props: EndpointDiscoveryProps) {
  return (
    <section className="card connection-tools" aria-labelledby="connection-heading">
      <h2 id="connection-heading">Endpoint Discovery</h2>
      <p className="muted">
        Enter a server URL to discover its advertised security options. When disconnected, you can also connect
        anonymously if the server advertises a matching None endpoint.
      </p>
      <form
        className="actions discovery-form"
        onSubmit={(event) => {
          event.preventDefault();
          props.onDiscover();
        }}
      >
        <label>
          Endpoint URL
          <input
            value={props.endpointUrl}
            onChange={(event) => props.onChange(event.target.value)}
            placeholder="opc.tcp://localhost:4840"
            maxLength={2048}
            disabled={props.working}
            required
          />
        </label>
        <button type="submit" disabled={props.working || !props.endpointUrl.trim()}>
          Discover advertised endpoints
        </button>
        <button
          type="button"
          className="secondary"
          onClick={props.onConnect}
          disabled={props.working || !props.canConnect}
        >
          Connect anonymously
        </button>
      </form>
    </section>
  );
}

interface ManagerProps {
  snapshot?: Snapshot;
  connections: SavedConnection[];
  endpointDiscovery?: ReactNode;
  advertised?: EndpointDiscoveryResult;
  onConfigure(endpoint: DiscoveredEndpoint): void;
  storageMode: "durable" | "ephemeral";
  selectedId?: string;
  secret?: SavedConnectionSecret;
  discovery?: EndpointDiscoveryResult;
  message?: string;
  working: boolean;
  onSelect(connection: SavedConnection): void;
  onSecret(secret: SavedConnectionSecret): void;
  onCreate(): void;
  onEdit(connection: SavedConnection): void;
  onDelete(id: string): void;
  onConnect(connection: SavedConnection): void;
  onDisconnect(): void;
  onControl(): void;
  onDiscover(connection: SavedConnection): void;
  onUseEndpoint(connection: SavedConnection, endpoint: DiscoveredEndpoint): void;
}

export function ConnectionManager(props: ManagerProps) {
  const { snapshot, connections, working } = props;
  const selected = connections.find((connection) => connection.id === props.selectedId) ?? connections[0];
  const controller = snapshot?.controller.role === "controller";
  return (
    <main className="dashboard screen manager-screen" aria-labelledby="manager-heading">
      <div className="intro">
        <div>
          <p className="eyebrow">Connection Manager</p>
          <h1 id="manager-heading">Connect to an OPC UA Server</h1>
          <p>Discover a server or create a Saved Connection, then reconnect when you need it.</p>
        </div>
        {controller && (
          <button type="button" disabled={working} onClick={props.onCreate}>
            + Create Connection
          </button>
        )}
      </div>
      {props.storageMode === "ephemeral" && (
        <p className="warning" role="status">
          Ephemeral mode is enabled. Saved Connections will be lost when the server stops.
        </p>
      )}
      {props.message && (
        <p className="error" role="alert">
          {props.message}
        </p>
      )}
      <p className="manager-status" role="status">
        {snapshot
          ? `${snapshot.connection.state} · ${controller ? "Controller" : "Observer"} · Read-Only Mode${snapshot.safety.readOnly ? "" : " Off"}`
          : "Loading session…"}
      </p>
      {snapshot && !controller && (
        <p>
          Only the Controller can change or connect Saved Connections.{" "}
          <button type="button" disabled={working} onClick={props.onControl}>
            {snapshot.controller.recoverable ? "Recover control" : "Take over control"}
          </button>
        </p>
      )}
      <div className="manager-layout">
        <section className="card screen-list manager-list" aria-labelledby="manager-list-heading">
          <div className="card-heading">
            <div>
              <p className="eyebrow">Saved Connections</p>
              <h2 id="manager-list-heading">Reconnect details</h2>
            </div>
            {snapshot && <span className="manager-count">{connections.length}</span>}
          </div>
          {!snapshot ? (
            <p>Loading Saved Connections…</p>
          ) : connections.length === 0 ? (
            <div className="manager-empty">
              <p>No Saved Connections yet.</p>
              <p className="muted">
                {controller
                  ? "Create a Connection above, or discover a server below and configure an advertised endpoint."
                  : "Take control to create a Connection or discover a server."}
              </p>
            </div>
          ) : (
            <ul aria-label="Saved Connections">
              {connections.map((connection) => (
                <li key={connection.id}>
                  <button
                    type="button"
                    className="secondary connection-choice"
                    aria-pressed={selected?.id === connection.id}
                    disabled={working}
                    onClick={() => props.onSelect(connection)}
                  >
                    <span className="connection-choice-heading">
                      <strong>{connection.name}</strong>
                      <span className="connection-auth">{connection.username ? "Username" : "Anonymous"}</span>
                    </span>
                    <span className="connection-endpoint">{connection.endpoint}</span>
                    <span>
                      {connection.securityPolicy} / {connection.securityMode}
                      {connection.username ? ` · ${connection.username}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {props.endpointDiscovery}
        <div className="screen-columns manager-columns">
          <div className="manager-endpoints">
            {(!controller || (!props.advertised && !props.discovery)) && (
              <section className="card advertised-endpoints" aria-labelledby="advertised-empty-heading">
                <h2 id="advertised-empty-heading">Advertised endpoints</h2>
                <p className="muted">
                  {controller
                    ? "Discover a server above to review its advertised endpoints."
                    : "Take control to discover and review advertised endpoints."}
                </p>
              </section>
            )}
            {controller && props.advertised && (
              <section className="card advertised-endpoints" aria-labelledby="advertised-heading">
                <h2 id="advertised-heading">Advertised endpoints</h2>
                <EndpointOptions
                  endpoints={props.advertised.endpoints}
                  working={working}
                  action="Configure Saved Connection"
                  onSelect={props.onConfigure}
                />
              </section>
            )}
            {controller && selected && props.discovery && (
              <section className="card advertised-endpoints" aria-labelledby="saved-discovered-heading">
                <h2 id="saved-discovered-heading">Discovered endpoints</h2>
                <p className="muted">Advertised for {selected.name}</p>
                <EndpointOptions
                  endpoints={props.discovery.endpoints}
                  working={working}
                  action="Use in edit"
                  onSelect={(endpoint) => props.onUseEndpoint(selected, endpoint)}
                />
              </section>
            )}
          </div>
          <section className="card screen-detail" aria-labelledby="connection-details-heading">
            <div>
              <p className="eyebrow">Security Configuration</p>
              <h2 id="connection-details-heading">Connection details</h2>
            </div>
            {controller && snapshot && (
              <div className="active-server">
                <p className="endpoint">{snapshot.connection.endpoint ?? "No active OPC UA Server connection"}</p>
                <button
                  type="button"
                  className="secondary"
                  disabled={working || !["connected", "lost"].includes(snapshot.connection.state)}
                  onClick={props.onDisconnect}
                >
                  Disconnect active connection
                </button>
              </div>
            )}
            {selected ? (
              <>
                <h3>{selected.name}</h3>
                <dl>
                  <dt>Endpoint URL</dt>
                  <dd className="endpoint">{selected.endpoint}</dd>
                  <dt>Security policy</dt>
                  <dd>{selected.securityPolicy}</dd>
                  <dt>Security mode</dt>
                  <dd>{selected.securityMode}</dd>
                  <dt>Authentication</dt>
                  <dd>{selected.username ? `Username: ${selected.username}` : "Anonymous"}</dd>
                  <dt>Server certificate SHA-256 pin</dt>
                  <dd className="endpoint">{selected.serverCertificatePin ?? "Not provided"}</dd>
                </dl>
                {selected.certificateReviewRequired && (
                  <p className="warning" role="alert">
                    Certificate review required before reconnecting.
                  </p>
                )}
                {controller && snapshot && (
                  <>
                    {selected.username && (
                      <label>
                        Password (never saved)
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={props.secret?.targetId === selected.id ? props.secret.value : ""}
                          onChange={(event) => props.onSecret({ targetId: selected.id, value: event.target.value })}
                        />
                      </label>
                    )}
                    <div className="actions">
                      <button
                        type="button"
                        disabled={
                          working ||
                          selected.certificateReviewRequired === true ||
                          snapshot.connection.state !== "disconnected"
                        }
                        onClick={() => props.onConnect(selected)}
                      >
                        Reconnect
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={working}
                        onClick={() => props.onEdit(selected)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={working}
                        onClick={() => props.onDelete(selected.id)}
                      >
                        Delete
                      </button>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      disabled={working}
                      onClick={() => props.onDiscover(selected)}
                    >
                      Discover endpoints
                    </button>
                  </>
                )}
              </>
            ) : (
              <p className="muted">Create or select a Saved Connection to review its security details and reconnect.</p>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

interface ExplorerProps {
  visible?: boolean;
  searchOnly?: boolean;
  snapshot?: Snapshot;
  selectedNodeId?: string;
  selectedNode?: AddressSpaceNode;
  resynchronizing: boolean;
  working: boolean;
  message?: string;
  browseNodeId: string;
  searchQuery: string;
  onBrowseNodeId(value: string): void;
  onSearchQuery(value: string): void;
  onBrowse(id: string): Promise<"success" | "rate-limited" | "failed">;
  onSearch(): void;
  onInspect(id: string): void;
  onAdd(id: string): void;
  onRemove(id: string): void;
  onControl(): void;
  onCopyError(): void;
}

export function ServerExplorer(props: ExplorerProps) {
  const { snapshot, working } = props;
  const [history, setHistory] = useState<string[]>([]);
  const [treeRoot, setTreeRoot] = useState(snapshot?.browsed?.nodeId);
  const [branches, setBranches] = useState<Record<string, NonNullable<Snapshot["browsed"]>>>({});
  const [expanded, setExpanded] = useState<string[]>(snapshot?.browsed ? [snapshot.browsed.nodeId] : []);
  useEffect(() => {
    if (snapshot?.browsed) {
      const branch = snapshot.browsed;
      setBranches((current) => ({ ...current, [branch.nodeId]: branch }));
      setTreeRoot((current) => current ?? branch.nodeId);
    }
  }, [snapshot?.browsed]);
  useEffect(() => {
    const nodeId = snapshot?.browsed?.nodeId;
    if (nodeId) setExpanded((current) => (current.includes(nodeId) ? current : [...current, nodeId]));
  }, [snapshot?.browsed?.nodeId]);
  const [retry, setRetry] = useState<{ nodeId: string; nextHistory: string[]; asRoot: boolean }>();
  const controller = snapshot?.controller.role === "controller";
  const browse = (nodeId: string, nextHistory: string[], asRoot = false): void => {
    setRetry(undefined);
    void props.onBrowse(nodeId).then((result) => {
      if (result === "success") {
        setHistory(nextHistory);
        if (asRoot || !nextHistory.length) setTreeRoot(nodeId);
        setExpanded((current) => (current.includes(nodeId) ? current : [...current, nodeId]));
      } else if (result === "rate-limited") setRetry({ nodeId, nextHistory, asRoot });
    });
  };
  const navigate = (id: string, variable: boolean): void => {
    if (variable) {
      setRetry(undefined);
      props.onInspect(id);
    } else browse(id, snapshot?.browsed ? [...history, snapshot.browsed.nodeId] : history);
  };
  const treeBranches = snapshot?.browsed ? { ...branches, [snapshot.browsed.nodeId]: snapshot.browsed } : branches;
  const renderBranch = (nodeId: string, ancestors: string[]): ReactNode => {
    const branch = treeBranches[nodeId];
    if (!branch || !expanded.includes(nodeId) || ancestors.includes(nodeId)) return null;
    return (
      <ul className="address-tree">
        {branch.references.map((reference, index) => {
          const variable = reference.nodeClass === "Variable";
          const method = reference.nodeClass === "Method";
          const open = expanded.includes(reference.nodeId);
          return (
            <li key={`${reference.nodeId}-${index}`}>
              <div className="tree-row">
                {!variable && !method && (
                  <button
                    type="button"
                    className="tree-toggle"
                    aria-label={`${open ? "Collapse" : "Expand"} ${reference.displayName.text ?? reference.nodeId}`}
                    aria-expanded={open}
                    disabled={working || (!controller && !treeBranches[reference.nodeId])}
                    onClick={() => {
                      if (open) setExpanded((current) => current.filter((id) => id !== reference.nodeId));
                      else if (treeBranches[reference.nodeId]) setExpanded((current) => [...current, reference.nodeId]);
                      else navigate(reference.nodeId, false);
                    }}
                  >
                    {open ? "▾" : "▸"}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary node-choice tree-node"
                  aria-pressed={variable ? props.selectedNodeId === reference.nodeId : undefined}
                  disabled={working || method || (!controller && !variable)}
                  onClick={() => navigate(reference.nodeId, variable)}
                >
                  {reference.displayName.text ?? reference.browseName.name ?? reference.nodeId}{" "}
                  <span>· {reference.nodeClass}</span>
                </button>
              </div>
              {method && <p className="muted tree-note">Method Calls are not available in the web app.</p>}
              {renderBranch(reference.nodeId, [...ancestors, nodeId])}
            </li>
          );
        })}
      </ul>
    );
  };
  const searchForm = controller ? (
    <form
      className="actions discovery-form"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSearch();
      }}
    >
      <label>
        Address Space Search
        <input
          value={props.searchQuery}
          maxLength={256}
          onChange={(event) => props.onSearchQuery(event.target.value)}
          required
        />
      </label>
      <button type="submit" disabled={working || !props.searchQuery.trim()}>
        Search
      </button>
    </form>
  ) : null;
  if (props.visible === false) return null;
  return (
    <main className="dashboard screen explorer-screen" aria-label="Server Explorer">
      {(!snapshot || snapshot.connection.state !== "connected") && (
        <h1 className="explorer-fallback-heading">{props.searchOnly ? "Address Space Search" : "Address Space"}</h1>
      )}
      {props.message && (
        <p className="error" role="alert">
          {props.message}
        </p>
      )}
      {props.resynchronizing && (
        <p className="warning" role="status">
          Live Values are stale while OPC UA Studio resynchronizes.
        </p>
      )}
      <div className="explorer-status">
        <span className="endpoint">{snapshot?.connection.endpoint ?? "No active OPC UA Server connection"}</span>
        <span role="status">
          {snapshot
            ? `${snapshot.connection.state} · ${controller ? "Controller" : "Observer"}${working ? " · Loading…" : ""}`
            : "Loading session…"}
        </span>
      </div>
      {snapshot && !controller && (
        <p>
          Only the Controller can browse, search, or refresh inspection.{" "}
          <button type="button" disabled={working} onClick={props.onControl}>
            {snapshot.controller.recoverable ? "Recover control" : "Take over control"}
          </button>
        </p>
      )}
      {!snapshot ? null : snapshot.connection.state !== "connected" ? (
        <>
          <section className="card">
            <p>Connect to an OPC UA Server to browse the Address Space. Retained Live Values may be stale.</p>
            <a href="#saved-connections">Open Connection Manager</a>
          </section>
          {(props.selectedNodeId || snapshot.watchlist.length > 0) && (
            <VariableObservation
              snapshot={snapshot}
              selectedNodeId={props.selectedNodeId}
              selectedNode={props.selectedNode}
              resynchronizing={true}
              controllerRole={snapshot.controller.role}
              working={working}
              onSelect={props.onInspect}
              onAddToWatchlist={props.onAdd}
              onRemoveFromWatchlist={props.onRemove}
            />
          )}
        </>
      ) : (
        <div className={`screen-columns explorer-columns ${props.searchOnly ? "search-columns" : ""}`}>
          <section
            className="card screen-list"
            aria-label={props.searchOnly ? "Search query and results" : "Address Space tree"}
          >
            <div className="explorer-panel-heading">
              {props.searchOnly ? (
                <>
                  <p className="eyebrow">Search</p>
                  <h1>Address Space Search</h1>
                  <p>Search Alias Names and Address Space metadata.</p>
                  {searchForm}
                </>
              ) : (
                <>
                  <h1 className="eyebrow">Address Space</h1>
                  <h2>Objects</h2>
                </>
              )}
            </div>
            {controller && !props.searchOnly && (
              <>
                <div className="actions">
                  <label>
                    Node identifier
                    <input value={props.browseNodeId} onChange={(event) => props.onBrowseNodeId(event.target.value)} />
                  </label>
                  <button
                    type="button"
                    disabled={working || !props.browseNodeId.trim()}
                    onClick={() => browse(props.browseNodeId, [])}
                  >
                    Browse
                  </button>
                  {history.length > 0 && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={working}
                      onClick={() => browse(history[history.length - 1]!, history.slice(0, -1), true)}
                    >
                      Back
                    </button>
                  )}
                </div>
                {retry && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => browse(retry.nodeId, retry.nextHistory, retry.asRoot)}
                  >
                    Retry browse {retry.nodeId}
                  </button>
                )}
              </>
            )}
            {!props.searchOnly && searchForm}
            {!props.searchOnly &&
              (snapshot.browsed ? (
                <>
                  <p>
                    Browsing {snapshot.browsed.nodeId} · {snapshot.browsed.status.name}
                    {snapshot.browsed.truncated ? " · Results truncated" : ""}
                  </p>
                  {treeRoot && treeBranches[treeRoot] ? (
                    <div className="tree-root">
                      <div className="tree-root-heading">
                        <button
                          type="button"
                          className="tree-toggle"
                          aria-label={`${expanded.includes(treeRoot) ? "Collapse" : "Expand"} ${treeRoot}`}
                          aria-expanded={expanded.includes(treeRoot)}
                          onClick={() =>
                            setExpanded((current) =>
                              current.includes(treeRoot)
                                ? current.filter((id) => id !== treeRoot)
                                : [...current, treeRoot],
                            )
                          }
                        >
                          {expanded.includes(treeRoot) ? "▾" : "▸"}
                        </button>
                        <strong>{treeRoot === "i=85" ? "Objects" : treeRoot}</strong>
                      </div>
                      {renderBranch(treeRoot, [])}
                      {!treeBranches[treeRoot].references.length && <p>No references returned.</p>}
                    </div>
                  ) : (
                    <p>No references returned.</p>
                  )}
                </>
              ) : (
                <p>
                  {controller
                    ? "Browse a node to see its references."
                    : "Address Space nodes will appear when the Controller browses."}
                  {controller && (
                    <button type="button" className="secondary" disabled={working} onClick={() => browse("i=85", [])}>
                      Browse Objects
                    </button>
                  )}
                </p>
              ))}
            {props.searchOnly && !snapshot.search && <p>Search by Alias Name or node metadata to see results here.</p>}
            {snapshot.search && (
              <>
                <h3>Search results</h3>
                <p role="status">
                  {snapshot.search.results.length} result(s); coverage {snapshot.search.coverage} ·{" "}
                  {snapshot.search.requests} of {snapshot.search.budget} requests.
                </p>
                {snapshot.search.results.length ? (
                  <ul className="search-results">
                    {snapshot.search.results.map((match) => (
                      <li
                        key={match.nodeId}
                        className={`search-result ${props.selectedNodeId === match.nodeId ? "selected" : ""}`}
                      >
                        <button
                          type="button"
                          className="search-result-select"
                          aria-label={`${match.displayName ?? match.browseName ?? match.nodeId} · ${match.nodeClass ?? "Unknown"}`}
                          aria-pressed={
                            match.nodeClass === "Variable" ? props.selectedNodeId === match.nodeId : undefined
                          }
                          disabled={
                            working || match.nodeClass === "Method" || (!controller && match.nodeClass !== "Variable")
                          }
                          onClick={() => {
                            if (match.nodeClass === "Variable") navigate(match.nodeId, true);
                            else {
                              browse(
                                match.nodeId,
                                snapshot.browsed ? [...history, snapshot.browsed.nodeId] : history,
                                true,
                              );
                              window.location.hash = "#address-space";
                            }
                          }}
                        >
                          <span className="result-icon" aria-hidden="true">
                            {match.nodeClass === "Variable" ? "◈" : match.nodeClass === "Method" ? "▷" : "▦"}
                          </span>
                          <span className="result-title">
                            {match.displayName ?? match.browseName ?? match.nodeId}
                            <small>{match.nodeId}</small>
                          </span>
                          <span className="result-class">· {match.nodeClass ?? "Unknown"}</span>
                        </button>
                        <div className="result-metadata">
                          <div>
                            <span>BrowseName</span>
                            <strong>{match.browseName ?? "—"}</strong>
                          </div>
                          <div>
                            <span>Match</span>
                            <strong>{match.match.replace("-", " ")}</strong>
                          </div>
                        </div>
                        <div className="result-footer">
                          <span
                            data-source={props.searchOnly ? (match.explicitBrowse ? "browsed" : "metadata") : undefined}
                          >
                            {match.explicitBrowse ? "Browsed" : "Search metadata"}
                          </span>
                          {match.nodeClass === "Variable" && controller && (
                            <button
                              type="button"
                              disabled={working || snapshot.watchlist.includes(match.nodeId)}
                              onClick={() => props.onAdd(match.nodeId)}
                            >
                              {snapshot.watchlist.includes(match.nodeId) ? "In Watchlist" : "Add to Watchlist"}
                            </button>
                          )}
                        </div>
                        {match.nodeClass === "Method" && (
                          <p className="muted">Method Calls are not available in the web app.</p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No results to display. Search the Address Space to find matching nodes.</p>
                )}
              </>
            )}
          </section>
          <div className="screen-observation">
            {!props.selectedNodeId && (
              <section className="card inspection-empty">
                <div className="inspection-header">
                  <div>
                    <h2>Variable Node Inspection</h2>
                    <p className="inspection-name">No node selected</p>
                  </div>
                </div>
                <p>Select a Variable Node to inspect its Live Value and metadata.</p>
              </section>
            )}
            <VariableObservation
              snapshot={snapshot}
              selectedNodeId={props.selectedNodeId}
              selectedNode={props.selectedNode}
              resynchronizing={props.resynchronizing}
              controllerRole={snapshot.controller.role}
              working={working}
              onSelect={props.onInspect}
              onAddToWatchlist={props.onAdd}
              onRemoveFromWatchlist={props.onRemove}
              onRefresh={() => props.onInspect(props.selectedNodeId!)}
              onCopy={() => {
                if (!navigator.clipboard) props.onCopyError();
                else void navigator.clipboard.writeText(props.selectedNodeId!).catch(props.onCopyError);
              }}
            />
          </div>
        </div>
      )}
    </main>
  );
}
