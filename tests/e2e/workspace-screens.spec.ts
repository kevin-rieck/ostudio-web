import { expect, test } from "@playwright/test";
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
    await expect(page.getByText(/(?:connected|disconnected) · (?:Controller|Observer) · Read-Only Mode/)).toBeVisible();
    if (await control.isVisible()) await control.click();
    const disconnect = page.getByRole("button", { name: "Disconnect", exact: true });
    if ((await disconnect.isVisible()) && (await disconnect.isEnabled())) await disconnect.click();
    await page.getByRole("link", { name: "Connection Manager" }).click();
    const clearLost = page.getByRole("button", { name: "Disconnect active connection" });
    if ((await clearLost.isVisible()) && (await clearLost.isEnabled())) await clearLost.click();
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
    await expect(configured.getByLabel("Server certificate SHA-256 pin")).toHaveValue(/^sha256:[0-9a-f]{64}$/);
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
    await expect(savedList.getByText("None / None")).toBeVisible();
    await expect(savedList.getByText("Anonymous")).toBeVisible();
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
    await expect(
      page.getByRole("region", { name: "Watchlist" }).getByRole("button", { name: /WorkspaceTemperature.*23/ }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Address Space Search" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Browse", exact: true })).toHaveCount(0);
    await page.getByLabel("Address Space Search").fill("WorkspaceTemperature");
    await page.getByLabel("Address Space Search").press("Enter");
    await expect(page.getByText(/coverage (complete|incomplete)/)).toBeVisible();
    const searchResult = page
      .getByRole("heading", { name: "Search results" })
      .locator("..")
      .getByRole("button", { name: "WorkspaceTemperature · Variable" });
    await expect(searchResult).toBeVisible();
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
    await searchResult.click();
    expect((await inspectionResponse).status()).toBe(200);
    await page.getByRole("link", { name: "Address Space", exact: true }).click();
    await expect(page.getByRole("button", { name: "Collapse Objects" })).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Search results" })).toHaveCount(0);
    await expect(page.getByText(/result\(s\); coverage/)).toHaveCount(0);
    await expect(page.getByText(`Browsing ${objectsNodeId} · Good`, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Variable Node Inspection" }).getByText("ns=1;s=WorkspaceTemperature"),
    ).toBeVisible();
    await page.waitForTimeout(1100);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByText("Browsing i=84 · Good", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Objects · Object" })).toBeVisible();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByRole("link", { name: "Connection Manager" }).click();
    const headerSearch = page.getByLabel("Search Address Space from header");
    await headerSearch.fill("WorkspaceTemperature");
    await headerSearch.press("Enter");
    await expect(page.getByRole("heading", { name: "Address Space Search" })).toBeVisible();
    await expect(page.getByText(/result\(s\); coverage/)).toBeVisible();
    await page.getByRole("link", { name: "Address Space" }).click();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Search results" })).toHaveCount(0);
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
    await expect(page.locator(".explorer-status [role=status]")).not.toContainText("Loading");
    await screenshot("address-space-desktop");
    await page.getByRole("link", { name: "Search", exact: true }).click();
    const searchPanel = page.getByRole("region", { name: "Search query and results" });
    const searchBox = (await searchPanel.boundingBox())!;
    expect(searchBox.width).toBeGreaterThan(treeBox.width);
    expect((await inspection.boundingBox())!.y).toBeCloseTo(searchBox.y, 0);
    await expect(page.locator(".explorer-status [role=status]")).not.toContainText("Loading");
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
    const diagnosticTable = page.getByRole("region", { name: "Diagnostic records table" });
    await diagnosticTable.focus();
    await expect(diagnosticTable).toBeFocused();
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
