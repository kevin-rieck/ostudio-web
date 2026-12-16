import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DiagnosticReport, Snapshot } from "@ostudio/contracts";
import { DiagnosticReportScreen, SessionTrendScreen, WatchlistScreen } from "./SessionScreens.js";

const nodeId = "ns=1;s=Temperature";
const snapshot: Snapshot = {
  sequence: 1,
  buildVersion: "test",
  generatedAt: "2026-01-01T00:00:00Z",
  controller: { role: "observer", controllerGeneration: 1 },
  safety: { readOnly: true, safetyGeneration: 1 },
  connection: { state: "lost" },
  nodes: [{ nodeId, nodeClass: "Variable", browseName: "Temperature", displayName: "Temperature" }],
  watchlist: [nodeId],
  inspections: {
    [nodeId]: {
      nodeId,
      stale: true,
      outOfRange: true,
      metadata: { nodeId, dataType: "Double", engineeringUnit: "°C" },
      liveValue: { displayValue: "42", status: "Good", stale: true, outOfRange: true, sourceTimestamp: "source-time" },
    },
  },
  trends: {
    [nodeId]: [
      {
        timestamp: "observed-time",
        timestampSource: "source",
        displayValue: "42",
        status: "Good",
        chartEligible: true,
        chartValue: 42,
        gapBefore: true,
      },
    ],
    "ns=1;s=Level": [
      {
        timestamp: "other-time",
        timestampSource: "source",
        displayValue: "7",
        status: "Uncertain",
        chartEligible: false,
        gapBefore: true,
      },
    ],
  },
};

describe("WatchlistScreen", () => {
  it("retains stale values for observers without removal controls", () => {
    const html = renderToStaticMarkup(
      <WatchlistScreen
        snapshot={snapshot}
        resynchronizing={false}
        working={false}
        onSelect={() => undefined}
        onRemove={() => undefined}
      />,
    );
    expect(html).toContain("Temperature");
    expect(html).toContain("42 °C");
    expect(html).toContain("Stale Value");
    expect(html).toContain("Out of range");
    expect(html).toContain("source-time");
    expect(html).toMatch(/Live Value<\/th><th scope="col">Freshness<\/th><th scope="col">Range/);
    expect(html).toMatch(/42 °C<\/td><td class="watchlist-freshness">Stale Value<\/td><td>Out of range/);
    expect(html).toContain("1 Stale");
    expect(html).toContain("1 Out-of-Range");
    expect(html).not.toContain("Remove");
  });
  it("disables controller removal when disconnected and does not invent freshness", () => {
    const html = renderToStaticMarkup(
      <WatchlistScreen
        snapshot={{ ...snapshot, controller: { role: "controller", controllerGeneration: 1 }, inspections: {} }}
        resynchronizing={false}
        working={false}
        onSelect={() => undefined}
        onRemove={() => undefined}
      />,
    );
    expect(html).toContain("No Live Value");
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("Stale Value");
    expect(html).not.toContain("Current");
  });
  it("gives connection-appropriate guidance for an empty Watchlist", () => {
    const renderEmpty = (state: "connected" | "lost") =>
      renderToStaticMarkup(
        <WatchlistScreen
          snapshot={{ ...snapshot, connection: { state }, watchlist: [] }}
          resynchronizing={false}
          working={false}
          onSelect={() => undefined}
          onRemove={() => undefined}
        />,
      );
    expect(renderEmpty("connected")).toContain(
      "Select a Variable Node in the Address Space and choose Add to Watchlist.",
    );
    expect(renderEmpty("lost")).toContain("Connect to an OPC UA Server to create a Watchlist.");
  });
});

