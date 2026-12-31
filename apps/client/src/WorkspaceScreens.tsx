import { useEffect, useState, type ReactNode } from "react";
import type {
  AddressSpaceNode,
  AddressSpaceReference,
  BrowseResult,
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
  searchQuery: string;
  onSearchQuery(value: string): void;
  onBrowse(id: string): Promise<BrowseResult | { rateLimited: string } | undefined>;
  onSearch(): void;
  onInspect(id: string): void;
  onAdd(id: string): void;
  onRemove(id: string): void;
  onCopyError(): void;
}

const addressSpaceRoot = "i=84";
const maxTreeRows = 500;

type BranchView = { root: string; nodeId: string };
type BrowseNavigation = { view: BranchView; history: BranchView[] };

function NodeClassIcon({ nodeClass = "Unspecified" }: { nodeClass?: AddressSpaceReference["nodeClass"] }) {
  const paths: Record<AddressSpaceReference["nodeClass"], ReactNode> = {
    Object: (
      <>
        <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
        <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
      </>
    ),
    Variable: (
      <>
        <path d="m12 3 9 9-9 9-9-9 9-9Z" />
        <path d="M6 12h3l2-4 3 8 2-4h2" />
      </>
    ),
    Method: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m10 8 6 4-6 4V8Z" />
      </>
    ),
    View: (
      <>
        <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
        <circle cx="12" cy="12" r="2.5" />
      </>
    ),
    DataType: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M8 8h8M12 8v8" />
      </>
    ),
    ReferenceType: (
      <>
        <circle cx="6" cy="6" r="3" />
        <circle cx="18" cy="18" r="3" />
        <path d="m8.5 8.5 7 7M12 15.5h3.5V12" />
      </>
    ),
    ObjectType: (
      <>
        <path d="m12 3 7 4v7l-7 4-7-4V7l7-4Z" />
        <path d="m5 7 7 4 7-4M12 11v7M5 18l7 4 7-4" />
      </>
    ),
    VariableType: (
      <>
        <path d="m12 3 9 9-9 9-9-9 9-9Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    Unspecified: (
      <>
        <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
        <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 1-1 1.7M12 16h.01" />
      </>
    ),
  };
  return (
    <svg
      className="node-class-icon"
      data-node-class={nodeClass}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[nodeClass]}
    </svg>
  );
}

