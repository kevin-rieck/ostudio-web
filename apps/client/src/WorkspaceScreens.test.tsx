import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "@ostudio/contracts";
import { ConnectionManager, ServerExplorer } from "./WorkspaceScreens.js";

const snapshot: Snapshot = {
  sequence: 1,
  buildVersion: "test",
  generatedAt: "2026-01-01T00:00:00Z",
  controller: { role: "controller", controllerGeneration: 1 },
  safety: { readOnly: true, safetyGeneration: 1 },
  connection: { state: "lost" },
  nodes: [],
  watchlist: [],
  inspections: {},
  trends: {},
};

function render(state: Snapshot["connection"]["state"], working = false) {
  return renderToStaticMarkup(
    <ConnectionManager
      snapshot={{ ...snapshot, connection: { state } }}
      connections={[
        { id: "one", name: "One", endpoint: "opc.tcp://plc:4840", securityMode: "None", securityPolicy: "None" },
      ]}
      storageMode="durable"
      working={working}
      onSelect={() => undefined}
      onConfigure={() => undefined}
      onSecret={() => undefined}
      onCreate={() => undefined}
      onEdit={() => undefined}
      onDelete={() => undefined}
      onConnect={() => undefined}
      onDisconnect={() => undefined}
      onControl={() => undefined}
      onDiscover={() => undefined}
      onUseEndpoint={() => undefined}
    />,
  );
}

describe("ConnectionManager recovery", () => {
  it("allows disconnecting a lost session but not during another operation", () => {
    expect(render("lost")).toContain('class="secondary">Disconnect active connection</button>');
    expect(render("lost", true)).toContain('class="secondary" disabled="">Disconnect active connection</button>');
    expect(render("connecting")).toContain('class="secondary" disabled="">Disconnect active connection</button>');
  });
});

describe("ServerExplorer search", () => {
  it("shows a truthful empty state and shared observer results", () => {
    const renderSearch = (results: NonNullable<Snapshot["search"]>["results"]) =>
      renderToStaticMarkup(
        <ServerExplorer
          searchOnly
          snapshot={{
            ...snapshot,
            controller: { role: "observer", controllerGeneration: 1 },
            connection: { state: "connected" },
            search: { results, coverage: "incomplete", requests: 1, budget: 10 },
          }}
          resynchronizing={false}
          working={false}
          browseNodeId="i=84"
          searchQuery=""
          onBrowseNodeId={() => undefined}
          onSearchQuery={() => undefined}
          onBrowse={async () => "success"}
          onSearch={() => undefined}
          onInspect={() => undefined}
          onAdd={() => undefined}
          onRemove={() => undefined}
          onControl={() => undefined}
          onCopyError={() => undefined}
        />,
      );
    const empty = renderSearch([]);
    expect(empty).not.toContain("No matches returned.");
    expect(empty).toContain("No results to display.");
    const shared = renderSearch([
      { nodeId: "ns=1;s=level", displayName: "Level", nodeClass: "Variable", score: 0, match: "display-exact" },
    ]);
    expect(shared).toContain("Level");
    expect(shared).toContain('class="search-result-select"');
    expect(shared).toContain("BrowseName");
    expect(shared).toContain("display exact");
    expect(shared).not.toContain("Add to Watchlist");
    expect(shared).not.toContain("No results to display.");
  });
});