describe("SessionTrendScreen", () => {
  it("shows retained observed nodes and selected history without inventing timestamps", () => {
    const html = renderToStaticMarkup(
      <SessionTrendScreen snapshot={snapshot} resynchronizing={false} selectedNodeId="ns=1;s=Level" />,
    );
    expect(html).toContain("Retained Session Trend history may be stale");
    expect(html).toContain("Temperature");
    expect(html).toContain("other-time");
    expect(html).toContain("Uncertain");
    expect(html).not.toContain("observed-time");
    expect(html).not.toContain("Source timestamp");
    expect(html).toContain("Latest 1 updates");
    expect(html).toContain("Observed time");
    expect(html).toContain("Status: Uncertain");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-controls="focused-trend"');
  });
  it("distinguishes a waiting node from retained history that may be stale", () => {
    const html = renderToStaticMarkup(
      <SessionTrendScreen snapshot={{ ...snapshot, trends: { [nodeId]: [] } }} resynchronizing={false} />,
    );
    expect(html).toContain("Retained Session Trend history may be stale");
    expect(html).toContain("Waiting for updates");
    expect(html).toContain("Waiting for Live Value updates for the focused Variable Node");
    expect(html).not.toContain("Status: Good");
  });
  it("renders an empty trend state", () => {
    const html = renderToStaticMarkup(
      <SessionTrendScreen snapshot={{ ...snapshot, trends: {} }} resynchronizing={true} />,
    );
    expect(html).toContain("No Session Trend points yet");
    expect(html).toContain("may be stale");
  });
});

describe("DiagnosticReportScreen", () => {
  it("shows sanitized contract records without fabricated times", () => {
    const diagnostics: DiagnosticReport = [
      {
        code: "connection_lost",
        actor: "user",
        endpoint: "opc.tcp://server",
        controllerGeneration: 2,
        operationId: "op-1",
        correlationId: "corr-1",
        outcome: "unknown",
      },
      {
        actor: "user",
        endpoint: "opc.tcp://server",
        controllerGeneration: 2,
        nodeId,
        operationId: "op-2",
        correlationId: "corr-2",
        outcome: "rejected",
      },
    ];
    const html = renderToStaticMarkup(<DiagnosticReportScreen diagnostics={diagnostics} loading={true} />);
    expect(html).toContain("Loading Diagnostic Report");
    expect(html).toContain("2 events");
    expect(html).toContain('role="region" aria-label="Diagnostic records table" tabindex="0"');
    expect(html).toContain('class="diagnostic-code">connection_lost');
    expect(html).toContain('class="diagnostic-outcome">rejected');
    expect(html).not.toContain("Export Diagnostic Report");
    expect(html).toContain("corr-2");
    expect(html).toContain(nodeId);
    expect(html).not.toContain("Timestamp");
  });
  it("exports only the sanitized diagnostic contract fields", () => {
    const diagnostics = [
      {
        actor: "user",
        endpoint: "opc.tcp://server",
        controllerGeneration: 1,
        operationId: "op",
        correlationId: "corr",
        outcome: "succeeded",
        password: "secret",
      },
    ] as unknown as DiagnosticReport;
    const html = renderToStaticMarkup(<DiagnosticReportScreen diagnostics={diagnostics} loading={false} />);
    expect(html).toContain("1 event · Sanitized records");
    expect(html).toContain("Export Diagnostic Report");
    expect(html).toContain('download="diagnostic-report.json"');
    const encoded = html.match(/href="data:application\/json;charset=utf-8,([^"]+)"/)?.[1];
    expect(encoded).toBeDefined();
    const report = JSON.parse(decodeURIComponent(encoded!)) as Record<string, unknown>[];
    expect(report[0]).toEqual({
      actor: "user",
      endpoint: "opc.tcp://server",
      controllerGeneration: 1,
      operationId: "op",
      correlationId: "corr",
      outcome: "succeeded",
    });
    expect(html).not.toContain("secret");
  });
  it("distinguishes loading from an empty report", () => {
    expect(renderToStaticMarkup(<DiagnosticReportScreen diagnostics={[]} loading={true} />)).not.toContain(
      "No diagnostic records yet",
    );
    const empty = renderToStaticMarkup(<DiagnosticReportScreen diagnostics={[]} loading={false} />);
    expect(empty).toContain("No diagnostic records yet");
    expect(empty).toContain("Operations and failures recorded during this runtime will appear here.");
    expect(empty).toContain("Export Diagnostic Report");
  });
});
