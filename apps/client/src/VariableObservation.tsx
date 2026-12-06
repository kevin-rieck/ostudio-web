import type { AddressSpaceNode, Snapshot } from "@ostudio/contracts";

export interface VariableObservationProps {
  snapshot: Snapshot;
  selectedNodeId?: string;
  selectedNode?: AddressSpaceNode;
  resynchronizing: boolean;
  controllerRole: "controller" | "observer";
  working: boolean;
  onSelect(nodeId: string): void;
  onAddToWatchlist(nodeId: string): void;
  onRemoveFromWatchlist(nodeId: string): void;
  onRefresh?(): void;
  onCopy?(): void;
}

export function VariableObservation({
  snapshot,
  selectedNodeId,
  selectedNode,
  resynchronizing,
  controllerRole,
  working,
  onSelect,
  onAddToWatchlist,
  onRemoveFromWatchlist,
  onRefresh,
  onCopy,
}: VariableObservationProps) {
  const selectedInspection = selectedNodeId ? snapshot.inspections[selectedNodeId] : undefined;
  const selectedLiveValue = selectedInspection?.liveValue ?? selectedNode?.liveValue;
  const selectedTrend = selectedNodeId ? (snapshot.trends[selectedNodeId] ?? []) : [];
  const selectedIsWatched = selectedNodeId ? snapshot.watchlist.includes(selectedNodeId) : false;

  return (
    <>
      {selectedNodeId && (
        <section className="card inspection-card" aria-labelledby="inspection-heading">
          <div className="inspection-header">
            <div>
              <h3 id="inspection-heading">Variable Node Inspection</h3>
              <p className="inspection-name">
                {selectedInspection?.metadata?.displayName?.text ?? selectedNode?.displayName ?? selectedNodeId}
              </p>
              <p className="inspection-node-id">
                <span>Node identifier</span> {selectedNodeId}
              </p>
            </div>
            <div className="actions">
              {onRefresh && (
                <button
                  type="button"
                  className="secondary"
                  disabled={working || controllerRole !== "controller" || snapshot.connection.state !== "connected"}
                  onClick={onRefresh}
                >
                  Refresh inspection
                </button>
              )}
              {onCopy && (
                <button type="button" className="secondary" onClick={onCopy}>
                  Copy Node ID
                </button>
              )}
              {controllerRole === "controller" && selectedInspection && (
                <button
                  type="button"
                  disabled={working || snapshot.connection.state !== "connected"}
                  onClick={() =>
                    selectedIsWatched ? onRemoveFromWatchlist(selectedNodeId) : onAddToWatchlist(selectedNodeId)
                  }
                >
                  {selectedIsWatched ? "Remove from Watchlist" : "Add to Watchlist"}
                </button>
              )}
            </div>
          </div>
          <div className="inspection-body">
            <dl className="inspection-metrics">
              <div>
                <dt>Live Value</dt>
                <dd>{selectedLiveValue?.displayValue ?? "No Live Value"}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{selectedLiveValue?.status ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Value freshness</dt>
                <dd>
                  {!selectedLiveValue
                    ? "Unavailable"
                    : resynchronizing ||
                        snapshot.connection.state !== "connected" ||
                        selectedInspection?.stale ||
                        selectedLiveValue.stale
                      ? "Stale Value"
                      : "Current"}
                </dd>
              </div>
            </dl>
            <div className="inspection-unavailable">
              <strong>Variable Node Write</strong>
              <p>Variable Node Writes are not available in the web app.</p>
            </div>
            <div className="inspection-details">
              <section aria-labelledby="inspection-metadata-heading">
                <h4 id="inspection-metadata-heading">Technical metadata</h4>
                <dl>
                  <dt>Browse name</dt>
                  <dd>{selectedInspection?.metadata?.browseName?.name ?? "Unavailable"}</dd>
                  <dt>Engineering unit</dt>
                  <dd>{selectedInspection?.metadata?.engineeringUnit ?? "Unavailable"}</dd>
                  <dt>Engineering range</dt>
                  <dd>
                    {selectedInspection?.metadata?.range
                      ? `${selectedInspection.metadata.range.low ?? "?"} – ${selectedInspection.metadata.range.high ?? "?"}`
                      : "Unavailable"}
                  </dd>
                  <dt>Data type</dt>
                  <dd>{selectedInspection?.metadata?.dataType ?? "Unavailable"}</dd>
                  <dt>Value rank</dt>
                  <dd>{selectedInspection?.metadata?.valueRank ?? "Unavailable"}</dd>
                  <dt>Array dimensions</dt>
                  <dd>{selectedInspection?.metadata?.arrayDimensions?.join(" × ") ?? "Unavailable"}</dd>
                  <dt>Out-of-range state</dt>
                  <dd>
                    {selectedInspection?.metadata?.range
                      ? selectedLiveValue?.outOfRange === true
                        ? "Out of range"
                        : selectedLiveValue?.outOfRange === false
                          ? "Within range"
                          : "Unavailable"
                      : "Not reported (no engineering range metadata)"}
                  </dd>
                </dl>
              </section>
              <section aria-labelledby="inspection-timestamps-heading">
                <h4 id="inspection-timestamps-heading">Timestamps</h4>
                <dl>
                  <dt>Source timestamp</dt>
                  <dd>{selectedLiveValue?.sourceTimestamp ?? "Not provided"}</dd>
                  <dt>Server timestamp</dt>
                  <dd>{selectedLiveValue?.serverTimestamp ?? "Not provided"}</dd>
                </dl>
              </section>
            </div>
            <div className="card-heading">
              <h4>Session Trend</h4>
              <a href="#session-trend">Open Session Trend</a>
            </div>
            {selectedTrend.length ? (
              <ol aria-label="Session Trend">
                {selectedTrend.map((point, index) => (
                  <li key={`${point.timestamp}-${index}`}>
                    {point.timestamp} · {point.displayValue} · {point.status}
                  </li>
                ))}
              </ol>
            ) : (
              <p>No Session Trend points yet.</p>
            )}
          </div>
        </section>
      )}
      <section className="card watchlist-card" aria-labelledby="watchlist-heading">
        <h3 id="watchlist-heading">Watchlist</h3>
        {snapshot.watchlist.length ? (
          <ul className="watchlist-items">
            {snapshot.watchlist.map((nodeId) => {
              const node = snapshot.nodes.find((item) => item.nodeId === nodeId);
              const inspection = snapshot.inspections[nodeId];
              const liveValue = inspection?.liveValue ?? node?.liveValue;
              const stale = Boolean(
                liveValue &&
                (resynchronizing || snapshot.connection.state !== "connected" || inspection?.stale || liveValue.stale),
              );
              return (
                <li key={nodeId}>
                  <button type="button" onClick={() => onSelect(nodeId)}>
                    {node?.displayName ?? nodeId}: {liveValue?.displayValue ?? "No Live Value"}
                    {stale ? " · Stale Value" : ""}
                  </button>
                  <span className="watchlist-meta">
                    {liveValue?.status ?? "Status unavailable"} ·{" "}
                    {liveValue?.sourceTimestamp ?? "Source time not provided"} ·{" "}
                    {liveValue ? (stale ? "Stale Value" : "Current") : "Freshness unavailable"}
                  </span>
                  {controllerRole === "controller" && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => onRemoveFromWatchlist(nodeId)}
                      disabled={working || snapshot.connection.state !== "connected"}
                    >
                      Remove
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No Variable Nodes are in the Watchlist.</p>
        )}
      </section>
      {!selectedNodeId && (
        <section className="card trend-card" aria-labelledby="trend-heading">
          <h3 id="trend-heading">Session Trend</h3>
          <p>Select a Variable Node to view its Session Trend.</p>
        </section>
      )}
    </>
  );
}
