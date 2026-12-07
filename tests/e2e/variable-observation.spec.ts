import { expect, test } from "@playwright/test";
import {
  addOpcUaTestVariable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../packages/node-opcua-adapter/src/test-fixture.js";

const password = "correct horse battery staple";

async function ensureController(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("link", { name: "Connection Manager", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
  const controller = page.getByText(/(?:connected|disconnected|lost) · Controller · Read-Only Mode/);
  const recover = page.getByRole("button", { name: "Recover control", exact: true });
  const takeover = page.getByRole("button", { name: "Take over control", exact: true });
  await expect(controller.or(recover).or(takeover)).toBeVisible();
  if (await recover.isVisible()) await recover.click();
  else if (await takeover.isVisible()) await takeover.click();
  await expect(controller).toBeVisible();
}

async function establishDisconnectedController(page: import("@playwright/test").Page): Promise<void> {
  await ensureController(page);
  const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
  if ((await disconnect.isVisible()) && (await disconnect.isEnabled())) await disconnect.click();
  await expect(page.getByText(/disconnected · Controller · Read-Only Mode/)).toBeVisible();
}

async function boundedCleanup(action: Promise<unknown>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([action, new Promise<void>((resolve) => (timeout = setTimeout(resolve, 3_000)))]);
  } catch {
    // Preserve the test failure; cleanup is best-effort and bounded.
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function disconnectAndSignOut(page: import("@playwright/test").Page): Promise<void> {
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await signOut.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (!(await signOut.isVisible())) return;
  await ensureController(page);
  const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
  if ((await disconnect.isVisible()) && (await disconnect.isEnabled())) await disconnect.click();
  await signOut.click();
}

test("controller inspects and watches a Variable Node while observers follow, stale and resync", async ({
  page,
  browser,
}) => {
  const fixture = await createOpcUaTestServer();
  const variable = addOpcUaTestVariable(fixture, {
    browseName: "Temperature",
    nodeId: "ns=1;s=Temperature",
    initialValue: 21.5,
    engineeringRange: { low: 20, high: 30 },
    engineeringUnit: "°C",
  });
  addOpcUaTestVariable(fixture, {
    browseName: "AnyRank",
    nodeId: "ns=1;s=AnyRank",
    initialValue: 1,
    valueRank: -2,
  });
  addOpcUaTestVariable(fixture, {
    browseName: "ScalarOrOneDimension",
    nodeId: "ns=1;s=ScalarOrOneDimension",
    initialValue: [1, 2, 3],
    valueRank: -3,
  });
  addOpcUaTestVariable(fixture, {
    browseName: "RankOne",
    nodeId: "ns=1;s=RankOne",
    initialValue: [1, 2, 3],
    valueRank: 1,
    arrayDimensions: [3],
  });
  let observer: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    await fixture.server.start();
    await page.goto("/");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Admin password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await establishDisconnectedController(page);
    await page.getByLabel("Endpoint URL", { exact: true }).fill(fixture.endpointUrl);
    await page.getByRole("button", { name: "Discover advertised endpoints" }).click();
    await page.getByRole("button", { name: "Connect anonymously" }).click();
    await expect(page.getByText("SecurityPolicy None: OPC UA Server identity is unverified.")).toBeVisible();
    const objectAdd = await page.evaluate(async () => {
      const snapshot = await fetch("/api/v1/snapshot").then((response) => response.json());
      const response = await fetch(
        `/api/v1/watchlist/add?controllerGeneration=${snapshot.controller.controllerGeneration}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nodeId: "i=85" }),
        },
      );
      return response.status;
    });
    expect(objectAdd).toBe(400);
    const directAdd = await page.evaluate(async (nodeId) => {
      const snapshot = await fetch("/api/v1/snapshot").then((response) => response.json());
      const response = await fetch(
        `/api/v1/watchlist/add?controllerGeneration=${snapshot.controller.controllerGeneration}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nodeId }),
        },
      );
      return { status: response.status, snapshot: await response.json() };
    }, "ns=1;s=Temperature");
    expect(directAdd.status).toBe(200);
    expect(directAdd.snapshot.inspections["ns=1;s=Temperature"].liveValue.displayValue).toBe("21.5");
    const generation = directAdd.snapshot.controller.controllerGeneration;
    await page.evaluate(async (controllerGeneration) => {
      await fetch(`/api/v1/watchlist/remove?controllerGeneration=${controllerGeneration}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "ns=1;s=Temperature" }),
      });
    }, generation);
    await page.getByRole("link", { name: "Address Space", exact: true }).click();
    await page.waitForTimeout(1_100);
    await page.getByRole("button", { name: "Expand Root (i=84)" }).click();
    await page.waitForTimeout(1_100);
    await page.getByRole("button", { name: "Objects · Object", exact: true }).click();
    await page.getByRole("button", { name: "Temperature · Variable", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toBeVisible();
    const inspection = page.getByRole("region", { name: "Variable Node Inspection" });
    await expect(inspection.getByText("Node identifier ns=1;s=Temperature", { exact: true })).toBeVisible();
    await expect(page.getByText("21.5", { exact: true })).toBeVisible();
    await expect(page.getByText("Double", { exact: true })).toBeVisible();
    await expect(page.getByText("Good", { exact: true })).toBeVisible();
    await expect(page.getByText("Within range", { exact: true })).toBeVisible();
    await expect(page.getByText("-1", { exact: true })).toBeVisible();
    const variableMetadata = await page.evaluate(
      async (nodeIds) => {
        const readSnapshot = async () => fetch("/api/v1/snapshot").then((response) => response.json());
        const initial = await readSnapshot();
        const responses = [];
        for (const nodeId of nodeIds) {
          const response = await fetch(
            `/api/v1/variables/inspect?controllerGeneration=${initial.controller.controllerGeneration}`,
            { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId }) },
          );
          responses.push({ status: response.status, body: await response.json() });
        }
        const snapshot = await readSnapshot();
        return { metadata: nodeIds.map((nodeId) => snapshot.inspections[nodeId]?.metadata), responses };
      },
      ["ns=1;s=AnyRank", "ns=1;s=ScalarOrOneDimension", "ns=1;s=RankOne", "ns=1;s=Temperature"],
    );
    expect(variableMetadata.responses).toMatchObject([
      { status: 200 },
      { status: 200 },
      { status: 200 },
      { status: 200 },
    ]);
    expect(variableMetadata.metadata[0]).toMatchObject({ dataType: "Double", valueRank: -2 });
    expect(variableMetadata.metadata[1]).toMatchObject({ dataType: "Double", valueRank: -3 });
    expect(variableMetadata.metadata[2]).toMatchObject({ dataType: "Double", valueRank: 1, arrayDimensions: [3] });
    expect(variableMetadata.metadata[3]).toMatchObject({ range: { low: 20, high: 30 }, engineeringUnit: "°C" });

    await page.route("**/api/v1/watchlist/add**", (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          code: "watchlist_limit_reached",
          message: "The Watchlist limit has been reached.",
          correlationId: "cor-test",
        }),
      }),
    );
    await page.getByRole("button", { name: "Add to Watchlist" }).click();
    await expect(page.getByText("The Watchlist limit has been reached.", { exact: true })).toBeVisible();
    await page.unroute("**/api/v1/watchlist/add**");

    await inspection.getByRole("button", { name: "Add to Watchlist" }).click();
    await expect(inspection.getByRole("button", { name: "Remove from Watchlist" })).toBeEnabled();
    await expect(page.getByText(/connected · Controller/)).toBeVisible();
    observer = await browser.newContext();
    const other = await observer.newPage();
    await other.goto("/");
    await other.getByLabel("Username").fill("admin");
    await other.getByLabel("Admin password").fill(password);
    await other.getByRole("button", { name: "Sign in" }).click();
    await expect(other.getByText(/connected · Observer/)).toBeVisible();
    const observerWatchlist = other.getByRole("link", { name: "Watchlist", exact: true });
    await observerWatchlist.click();
    const observerRow = other.getByRole("row", { name: /Temperature/ });
    await expect(observerRow.getByRole("cell", { name: "21.5 °C", exact: true })).toBeVisible();
    await expect(observerRow.getByRole("button", { name: "Remove Temperature from Watchlist" })).toHaveCount(0);
    await observerRow.getByRole("button", { name: "Temperature", exact: true }).click();
    const observerInspection = other.getByRole("region", { name: "Variable Node Inspection" });
    await expect(observerInspection.getByText("21.5", { exact: true })).toBeVisible();
    await expect(observerInspection.getByRole("button", { name: /(?:Add to|Remove from) Watchlist/ })).toHaveCount(0);
    await observerWatchlist.click();

    await inspection.getByRole("link", { name: "Open Session Trend" }).click();
    const focusedTrend = page.getByRole("region", { name: "Temperature", exact: true });
    variable.setValue(23.75);
    await expect(focusedTrend.getByRole("cell", { name: "23.75", exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(observerRow.getByRole("cell", { name: "23.75 °C", exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole("link", { name: "Watchlist", exact: true }).click();
    await expect(page).toHaveURL(/#watchlist-heading$/);
    const watchlistRow = page.getByRole("row", { name: /Temperature/ });
    variable.setValue(41);
    await expect(watchlistRow.getByRole("cell", { name: "41 °C", exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(watchlistRow.getByRole("cell", { name: "Current", exact: true })).toBeVisible();
    await expect(page.getByRole("status", { name: "Session status" })).toContainText(/^connected\s*Read-Only Mode$/);
    await expect(other.getByRole("status", { name: "Session status" })).toContainText(/^connected\s*Read-Only Mode$/);

    let releaseSnapshot!: () => void;
    let snapshotCaptured!: () => void;
    const heldSnapshot = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    const snapshotStarted = new Promise<void>((resolve) => {
      snapshotCaptured = resolve;
    });
    await page.route(
      "**/api/v1/snapshot",
      async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        snapshotCaptured();
        await heldSnapshot;
        await route.fulfill({ response, body });
      },
      { times: 1 },
    );
    variable.setValue(42);
    await snapshotStarted;
    await page.context().setOffline(true);
    const resyncWarning = page.getByText(/Live Values are stale while OPC UA Studio resynchronizes/);
    const staleValue = watchlistRow.getByRole("cell", { name: "Stale Value", exact: true });
    await expect(resyncWarning).toBeVisible({ timeout: 15_000 });
    await expect(staleValue).toBeVisible();
    releaseSnapshot();
    await page.waitForTimeout(100);
    await expect(resyncWarning).toBeVisible();
    await expect(staleValue).toBeVisible();
    await page.context().setOffline(false);
    await expect(resyncWarning).toBeHidden({ timeout: 15_000 });
    await expect(watchlistRow.getByRole("cell", { name: "42 °C", exact: true })).toBeVisible();
    await expect(watchlistRow.getByRole("cell", { name: "Out of range", exact: true })).toBeVisible();
    await expect(watchlistRow.getByRole("cell", { name: "Current", exact: true })).toBeVisible();
    await expect(page.getByRole("status", { name: "Session status" })).toContainText(/^connected\s*Read-Only Mode$/);

    await watchlistRow.getByRole("button", { name: "Remove Temperature from Watchlist" }).click();
    await expect(page.getByText(/No watched Variable Nodes/)).toBeVisible();
    await page.getByRole("link", { name: "Connection Manager", exact: true }).click();
    await page.getByRole("button", { name: "Disconnect active connection" }).click();
  } finally {
    await page
      .context()
      .setOffline(false)
      .catch(() => undefined);
    if (observer) await boundedCleanup(observer.close());
    await boundedCleanup(disconnectAndSignOut(page));
    await boundedCleanup(disposeOpcUaTestServer(fixture));
  }
});
