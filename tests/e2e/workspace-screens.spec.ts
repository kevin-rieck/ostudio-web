import { expect, test, type Page } from "@playwright/test";
import type { AddressSpaceReference, BrowseResult, DiagnosticReport, Snapshot } from "@ostudio/contracts";
import {
  addOpcUaTestVariable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../packages/node-opcua-adapter/src/test-fixture.js";

test("Connection Manager and Server Explorer use the running server", async ({ page, browserName }, testInfo) => {
  const screenshot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
  const fixture = await createOpcUaTestServer();
  let browseRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/address-space/browse") browseRequests += 1;
  });
  const connectionName = `Workspace test ${browserName} ${Date.now()}`;
  try {
    const temperature = addOpcUaTestVariable(fixture, {
      browseName: "WorkspaceTemperature",
      nodeId: "ns=1;s=WorkspaceTemperature",
      initialValue: 23,
    });
    await fixture.server.start();
    await page.goto("/");
    await page.getByLabel("Admin password").fill("correct horse battery staple");
    await page.getByRole("button", { name: "Sign in" }).click();
    const control = page.getByRole("button", { name: /Take over control|Recover control/ });
    await expect(
      page.getByText(/(?:connected|disconnected|lost) · (?:Controller|Observer) · Read-Only Mode/),
    ).toBeVisible();
    if (await control.isVisible()) await control.click();
    const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
    if ((await disconnect.isVisible()) && (await disconnect.isEnabled())) await disconnect.click();
    await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
    const discovery = page.getByRole("region", { name: "Endpoint Discovery" });
    await discovery.getByLabel("Endpoint URL").fill(fixture.endpointUrl);
    await discovery.getByRole("button", { name: "Discover advertised endpoints" }).click();
    const advertised = page.getByRole("region", { name: "Advertised endpoints" });
    await expect(advertised.getByRole("heading", { name: "Advertised endpoints" })).toBeVisible();
    await advertised
      .getByRole("listitem")
      .filter({ hasText: "SignAndEncrypt · Basic256Sha256" })
      .getByRole("button", { name: "Configure Saved Connection" })
      .click();
    const configured = page.getByRole("dialog", { name: "Create Connection" });
    await expect(configured.getByLabel("Endpoint URL")).toHaveValue(fixture.endpointUrl);
    await expect(configured.getByLabel("Security mode")).toHaveValue("SignAndEncrypt");
    await expect(configured.getByText("Trusted server certificate: not accepted")).toBeVisible();
    await configured.getByRole("button", { name: "Review OPC UA Server identity" }).click();
    await expect(configured.getByText(/Discovered SHA-256 fingerprint: sha256:[0-9a-f]{64}/)).toBeVisible();
    await expect(configured.getByRole("button", { name: "Save Connection" })).toBeDisabled();
    await configured.getByRole("button", { name: "Cancel" }).click();
    await discovery.getByLabel("Endpoint URL").fill("opc.tcp://another-server:4840");
    await expect(page.getByRole("button", { name: "Configure Saved Connection" })).toHaveCount(0);
    await expect(discovery.getByRole("button", { name: "Connect anonymously" })).toBeDisabled();
    await page.getByRole("button", { name: "Create Connection" }).click();
    const dialog = page.getByRole("dialog", { name: "Create Connection" });
    await dialog.getByLabel("Saved Connection name").fill(connectionName);
    await dialog.getByLabel("Endpoint URL").fill(fixture.endpointUrl);
    await dialog.getByRole("button", { name: "Save Connection" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: connectionName })).toBeVisible();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit Saved Connection" });
    await edit.getByLabel("Saved Connection name").fill(`${connectionName} edited`);
    await edit.getByRole("button", { name: "Save Saved Connection" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByRole("heading", { name: `${connectionName} edited` })).toBeVisible();
    const savedList = page.getByRole("region", { name: "Reconnect details" });
    const details = page.getByRole("region", { name: "Connection details" });
    await expect(savedList).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 1024 });
    const listBox = (await savedList.boundingBox())!;
    const discoveryBox = (await discovery.boundingBox())!;
    const detailBox = (await details.boundingBox())!;
    expect(listBox.width).toBeCloseTo(discoveryBox.width, 0);
    expect(discoveryBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height);
    expect(detailBox.y).toBeGreaterThanOrEqual(discoveryBox.y + discoveryBox.height);
    expect((await discovery.getByLabel("Endpoint URL").boundingBox())!.y).toBeCloseTo(
      (await discovery.getByRole("button", { name: "Discover advertised endpoints" }).boundingBox())!.y,
      -1,
    );
    await expect(details.getByRole("button", { name: "Reconnect" })).toBeVisible();
    const savedRow = savedList.getByRole("listitem").filter({ hasText: `${connectionName} edited` });
    await expect(savedRow.getByText("None / None")).toBeVisible();
    await expect(savedRow.getByText("Anonymous")).toBeVisible();
    await page.getByRole("button", { name: "Discover endpoints" }).click();
    await expect(page.getByRole("heading", { name: "Discovered endpoints" })).toBeVisible();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect(page.getByRole("button", { name: "Discover endpoints" })).toBeEnabled();
    await screenshot("manager-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot("manager-mobile");
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByText("connected · Controller · Read-Only Mode", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Address Space" }).click();
    await expect(page.getByRole("heading", { name: "Address Space", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Search results" })).toHaveCount(0);
    expect(browseRequests).toBe(0);
    const root = page.getByRole("button", { name: "Expand Root (i=84)" });
    await root.focus();
    await expect(root).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Browsing i=84/)).toBeVisible();
    await expect(page.getByText("No matches returned.")).toHaveCount(0);
    let objectsNodeId = "";
    await page.route(
      "**/api/v1/address-space/browse**",
      (route) => {
        objectsNodeId = route.request().postDataJSON().nodeId as string;
        return route.fulfill({
          status: 429,
          json: {
            code: "browse_budget_exhausted",
            message: "Rate-Limited Browsing is available again shortly.",
            correlationId: "test",
          },
        });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Objects · Object" }).click();
    await expect(page.getByRole("alert")).toHaveText("Rate-Limited Browsing is available again shortly.");
    await expect(page.getByText(/Browsing i=84/)).toBeVisible();
    await page.waitForTimeout(1100);
    expect(browseRequests).toBe(2);
    expect(objectsNodeId).toBeTruthy();
    await page.getByRole("button", { name: `Retry browse ${objectsNodeId}`, exact: true }).click();
    await expect(page.getByText(`Browsing ${objectsNodeId} · Good`, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Collapse Objects" })).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Collapse Objects" }).click();
    await expect(page.getByRole("button", { name: /WorkspaceTemperature · Variable/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Expand Objects" }).click();
    await page.getByRole("button", { name: /WorkspaceTemperature · Variable/ }).click();
    await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toBeVisible();
    await expect(page.getByText("23", { exact: true })).toBeVisible();
    await expect(page.getByText(`Browsing ${objectsNodeId} · Good`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add to Watchlist" }).click();
    await expect(page.getByRole("button", { name: "Remove from Watchlist", exact: true })).toBeEnabled();
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Address Space Search" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Browse", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toHaveCount(0);
    const searchInput = page.getByRole("textbox", { name: /Address Space/ });
    await expect(searchInput).toHaveCount(1);
    const browseRequestsBeforeSearch = browseRequests;
    await searchInput.fill("WorkspaceTemperature");
    await searchInput.press("Enter");
    await expect(page.getByText(/coverage (complete|incomplete)/)).toBeVisible();
    const searchResult = page
      .getByRole("heading", { name: "Search results" })
      .locator("..")
      .getByRole("button", { name: "WorkspaceTemperature · Variable" });
    await expect(searchResult).toBeVisible();
    await expect(searchResult).toHaveAttribute("aria-pressed", "true");
    await expect(searchResult.locator("..").getByText("BrowseName")).toBeVisible();
    await expect(searchResult.locator("..").getByText("In Watchlist")).toBeDisabled();
    const inspectionResponse = page.waitForResponse((response) => {
      const request = response.request();
      return (
        new URL(response.url()).pathname === "/api/v1/variables/inspect" &&
        request.method() === "POST" &&
        request.postDataJSON().nodeId === "ns=1;s=WorkspaceTemperature"
      );
    });
    await searchResult.press("Enter");
    await expect(page).toHaveURL(/#address-space$/);
    expect((await inspectionResponse).status()).toBe(200);
    expect(browseRequests).toBe(browseRequestsBeforeSearch);
    await expect(page.getByRole("button", { name: "Collapse Objects" })).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Search results" })).toHaveCount(0);
    await expect(page.getByText(/result\(s\); coverage/)).toHaveCount(0);
    await expect(page.getByText(`Browsing ${objectsNodeId} · Good`, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Variable Node Inspection" }).getByText("ns=1;s=WorkspaceTemperature"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByText("Browsing i=84 · Good", { exact: true })).toBeVisible();
    expect(browseRequests).toBe(browseRequestsBeforeSearch);
    await expect(page.getByRole("button", { name: "Objects · Object" })).toBeVisible();
    await page.setViewportSize({ width: 1600, height: 1000 });
    const treePanel = page.getByRole("region", { name: "Address Space tree" });
    const inspection = page.getByRole("region", { name: "Variable Node Inspection" });
    const treeBox = (await treePanel.boundingBox())!;
    const inspectionBox = (await inspection.boundingBox())!;
    expect(treeBox.width).toBeCloseTo(360, 0);
    expect(inspectionBox.y).toBeCloseTo(treeBox.y, 0);
    const metadataBox = (await inspection.getByRole("region", { name: "Technical metadata" }).boundingBox())!;
    const timestampsBox = (await inspection.getByRole("region", { name: "Timestamps" }).boundingBox())!;
    expect(timestampsBox.x).toBeGreaterThan(metadataBox.x);
    expect(timestampsBox.y).toBeCloseTo(metadataBox.y, 0);
    await expect(page.locator(".explorer-status")).not.toContainText("Loading");
    await screenshot("address-space-desktop");
    await page.getByRole("link", { name: "Search", exact: true }).click();
    const searchPanel = page.getByRole("region", { name: "Search query and results" });
    const searchBox = (await searchPanel.boundingBox())!;
    expect(searchBox.width).toBeGreaterThan(treeBox.width);
    await expect(inspection).toHaveCount(0);
    await expect(searchInput).toHaveValue("WorkspaceTemperature");
    await expect(searchResult).toBeVisible();
    await expect(searchPanel.getByText(/result\(s\); coverage/)).toBeVisible();
    await expect(page.locator(".explorer-status")).not.toContainText("Loading");
    await screenshot("search-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot("search-mobile");
    await page.getByRole("link", { name: "Address Space", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot("address-space-mobile");
    await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Watchlist" }).click();
    await expect(page.getByRole("heading", { name: "Watched Variable Nodes" })).toBeVisible();
    await expect(page.getByText("Showing 1 watched Variable Nodes")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1600, height: 1000 });
    const row = page.getByRole("row").filter({ hasText: "WorkspaceTemperature" });
    temperature.setValue(28);
    await expect(row.getByRole("cell", { name: "28", exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "Remove WorkspaceTemperature from Watchlist" })).toBeEnabled();
    await screenshot("watchlist-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot("watchlist-mobile");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await row.getByRole("button", { name: "WorkspaceTemperature", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toBeVisible();
    await page.getByRole("link", { name: "Open Session Trend" }).click();
    await expect(page.getByRole("heading", { name: "Observed Variable Nodes", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "28", exact: true })).toBeVisible();
    const trendChoice = page.getByRole("button", { name: /WorkspaceTemperature.*ns=1;s=WorkspaceTemperature/ });
    await trendChoice.focus();
    await page.keyboard.press("Enter");
    await expect(trendChoice).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("heading", { name: "Observed Variable Nodes" }).click();
    expect((await page.getByRole("region", { name: "Observed Variable Nodes" }).boundingBox())!.height).toBeGreaterThan(
      700,
    );
    await screenshot("trend-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot("trend-mobile");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByRole("link", { name: "Diagnostic Logs", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Session event console" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Export Diagnostic Report" })).toBeVisible();
    await screenshot("diagnostics-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await screenshot("diagnostics-mobile");
    await page.setViewportSize({ width: 1280, height: 1024 });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export Diagnostic Report" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("diagnostic-report.json");
    expect(await download.failure()).toBeNull();
    await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Watchlist" }).click();
    await row.getByRole("button", { name: "Remove WorkspaceTemperature from Watchlist" }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole("link", { name: "Connection Manager" }).click();
    await page.getByRole("button", { name: "Disconnect active connection" }).click();
    page.once("dialog", (confirmation) => void confirmation.accept());
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("heading", { name: `${connectionName} edited` })).toHaveCount(0);
    await expect(
      page.getByRole("list", { name: "Saved Connections" }).getByText(`${connectionName} edited`),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  } finally {
    const signOut = page.getByRole("button", { name: "Sign out", exact: true });
    if (await signOut.isVisible().catch(() => false)) {
      await page
        .getByRole("link", { name: "Connection Manager" })
        .click({ timeout: 2_000 })
        .catch(() => undefined);
      const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
      if ((await disconnect.isVisible()) && (await disconnect.isEnabled().catch(() => false)))
        await disconnect.click({ timeout: 2_000 }).catch(() => undefined);
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        disposeOpcUaTestServer(fixture),
        new Promise<void>((resolve) => (timeout = setTimeout(resolve, 3_000))),
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
});

const endpoint = "opc.tcp://fixture:4840";
const rootId = "i=84";

function connectedSnapshot(): Snapshot {
  return {
    sequence: 1,
    buildVersion: "test",
    generatedAt: "2026-01-01T00:00:00Z",
    controller: { role: "controller", controllerGeneration: 1 },
    safety: { readOnly: true, safetyGeneration: 1 },
    connection: { state: "connected", endpoint, connectionGeneration: 1 },
    nodes: [],
    watchlist: [],
    inspections: {},
    trends: {},
  };
}

function reference(
  name: string,
  nodeClass: AddressSpaceReference["nodeClass"] = "Object",
  nodeId = `ns=1;s=${name}`,
): AddressSpaceReference {
  return {
    nodeId,
    browseName: { name, namespaceIndex: 1 },
    displayName: { text: name },
    nodeClass,
    isForward: true,
  };
}

function branch(nodeId: string, references: AddressSpaceReference[]): BrowseResult {
  return { nodeId, references, status: { name: "Good", value: 0 }, requests: 1, truncated: false };
}

async function mockWorkspace(page: Page, readSnapshot: () => Snapshot) {
  await page.addInitScript(() => {
    class FixtureEventSource {
      onopen?: () => void;
      onmessage?: (event: { data: string }) => void;
      static current?: FixtureEventSource;
      constructor() {
        FixtureEventSource.current = this;
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {
        if (FixtureEventSource.current === this) FixtureEventSource.current = undefined;
      }
    }
    window.EventSource = FixtureEventSource as unknown as typeof EventSource;
    Object.assign(window, {
      emitWorkspaceEvent: () =>
        FixtureEventSource.current?.onmessage?.({ data: JSON.stringify({ type: "changed", payload: {} }) }),
      workspaceStreamOpen: () => Boolean(FixtureEventSource.current),
    });
  });
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { authenticated: true, insecureDevelopment: false } }),
  );
  await page.route("**/api/v1/controller/attach", (route) => route.fulfill({ json: readSnapshot().controller }));
  await page.route("**/api/v1/controller/renew?*", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/snapshot", (route) => route.fulfill({ json: readSnapshot() }));
  await page.route("**/api/v1/diagnostics", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/opcua/mounted-credentials", (route) =>
    route.fulfill({ json: { certificates: [], keys: [] } }),
  );
  await page.route("**/api/v1/saved-connections", (route) =>
    route.fulfill({ json: { mode: "ephemeral", savedConnections: [] } }),
  );
}

function emitWorkspaceEvent(page: Page) {
  return page.evaluate(() => (window as unknown as { emitWorkspaceEvent(): void }).emitWorkspaceEvent());
}

async function mockBrowse(page: Page, readBranch: (nodeId: string) => BrowseResult) {
  const requests: string[] = [];
  await page.route("**/api/v1/address-space/browse?*", (route) => {
    const { nodeId } = route.request().postDataJSON() as { nodeId: string };
    requests.push(nodeId);
    return route.fulfill({ json: readBranch(nodeId) });
  });
  return requests;
}

test("Search-first browsing returns to Root, reuses cached branches, and retains them at the session cap", async ({
  page,
}) => {
  const pump = reference("Pump");
  const level = reference("Level", "Variable");
  const folder = reference("Sensors");
  let snapshot = connectedSnapshot();
  snapshot.search = {
    results: [pump, level].map((node) => ({
      nodeId: node.nodeId,
      displayName: node.displayName.text,
      nodeClass: node.nodeClass as "Object" | "Variable",
      match: "display-exact",
      score: 0,
    })),
    coverage: "incomplete",
    requests: 1,
    budget: 10,
  };
  await mockWorkspace(page, () => snapshot);
  const browseRequests = await mockBrowse(page, (nodeId) => {
    if (nodeId === rootId) {
      const browsed = branch(rootId, [pump]);
      snapshot = { ...snapshot, browsed };
      return browsed;
    }
    if (nodeId === pump.nodeId) return branch(pump.nodeId, [level, folder]);
    return { ...branch(nodeId, []), requests: 0, truncated: true };
  });
  await page.route("**/api/v1/variables/inspect?*", (route) => {
    snapshot = {
      ...snapshot,
      inspections: {
        [level.nodeId]: {
          nodeId: level.nodeId,
          stale: false,
          outOfRange: false,
          liveValue: { displayValue: "42", status: "Good", stale: false },
        },
      },
    };
    return route.fulfill({ json: snapshot });
  });
  const tree = page.getByRole("region", { name: "Address Space tree" });
  const pumpChoice = page.getByRole("button", { name: "Pump · Object" });
  const rootStatus = tree.getByText("Browsing i=84 · Good", { exact: true });
  const pumpStatus = tree.getByText(`Browsing ${pump.nodeId} · Good`, { exact: true });

  await page.goto("/#search");
  await pumpChoice.click();
  await expect(pumpStatus).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(rootStatus).toBeVisible();
  expect(browseRequests).toEqual([pump.nodeId, rootId]);

  await page.getByRole("link", { name: "Search", exact: true }).click();
  await pumpChoice.click();
  await expect(pumpStatus).toBeVisible();
  await page.getByRole("button", { name: "Return to Root", exact: true }).click();
  await expect(rootStatus).toBeVisible();
  await pumpChoice.click();
  await expect(pumpStatus).toBeVisible();
  expect(browseRequests).toEqual([pump.nodeId, rootId]);

  await page.getByRole("button", { name: "Sensors · Object" }).click();
  await expect(tree.getByText(/Troubleshooting Session browse limit has been reached/)).toBeVisible();
  await expect(tree.getByRole("button", { name: /Retry browse/ })).toHaveCount(0);
  await expect(pumpStatus).toBeVisible();
  await expect(tree.getByText("No references returned.")).toHaveCount(0);
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Level · Variable" }).click();
  const inspection = page.getByRole("region", { name: "Variable Node Inspection" });
  await expect(inspection.getByText("42", { exact: true })).toBeVisible();
  expect(browseRequests).toEqual([pump.nodeId, rootId, folder.nodeId]);

  snapshot = { ...snapshot, sequence: 2, connection: { ...snapshot.connection, identityStatus: "unverified" } };
  await emitWorkspaceEvent(page);
  await expect(page.getByText(/OPC UA Server identity is unverified/)).toBeVisible();
  await expect(pumpStatus).toBeVisible();
  await expect(inspection.getByText("42", { exact: true })).toBeVisible();

  snapshot = {
    ...connectedSnapshot(),
    sequence: 3,
    connection: { state: "connected", endpoint, connectionGeneration: 2 },
  };
  await emitWorkspaceEvent(page);
  await expect(tree.getByRole("button", { name: "Expand Root (i=84)" })).toBeVisible();
  await expect(pumpChoice).toHaveCount(0);
  await expect(page.getByText("No node selected", { exact: true })).toBeVisible();
});

test("Address Space caps total visible rows without suppressing ordinary shared references", async ({ page }) => {
  const groups = [reference("Branch A"), reference("Branch B"), reference("Branch C")];
  const shared = reference("Shared pressure", "Variable");
  const snapshot: Snapshot = {
    ...connectedSnapshot(),
    connection: { state: "connected", endpoint },
    browsed: branch(rootId, groups),
  };
  await mockWorkspace(page, () => snapshot);
  await mockBrowse(page, (nodeId) => {
    const name = groups.find((group) => group.nodeId === nodeId)!.displayName.text;
    return branch(nodeId, [
      shared,
      ...(name === "Branch A" ? [reference("Back to root", "Object", rootId)] : []),
      ...Array.from({ length: 169 }, (_, index) => reference(`${name} ${index}`, "Variable")),
    ]);
  });
  await page.goto("/#address-space");
  for (const name of ["Branch A", "Branch B", "Branch C"]) {
    await page.getByRole("button", { name: `Expand ${name}`, exact: true }).click();
  }
  const tree = page.getByRole("region", { name: "Address Space tree" });
  await expect(tree.getByRole("button", { name: "Shared pressure · Variable" })).toHaveCount(3);
  await expect(tree.getByRole("button", { name: "Branch A · Object" })).toHaveCount(1);
  await expect(tree.locator(".tree-row")).toHaveCount(500);
  const notice = tree.getByText(/Address Space tree truncated/);
  await expect(notice).toBeVisible();
  await tree.getByRole("button", { name: "Collapse Branch A", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(tree.getByRole("button", { name: "Branch C 168 · Variable", exact: true })).toBeVisible();
});

test("protected refresh distinguishes expiry from temporary errors and sign-out errors appear globally", async ({
  page,
}) => {
  await mockWorkspace(page, connectedSnapshot);
  let refreshStatus = 200;
  let report: DiagnosticReport = [
    {
      actor: "Prior session",
      endpoint,
      controllerGeneration: 1,
      operationId: "one",
      correlationId: "one",
      outcome: "succeeded",
    },
  ];
  await page.route("**/api/v1/diagnostics", (route) => route.fulfill({ status: refreshStatus, json: report }));
  await page.route("**/api/v1/auth/login", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/auth/logout", (route) =>
    route.fulfill({
      status: 503,
      json: { code: "internal_error", message: "Sign-out is unavailable.", correlationId: "test" },
    }),
  );
  await page.route("**/api/v1/saved-connections", (route) =>
    route.fulfill({
      json: {
        mode: "ephemeral",
        savedConnections: [
          {
            id: "test",
            name: "Test Connection",
            endpoint,
            username: "test",
            securityMode: "None",
            securityPolicy: "None",
          },
        ],
      },
    }),
  );
  await page.goto("/#diagnostic-report");
  await expect(page.getByRole("cell", { name: "Prior session" })).toBeVisible();
  const diagnosticTable = page.getByRole("region", { name: "Diagnostic records table" });
  await diagnosticTable.focus();
  await expect(diagnosticTable).toBeFocused();
  for (const tab of ["Session Trend", "Diagnostic Logs"]) {
    await page.getByRole("link", { name: tab, exact: true }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("alert")).toHaveText("Sign-out is unavailable.");
  }

  refreshStatus = 500;
  await emitWorkspaceEvent(page);
  const staleNotice = page.getByText(/Live Values are stale while OPC UA Studio resynchronizes/);
  await expect(staleNotice).toBeVisible();
  await expect(page.getByRole("cell", { name: "Prior session" })).toBeVisible();
  refreshStatus = 200;
  await expect(staleNotice).toBeHidden();

  await page.getByRole("link", { name: "Connection Manager" }).click();
  const secret = page.getByLabel("Password (never saved)");
  await secret.fill("fixture only");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Saved Connection" });
  await expect(dialog).toBeVisible();
  refreshStatus = 401;
  await emitWorkspaceEvent(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as { workspaceStreamOpen(): boolean }).workspaceStreamOpen()),
  ).toBe(false);
  await expect(page.getByRole("alert")).toHaveText("Your session has ended. Sign in again.");

  refreshStatus = 200;
  report = [];
  await page.getByLabel("Admin password").fill("fixture only");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(secret).toHaveValue("");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("link", { name: "Diagnostic Logs", exact: true }).click();
  await expect(page.getByRole("cell", { name: "Prior session" })).toHaveCount(0);
  await expect(page.getByText("No diagnostic records yet.")).toBeVisible();
});
