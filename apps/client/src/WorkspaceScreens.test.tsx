import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "@ostudio/contracts";
import { ConnectionManager, EndpointDiscovery, ServerExplorer } from "./WorkspaceScreens.js";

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

function render(state: Snapshot["connection"]["state"], working = false, empty = false, observer = false) {
  return renderToStaticMarkup(
    <ConnectionManager
      snapshot={{
        ...snapshot,
        connection: { state },
        controller: { role: observer ? "observer" : "controller", controllerGeneration: 1 },
      }}
      connections={
        empty
          ? []
          : [{ id: "one", name: "One", endpoint: "opc.tcp://plc:4840", securityMode: "None", securityPolicy: "None" }]
      }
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
  it("allows disconnecting a connected or lost session but not during another operation", () => {
    expect(render("connected")).toContain('class="secondary">Disconnect active connection</button>');
    expect(render("lost")).toContain('class="secondary">Disconnect active connection</button>');
    expect(render("lost", true)).toContain('class="secondary" disabled="">Disconnect active connection</button>');
    expect(render("connecting")).toContain('class="secondary" disabled="">Disconnect active connection</button>');
  });

  it("guides empty controllers and observers to actions they can take", () => {
    expect(render("disconnected", false, true)).toContain("Create a Connection above, or discover a server below");
    const observer = render("disconnected", false, true, true);
    expect(observer).toContain("Take control to create a Connection or discover a server.");
    expect(observer).toContain("Take over control</button>");
    expect(observer).not.toContain("Disconnect active connection");
    expect(observer).not.toContain("+ Create Connection");
  });

  it("keeps anonymous connection unavailable until an eligible endpoint is discovered", () => {
    const discovery = renderToStaticMarkup(
      <EndpointDiscovery
        endpointUrl="opc.tcp://plc:4840"
        working={false}
        canConnect={false}
        onChange={() => undefined}
        onDiscover={() => undefined}
        onConnect={() => undefined}
      />,
    );
    expect(discovery).toContain('class="secondary" disabled="">Connect anonymously</button>');
    expect(discovery).toContain("advertised security options");
  });
});

describe("ServerExplorer search", () => {
  it("shows shared observer results without an inspection panel", () => {
    const renderSearch = (
      results: NonNullable<Snapshot["search"]>["results"],
      selectedNodeId?: string,
      state: Snapshot["connection"]["state"] = "connected",
    ) =>
      renderToStaticMarkup(
        <ServerExplorer
          searchOnly
          selectedNodeId={selectedNodeId}
          snapshot={{
            ...snapshot,
            controller: { role: "observer", controllerGeneration: 1 },
            connection: { state },
            search: { results, coverage: "incomplete", requests: 1, budget: 10 },
          }}
          resynchronizing={false}
          working={false}
          searchQuery=""
          onSearchQuery={() => undefined}
          onBrowse={async () => undefined}
          onSearch={() => undefined}
          onInspect={() => undefined}
          onAdd={() => undefined}
          onRemove={() => undefined}
          onCopyError={() => undefined}
        />,
      );
    const empty = renderSearch([]);
    expect(empty).not.toContain("No matches returned.");
    expect(empty).toContain("No results to display.");
    expect(empty).not.toContain("Variable Node Inspection");
    const shared = renderSearch(
      [
        { nodeId: "ns=1;s=level", displayName: "Level", nodeClass: "Variable", score: 0, match: "display-exact" },
        {
          nodeId: "ns=1;s=pump",
          displayName: "Pump",
          nodeClass: "Object",
          score: 0,
          match: "display-exact",
          explicitBrowse: true,
        },
        { nodeId: "ns=1;s=start", displayName: "Start", nodeClass: "Method", score: 0, match: "display-exact" },
      ],
      "ns=1;s=level",
    );
    expect(shared).toContain('class="search-result selected"');
    expect(shared).toContain('aria-label="Level · Variable" aria-pressed="true">');
    expect(shared).toContain('aria-label="Pump · Object" disabled="">');
    expect(shared).toContain('aria-label="Start · Method" disabled="">');
    expect(shared).toContain('data-source="metadata">Search metadata');
    expect(shared).toContain('data-source="browsed">Browsed');
    expect(shared).toContain('class="search-result-select"');
    expect(shared).toContain("BrowseName");
    expect(shared).toContain("display exact");
    expect(shared).not.toContain("Add to Watchlist");
    expect(shared).not.toContain("No results to display.");
    expect(shared).not.toContain("Variable Node Inspection");
    expect(renderSearch([], "ns=1;s=level", "lost")).not.toContain("Variable Node Inspection");
  });
});

