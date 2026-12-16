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
  trends: {
    [nodeId]: [
      {
        timestamp: "trend-observed-time",
        timestampSource: "source",
        displayValue: "42",
        status: "Good",
        chartEligible: true,
        chartValue: 42,
        gapBefore: true,
      },
    ],
  },
};

function render(resynchronizing: boolean, controllerRole: "observer" | "controller" = "observer", current = snapshot) {
  return renderToStaticMarkup(
    <VariableObservation
      snapshot={current}
      selectedNodeId={nodeId}
      selectedNode={current.nodes[0]}
      resynchronizing={resynchronizing}
      controllerRole={controllerRole}
      working={false}
      onAddToWatchlist={() => undefined}
      onRemoveFromWatchlist={() => undefined}
    />,
  );
}

describe("VariableObservation", () => {
  it("shows inspection metadata and a Session Trend link without embedding history or the Watchlist", () => {
    const html = render(false);
    expect(html).toContain(`<p class="inspection-node-id"><span>Node identifier</span> ${nodeId}</p>`);
    expect(html).toContain("<dt>Live Value</dt><dd>42</dd>");
    expect(html).toContain("<dt>Status</dt><dd>Good</dd>");
    expect(html).toContain('class="inspection-details"');
    expect(html).toContain('aria-labelledby="inspection-metadata-heading"');
    expect(html).toContain('aria-labelledby="inspection-timestamps-heading"');
    expect(html).toContain("Out of range");
    expect(html).toContain('<a href="#session-trend">Open Session Trend</a>');
    expect(html).not.toContain("trend-observed-time");
    expect(html).not.toContain("Watchlist");
    expect(html).toContain("<dt>Value freshness</dt><dd>Current</dd>");
  });

  it("marks the inspection stale while resynchronizing and keeps the selected Watchlist action", () => {
    const html = render(true, "controller");
    expect(html).toContain("<dt>Value freshness</dt><dd>Stale Value</dd>");
    expect(html).toContain("Remove from Watchlist");
  });

  it("retains the inspection and trend link while disconnected without enabling Watchlist mutations", () => {
    const html = render(false, "controller", { ...snapshot, connection: { state: "disconnected" } });
    expect(html).toContain("<dt>Live Value</dt><dd>42</dd>");
    expect(html).toContain("<dt>Value freshness</dt><dd>Stale Value</dd>");
    expect(html).toContain('<a href="#session-trend">Open Session Trend</a>');
    expect(html).toContain('disabled="">Remove from Watchlist</button>');
  });

  it("marks retained inspection values stale when the inspection is stale", () => {
    const inspection = snapshot.inspections[nodeId]!;
    const html = render(false, "observer", { ...snapshot, inspections: { [nodeId]: { ...inspection, stale: true } } });
    expect(html).toContain("<dt>Value freshness</dt><dd>Stale Value</dd>");
    expect(html).not.toContain("Current");
  });

  it("does not report freshness as current when no Live Value is available", () => {
    const html = render(false, "observer", { ...snapshot, inspections: {}, trends: {} });
    expect(html).toContain("No Live Value");
    expect(html).toContain("<dt>Value freshness</dt><dd>Unavailable</dd>");
    expect(html).not.toContain("Current");
    expect(html).not.toContain("No Session Trend points yet");
  });
  it("does not infer an in-range state from metadata without a Live Value", () => {
    const inspection = snapshot.inspections[nodeId]!;
    const html = render(false, "observer", {
      ...snapshot,
      inspections: { [nodeId]: { ...inspection, liveValue: undefined } },
    });
    expect(html).toContain("<dt>Out-of-range state</dt><dd>Unavailable</dd>");
    expect(html).not.toContain("Within range");
  });
});
