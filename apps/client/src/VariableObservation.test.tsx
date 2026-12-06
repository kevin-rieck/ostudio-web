import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "@ostudio/contracts";
import { VariableObservation } from "./VariableObservation.js";

const nodeId = "ns=1;s=Temperature";
const snapshot: Snapshot = {
  sequence: 1,
  buildVersion: "test",
  generatedAt: "2026-01-01T00:00:00Z",
  controller: { role: "observer", controllerGeneration: 1 },
  safety: { readOnly: true, safetyGeneration: 1 },
  connection: { state: "connected" },
  nodes: [{ nodeId, nodeClass: "Variable", browseName: "Temperature", displayName: "Temperature" }],
  watchlist: [nodeId],
  inspections: {
    [nodeId]: {
      nodeId,
      stale: false,
      outOfRange: true,
      metadata: { nodeId, dataType: "Double", valueRank: -1, range: { low: 20, high: 30 } },
      liveValue: { displayValue: "42", status: "Good", stale: false, outOfRange: true },
    },
  },
  trends: { [nodeId]: [{ timestamp: "2026-01-01T00:00:00Z", displayValue: "42", status: "Good" }] },
};

function render(resynchronizing: boolean, controllerRole: "observer" | "controller" = "observer") {
  return renderToStaticMarkup(
    <VariableObservation
      snapshot={snapshot}
      selectedNodeId={nodeId}
      selectedNode={snapshot.nodes[0]}
      resynchronizing={resynchronizing}
      controllerRole={controllerRole}
      working={false}
      onSelect={() => undefined}
      onAddToWatchlist={() => undefined}
      onRemoveFromWatchlist={() => undefined}
    />,
  );
}

describe("VariableObservation", () => {
  it("shows metadata, out-of-range Live Value and Session Trend without observer mutation controls", () => {
    const html = render(false);
    expect(html).toContain(`<p class="inspection-node-id"><span>Node identifier</span> ${nodeId}</p>`);
    expect(html).toContain("<dt>Live Value</dt><dd>42</dd>");
    expect(html).toContain("<dt>Status</dt><dd>Good</dd>");
    expect(html).toContain('class="inspection-details"');
    expect(html).toContain('aria-labelledby="inspection-metadata-heading"');
    expect(html).toContain('aria-labelledby="inspection-timestamps-heading"');
    expect(html).toContain("Out of range");
    expect(html).toContain("Session Trend");
    expect(html).toContain("Temperature: 42");
    expect(html).toContain("Current");
    expect(html).not.toContain("Stale Value");
    expect(html).not.toContain("Remove");
  });

  it("marks the inspection and Watchlist stale while resynchronizing", () => {
    const html = render(true, "controller");
    expect(html).toContain("Temperature: 42 · Stale Value");
    expect(html).toContain("Remove");
  });

  it("marks retained inspection and Watchlist values stale when the inspection is stale", () => {
    const inspection = snapshot.inspections[nodeId]!;
    const html = renderToStaticMarkup(
      <VariableObservation
        snapshot={{ ...snapshot, inspections: { [nodeId]: { ...inspection, stale: true } } }}
        selectedNodeId={nodeId}
        selectedNode={snapshot.nodes[0]}
        resynchronizing={false}
        controllerRole="observer"
        working={false}
        onSelect={() => undefined}
        onAddToWatchlist={() => undefined}
        onRemoveFromWatchlist={() => undefined}
      />,
    );
    expect(html).toContain("<dt>Value freshness</dt><dd>Stale Value</dd>");
    expect(html).toContain("Temperature: 42 · Stale Value");
    expect(html).not.toContain("Current");
  });

  it("does not report freshness as current when no Live Value is available", () => {
    const html = renderToStaticMarkup(
      <VariableObservation
        snapshot={{ ...snapshot, inspections: {}, trends: {} }}
        selectedNodeId={nodeId}
        selectedNode={snapshot.nodes[0]}
        resynchronizing={false}
        controllerRole="observer"
        working={false}
        onSelect={() => undefined}
        onAddToWatchlist={() => undefined}
        onRemoveFromWatchlist={() => undefined}
      />,
    );
    expect(html).toContain("No Live Value");
    expect(html).toContain("Freshness unavailable");
    expect(html).not.toContain("Current");
  });
  it("does not infer an in-range state from metadata without a Live Value", () => {
    const inspection = snapshot.inspections[nodeId]!;
    const html = renderToStaticMarkup(
      <VariableObservation
        snapshot={{ ...snapshot, inspections: { [nodeId]: { ...inspection, liveValue: undefined } } }}
        selectedNodeId={nodeId}
        selectedNode={snapshot.nodes[0]}
        resynchronizing={false}
        controllerRole="observer"
        working={false}
        onSelect={() => undefined}
        onAddToWatchlist={() => undefined}
        onRemoveFromWatchlist={() => undefined}
      />,
    );
    expect(html).toContain("<dt>Out-of-range state</dt><dd>Unavailable</dd>");
    expect(html).not.toContain("Within range");
  });
});