describe("ServerExplorer Address Space", () => {
  it("offers the root without exposing retained search results", () => {
    const renderTree = (observer: boolean) =>
      renderToStaticMarkup(
        <ServerExplorer
          snapshot={{
            ...snapshot,
            connection: { state: "connected" },
            controller: { role: observer ? "observer" : "controller", controllerGeneration: 1 },
            search: {
              results: [{ nodeId: "i=85", displayName: "Objects", score: 0, match: "display-exact" }],
              coverage: "incomplete",
              requests: 1,
              budget: 10,
            },
          }}
          resynchronizing={false}
          working={false}
          searchQuery="Objects"
          onSearchQuery={() => undefined}
          onBrowse={async () => undefined}
          onSearch={() => undefined}
          onInspect={() => undefined}
          onAdd={() => undefined}
          onRemove={() => undefined}
          onCopyError={() => undefined}
        />,
      );
    const controller = renderTree(false);
    expect(controller).toContain('aria-label="Expand Root (i=84)" aria-expanded="false"');
    expect(controller).not.toContain("<input");
    expect(controller).not.toContain("Search results");
    expect(controller).not.toContain("result(s); coverage");
    const observer = renderTree(true);
    expect(observer).toContain('aria-label="Expand Root (i=84)" aria-expanded="false" disabled=""');
    expect(observer).toContain("Address Space nodes will appear when the Controller browses.");
  });

  it("uses a distinct SVG for every node class", () => {
    const nodeClasses = [
      "Object",
      "Variable",
      "Method",
      "View",
      "DataType",
      "ReferenceType",
      "ObjectType",
      "VariableType",
      "Unspecified",
    ] as const;
    const html = renderToStaticMarkup(
      <ServerExplorer
        snapshot={{
          ...snapshot,
          connection: { state: "connected" },
          browsed: {
            nodeId: "i=84",
            status: { name: "Good", value: 0 },
            requests: 1,
            truncated: false,
            references: nodeClasses.map((nodeClass) => ({
              nodeId: `ns=1;s=${nodeClass}`,
              browseName: { namespaceIndex: 1, name: nodeClass },
              displayName: { text: nodeClass },
              nodeClass,
              isForward: true,
            })),
          },
        }}
        resynchronizing={false}
        working={false}
        searchQuery=""
        onSearchQuery={() => undefined}
        onBrowse={async () => undefined}
        onSearch={() => undefined}
        onInspect={() => undefined}
        onAdd={() => undefined}
        onRemove={() => undefined}
        onCopyError={() => undefined}
      />,
    );
    const icons = new Map(
      [...html.matchAll(/<svg class="node-class-icon" data-node-class="([^"]+)"[^>]*>(.*?)<\/svg>/g)].map((match) => [
        match[1]!,
        match[2]!,
      ]),
    );
    expect([...icons.keys()].sort()).toEqual([...nodeClasses].sort());
    expect(new Set(icons.values()).size).toBe(nodeClasses.length);
    for (const nodeClass of nodeClasses) expect(html).toContain(`data-node-info="${nodeClass}"`);
    expect(html).not.toContain("<span>·");
  });
});