export function ServerExplorer(props: ExplorerProps) {
  const { snapshot, selectedNodeId, working } = props;
  const snapshotBranch = snapshot?.browsed;
  const [initialRoot, setInitialRoot] = useState(snapshotBranch?.nodeId);
  const [navigation, setNavigation] = useState<BrowseNavigation>();
  const [branches, setBranches] = useState<Record<string, BrowseResult>>(() =>
    snapshotBranch ? { [snapshotBranch.nodeId]: snapshotBranch } : {},
  );
  const [expanded, setExpanded] = useState<string[]>(snapshotBranch ? [snapshotBranch.nodeId] : []);
  const [retry, setRetry] = useState<{ navigation: BrowseNavigation; message: string }>();
  const [budgetExhausted, setBudgetExhausted] = useState(false);
  const expand = (nodeId: string): void => {
    setExpanded((current) => (current.includes(nodeId) ? current : [...current, nodeId]));
  };
  useEffect(() => {
    if (snapshotBranch) {
      setBranches((current) => ({ ...current, [snapshotBranch.nodeId]: snapshotBranch }));
      setInitialRoot((current) => current ?? snapshotBranch.nodeId);
    }
  }, [snapshotBranch]);
  useEffect(() => {
    if (snapshotBranch?.nodeId) expand(snapshotBranch.nodeId);
  }, [snapshotBranch?.nodeId]);
  const defaultRoot = initialRoot ?? addressSpaceRoot;
  const { view, history } = navigation ?? { view: { root: defaultRoot, nodeId: defaultRoot }, history: [] };
  const { root } = view;
  const viewedBranch = branches[view.nodeId];
  const controller = snapshot?.controller.role === "controller";
  const browse = (next: BrowseNavigation): void => {
    setRetry(undefined);
    setBudgetExhausted(false);
    const { nodeId, root } = next.view;
    const show = (): void => {
      setNavigation(next);
      expand(root);
      expand(nodeId);
    };
    if (branches[nodeId]) {
      show();
      return;
    }
    void props.onBrowse(nodeId).then((result) => {
      if (!result) return;
      if ("rateLimited" in result) setRetry({ navigation: next, message: result.rateLimited });
      else if (result.truncated && result.requests === 0) setBudgetExhausted(true);
      else {
        setBranches((current) => ({ ...current, [result.nodeId]: result }));
        show();
      }
    });
  };
  const navigate = (id: string, variable: boolean, asRoot = false): void => {
    if (variable) {
      setRetry(undefined);
      props.onInspect(id);
    } else {
      const nextView = { root: asRoot ? id : root, nodeId: id };
      const sameView = nextView.root === root && nextView.nodeId === view.nodeId;
      browse({ view: nextView, history: sameView ? history : [...history, view] });
    }
  };
  const rootOpen = expanded.includes(root) && Boolean(branches[root]);
  const rootName = root === addressSpaceRoot ? "Root (i=84)" : root === "i=85" ? "Objects" : root;
  const toggleRoot = (): void => {
    if (rootOpen) setExpanded((current) => current.filter((id) => id !== root));
    else if (branches[root]) expand(root);
    else browse({ view: { root, nodeId: root }, history });
  };
  let rowsRemaining = maxTreeRows - 1;
  let treeTruncated = false;
  const renderBranch = (nodeId: string, ancestors: string[]): ReactNode => {
    const branch = branches[nodeId];
    if (!branch || !expanded.includes(nodeId) || ancestors.includes(nodeId)) return null;
    const rows: ReactNode[] = [];
    const path = [...ancestors, nodeId];
    for (const [index, reference] of branch.references.entries()) {
      if (rowsRemaining === 0) {
        treeTruncated = true;
        break;
      }
      rowsRemaining -= 1;
      const label = reference.displayName.text ?? reference.browseName.name ?? reference.nodeId;
      const variable = reference.nodeClass === "Variable";
      const method = reference.nodeClass === "Method";
      const open = expanded.includes(reference.nodeId);
      rows.push(
        <li key={`${reference.nodeId}-${index}`}>
          <div className="tree-row">
            {!variable && !method && (
              <button
                type="button"
                className="tree-toggle"
                aria-label={`${open ? "Collapse" : "Expand"} ${reference.displayName.text ?? reference.nodeId}`}
                aria-expanded={open}
                disabled={working || (!controller && !branches[reference.nodeId])}
                onClick={() => {
                  if (open) setExpanded((current) => current.filter((id) => id !== reference.nodeId));
                  else if (branches[reference.nodeId]) expand(reference.nodeId);
                  else navigate(reference.nodeId, false);
                }}
              >
                {open ? "▾" : "▸"}
              </button>
            )}
            <button
              type="button"
              className="secondary node-choice tree-node"
              data-node-info={reference.nodeClass}
              aria-label={`${label} · ${reference.nodeClass}`}
              aria-pressed={variable ? props.selectedNodeId === reference.nodeId : undefined}
              disabled={working || method || (!controller && !variable)}
              onClick={() => navigate(reference.nodeId, variable)}
            >
              <NodeClassIcon nodeClass={reference.nodeClass} />
              {label}
            </button>
          </div>
          {method && <p className="muted tree-note">Method Calls are not available in the web app.</p>}
          {renderBranch(reference.nodeId, path)}
        </li>,
      );
    }
    return rows.length > 0 ? <ul className="address-tree">{rows}</ul> : null;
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
  const message = props.message ?? retry?.message;
  return (
    <main className="dashboard screen explorer-screen" aria-label="Server Explorer">
      {(!snapshot || snapshot.connection.state !== "connected") && (
        <h1 className="explorer-fallback-heading">{props.searchOnly ? "Address Space Search" : "Address Space"}</h1>
      )}
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
      {props.resynchronizing && (
        <p className="warning" role="status">
          Live Values are stale while OPC UA Studio resynchronizes.
        </p>
      )}
      <p className="explorer-status" role="status">
        {snapshot
          ? `${snapshot.connection.state} · ${controller ? "Controller" : "Observer"}${working ? " · Loading…" : ""}`
          : "Loading session…"}
      </p>
      {snapshot?.connection.state === "connected" && !controller && (
        <p>
          Only the Controller can browse, search, or refresh inspection.{" "}
          <a href="#connections">Open Connection Manager</a> to get control.
        </p>
      )}
      {!snapshot ? null : snapshot.connection.state !== "connected" ? (
        <>
          <section className="card">
            <p>Connect to an OPC UA Server to browse the Address Space. Retained Live Values may be stale.</p>
            <a href="#connections">Open Connection Manager</a>
            {!controller && " to get control and connect."}
          </section>
          {!props.searchOnly && selectedNodeId && (
            <VariableObservation
              snapshot={snapshot}
              selectedNodeId={selectedNodeId}
              selectedNode={props.selectedNode}
              resynchronizing={true}
              controllerRole={snapshot.controller.role}
              working={working}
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
                  <p>Search Alias Names and node metadata. Select a Variable Node to inspect it in Address Space.</p>
                  {searchForm}
                </>
              ) : (
                <>
                  <h1 className="eyebrow">Address Space</h1>
                  <h2>Hierarchy</h2>
                </>
              )}
            </div>
            {controller && !props.searchOnly && (
              <>
                {history.length > 0 && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => browse({ view: history[history.length - 1]!, history: history.slice(0, -1) })}
                  >
                    Back
                  </button>
                )}
                {(root !== addressSpaceRoot || view.nodeId !== addressSpaceRoot) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => browse({ view: { root: addressSpaceRoot, nodeId: addressSpaceRoot }, history: [] })}
                  >
                    Return to Root
                  </button>
                )}
                {retry && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => browse(retry.navigation)}
                  >
                    Retry browse {retry.navigation.view.nodeId}
                  </button>
                )}
              </>
            )}
            {!props.searchOnly && (
              <>
                {viewedBranch && (
                  <p>
                    Browsing {viewedBranch.nodeId} · {viewedBranch.status.name}
                    {viewedBranch.truncated ? " · Results truncated" : ""}
                  </p>
                )}
                {budgetExhausted && (
                  <p role="status">
                    The Troubleshooting Session browse limit has been reached. Previously browsed nodes are still
                    available.
                  </p>
                )}
                <div className="tree-root">
                  <div className="tree-row">
                    <button
                      type="button"
                      className="tree-toggle"
                      aria-label={`${rootOpen ? "Collapse" : "Expand"} ${rootName}`}
                      aria-expanded={rootOpen}
                      disabled={working || (!controller && !branches[root])}
                      onClick={toggleRoot}
                    >
                      {rootOpen ? "▾" : "▸"}
                    </button>
                    <button
                      type="button"
                      className="secondary node-choice tree-node"
                      data-node-info="Object"
                      aria-label={`${rootName} · Object`}
                      disabled={working || (!controller && !branches[root])}
                      onClick={toggleRoot}
                    >
                      <NodeClassIcon nodeClass="Object" />
                      {rootName}
                    </button>
                  </div>
                  {renderBranch(root, [])}
                  {treeTruncated && (
                    <p role="status">Address Space tree truncated. Collapse branches to see more nodes.</p>
                  )}
                  {rootOpen && branches[root]?.references.length === 0 && <p>No references returned.</p>}
                </div>
                {!snapshot.browsed && !controller && (
                  <p>Address Space nodes will appear when the Controller browses.</p>
                )}
              </>
            )}
            {props.searchOnly && !snapshot.search && <p>Search by Alias Name or node metadata to see results here.</p>}
            {props.searchOnly && snapshot.search && (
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
                            navigate(match.nodeId, match.nodeClass === "Variable", true);
                            window.location.hash = "#address-space";
                          }}
                        >
                          <span className="result-icon">
                            <NodeClassIcon nodeClass={match.nodeClass} />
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
                          <span data-source={match.explicitBrowse ? "browsed" : "metadata"}>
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
          {!props.searchOnly && (
            <div className="screen-observation">
              {selectedNodeId ? (
                <VariableObservation
                  snapshot={snapshot}
                  selectedNodeId={selectedNodeId}
                  selectedNode={props.selectedNode}
                  resynchronizing={props.resynchronizing}
                  controllerRole={snapshot.controller.role}
                  working={working}
                  onAddToWatchlist={props.onAdd}
                  onRemoveFromWatchlist={props.onRemove}
                  onRefresh={() => props.onInspect(selectedNodeId)}
                  onCopy={() => {
                    if (!navigator.clipboard) props.onCopyError();
                    else void navigator.clipboard.writeText(selectedNodeId).catch(props.onCopyError);
                  }}
                />
              ) : (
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
            </div>
          )}
        </div>
      )}
    </main>
  );
}
