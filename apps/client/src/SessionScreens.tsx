import { useState } from "react";
import type { DiagnosticReport, Snapshot } from "@ostudio/contracts";

interface WatchlistScreenProps {
  snapshot?: Snapshot;
  resynchronizing: boolean;
  working: boolean;
  message?: string;
  onSelect(nodeId: string): void;
  onRemove(nodeId: string): void;
}

export function WatchlistScreen({
  snapshot,
  resynchronizing,
  working,
  message,
  onSelect,
  onRemove,
}: WatchlistScreenProps) {
  const rows =
    snapshot?.watchlist.map((nodeId) => {
      const node = snapshot.nodes.find((item) => item.nodeId === nodeId);
      const inspection = snapshot.inspections[nodeId];
      const value = inspection?.liveValue ?? node?.liveValue;
      const stale = Boolean(
        value && (resynchronizing || snapshot.connection.state !== "connected" || inspection?.stale || value.stale),
      );
      const bucket = stale
        ? "Stale"
        : value?.status.includes("Bad")
          ? "Bad"
          : value?.status.includes("Uncertain")
            ? "Uncertain"
            : value?.status.includes("Good")
              ? "Good"
              : "Waiting";
      return {
        nodeId,
        node,
        inspection,
        value,
        stale,
        bucket,
        name: inspection?.metadata?.displayName?.text ?? node?.displayName ?? nodeId,
      };
    }) ?? [];
  return (
    <main className="dashboard screen session-screen" aria-labelledby="watchlist-screen-heading">
      <div className="intro">
        <div>
          <p className="eyebrow">Watchlist</p>
          <h1 id="watchlist-screen-heading">Watched Variable Nodes</h1>
          <p>Live Values from Variable Nodes selected during this Troubleshooting Session.</p>
        </div>
      </div>
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
      <section className="card session-panel watchlist-panel" aria-label="Watched Variable Nodes">
        {!snapshot ? (
          <p className="session-empty">Loading Watchlist…</p>
        ) : snapshot.watchlist.length === 0 ? (
          <p className="session-empty">
            {snapshot.connection.state === "connected"
              ? "No watched Variable Nodes. Select a Variable Node in the Address Space and choose Add to Watchlist."
              : "Connect to an OPC UA Server to create a Watchlist."}
          </p>
        ) : (
          <>
            <div className="session-table watchlist-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Status</th>
                    <th scope="col">Variable Node</th>
                    <th scope="col" className="watchlist-value-heading">
                      Live Value
                    </th>
                    <th scope="col">Freshness</th>
                    <th scope="col">Range</th>
                    <th scope="col">NodeId</th>
                    <th scope="col">Data Type</th>
                    <th scope="col">Source Timestamp</th>
                    {snapshot.controller.role === "controller" && <th scope="col">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ nodeId, node, inspection, value, stale, bucket, name }) => (
                    <tr key={nodeId}>
                      <td>
                        <span className={`session-status-indicator ${bucket.toLowerCase()}`} aria-hidden="true" />
                        {value?.status ?? "Unavailable"}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="session-node-link"
                          disabled={working}
                          onClick={() => onSelect(nodeId)}
                        >
                          {name}
                        </button>
                      </td>
                      <td className={`session-live-value ${bucket.toLowerCase()}`}>
                        {value
                          ? `${value.displayValue}${inspection?.metadata?.engineeringUnit ? ` ${inspection.metadata.engineeringUnit}` : ""}`
                          : "No Live Value"}
                      </td>
                      <td className="watchlist-freshness">
                        {!value ? "Unavailable" : stale ? "Stale Value" : "Current"}
                      </td>
                      <td>
                        {value?.outOfRange === true
                          ? "Out of range"
                          : value?.outOfRange === false
                            ? "Within range"
                            : "Unavailable"}
                      </td>
                      <td className="endpoint">{nodeId}</td>
                      <td>
                        <span className="watchlist-data-type">
                          {inspection?.metadata?.dataType ?? node?.dataType ?? "Unavailable"}
                        </span>
                      </td>
                      <td className="watchlist-timestamp">{value?.sourceTimestamp ?? "Not provided"}</td>
                      {snapshot.controller.role === "controller" && (
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            disabled={working || snapshot.connection.state !== "connected"}
                            onClick={() => onRemove(nodeId)}
                            aria-label={`Remove ${name} from Watchlist`}
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="watchlist-summary">
              <span>Showing {rows.length} watched Variable Nodes</span>
              <span>
                {["Good", "Bad", "Uncertain", "Stale"]
                  .map((bucket) => `${rows.filter((row) => row.bucket === bucket).length} ${bucket}`)
                  .join(" · ")}{" "}
                · {rows.filter((row) => row.value?.outOfRange === true).length} Out-of-Range
              </span>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

interface SessionTrendScreenProps {
  snapshot?: Snapshot;
  resynchronizing: boolean;
  selectedNodeId?: string;
}

export function SessionTrendScreen({ snapshot, resynchronizing, selectedNodeId }: SessionTrendScreenProps) {
  const [focusedNodeId, setFocusedNodeId] = useState<string>();
  const nodeIds = Object.keys(snapshot?.trends ?? {});
  const requestedNodeId = focusedNodeId ?? selectedNodeId;
  const selected = requestedNodeId && nodeIds.includes(requestedNodeId) ? requestedNodeId : nodeIds[0];
  const points = selected ? (snapshot?.trends[selected] ?? []) : [];
  const name = (nodeId: string) =>
    snapshot?.inspections[nodeId]?.metadata?.displayName?.text ??
    snapshot?.nodes.find((node) => node.nodeId === nodeId)?.displayName ??
    nodeId;
  return (
    <main className="dashboard screen session-screen session-trend-screen" aria-labelledby="session-trend-heading">
      {snapshot && (resynchronizing || (nodeIds.length > 0 && snapshot.connection.state !== "connected")) && (
        <p className="warning" role="status">
          Retained Session Trend history may be stale.
        </p>
      )}
      <div className="session-trend-columns">
        <section className="card session-panel trend-list" aria-labelledby="session-trend-heading">
          <div className="session-panel-heading">
            <p className="eyebrow">Session Trend</p>
            <h1 id="session-trend-heading">Observed Variable Nodes</h1>
            <p>Temporary Live Value history for this Troubleshooting Session.</p>
          </div>
          <div className="trend-choices">
            {!snapshot ? (
              <p>Loading Session Trend…</p>
            ) : nodeIds.length === 0 ? (
              <p>No Session Trend points yet. Inspect or watch a Variable Node and wait for Live Value updates.</p>
            ) : (
              <ul>
                {nodeIds.map((nodeId) => {
                  const trend = snapshot.trends[nodeId] ?? [];
                  const latest = trend[trend.length - 1];
                  return (
                    <li key={nodeId}>
                      <button
                        type="button"
                        className="trend-choice"
                        aria-pressed={selected === nodeId}
                        aria-controls="focused-trend"
                        onClick={() => setFocusedNodeId(nodeId)}
                      >
                        <span className="trend-choice-header">
                          <strong>{name(nodeId)}</strong>
                          <span className="trend-count">{trend.length} updates</span>
                        </span>
                        <span className="endpoint">{nodeId}</span>
                        <span className="trend-choice-latest">
                          <span className="trend-choice-value">{latest?.displayValue ?? "—"}</span>
                          <span>{latest ? `Status: ${latest.status}` : "Waiting for updates"}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
        <section id="focused-trend" className="card session-panel trend-detail" aria-labelledby="focused-trend-heading">
          <div className="session-panel-heading trend-detail-heading">
            <div>
              <p className="eyebrow">Update history</p>
              <h2 id="focused-trend-heading">{selected ? name(selected) : "No Observed Variable Node selected"}</h2>
              {selected && <p className="endpoint">{selected}</p>}
            </div>
            <span className="trend-count">Latest {points.length} updates</span>
          </div>
          {points.length ? (
            <div className="session-table trend-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Observed time</th>
                    <th scope="col">Value</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((point, index) => (
                    <tr key={`${point.timestamp}-${index}`}>
                      <td>{point.timestamp}</td>
                      <td>{point.displayValue}</td>
                      <td>{point.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="session-empty">
              {selected
                ? "Waiting for Live Value updates for the focused Variable Node."
                : "Select an observed Variable Node to view its updates."}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

interface DiagnosticReportScreenProps {
  diagnostics: DiagnosticReport;
  loading: boolean;
}

export function DiagnosticReportScreen({ diagnostics, loading }: DiagnosticReportScreenProps) {
  const report = JSON.stringify(
    diagnostics,
    ["code", "actor", "endpoint", "nodeId", "controllerGeneration", "operationId", "correlationId", "outcome"],
    2,
  );
  return (
    <main className="dashboard screen session-screen" aria-labelledby="diagnostic-report-heading">
      <section className="card session-panel diagnostic-panel" aria-label="Diagnostic records">
        <div className="session-panel-heading diagnostic-heading">
          <div>
            <p className="eyebrow">Diagnostic Report</p>
            <h1 id="diagnostic-report-heading">Session event console</h1>
            <p>
              {diagnostics.length} {diagnostics.length === 1 ? "event" : "events"} · Sanitized records from this
              runtime.
            </p>
          </div>
          {!loading && (
            <a
              className="diagnostic-export"
              href={`data:application/json;charset=utf-8,${encodeURIComponent(report)}`}
              download="diagnostic-report.json"
            >
              Export Diagnostic Report
            </a>
          )}
        </div>
        {loading && (
          <p className="diagnostic-message" role="status">
            Loading Diagnostic Report…
          </p>
        )}
        {diagnostics.length ? (
          <div
            className="session-table diagnostic-table"
            role="region"
            aria-label="Diagnostic records table"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Outcome</th>
                  <th scope="col">Code</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Node ID</th>
                  <th scope="col">Controller generation</th>
                  <th scope="col">Operation ID</th>
                  <th scope="col">Correlation ID</th>
                </tr>
              </thead>
              <tbody>
                {diagnostics.map((record, index) => (
                  <tr key={`${record.operationId}-${record.correlationId}-${index}`}>
                    <td className="diagnostic-outcome">{record.outcome}</td>
                    <td className="diagnostic-code">{"code" in record ? record.code : "—"}</td>
                    <td>{record.actor}</td>
                    <td className="diagnostic-identifier">{record.endpoint}</td>
                    <td className="diagnostic-identifier">{"nodeId" in record ? (record.nodeId ?? "—") : "—"}</td>
                    <td className="diagnostic-identifier">{record.controllerGeneration}</td>
                    <td className="diagnostic-identifier">{record.operationId}</td>
                    <td className="diagnostic-identifier">{record.correlationId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !loading && (
            <div className="diagnostic-empty">
              <strong>No diagnostic records yet.</strong>
              <p>Operations and failures recorded during this runtime will appear here.</p>
            </div>
          )
        )}
      </section>
    </main>
  );
}
