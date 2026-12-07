import { expect, test } from "@playwright/test";
import type { SavedConnection, SavedConnectionRequest } from "@ostudio/contracts";

test("Connection Manager navigation and Saved Connection form use real state without saving passwords", async ({
  page,
}, testInfo) => {
  const savedConnections: SavedConnection[] = [];
  const requests: SavedConnectionRequest[] = [];
  const reconnectRequests: { id: string; userSecret?: string }[] = [];
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const certificateReference = `cert-${"b".repeat(64)}`;
  const keyReference = `key-${"c".repeat(64)}`;
  let reviewedId: string | undefined;
  const currentSnapshot = {
    sequence: 0,
    buildVersion: "test",
    generatedAt: "2026-01-01T00:00:00Z",
    controller: { role: "controller", controllerGeneration: 1 },
    safety: { readOnly: true, safetyGeneration: 1 },
    connection: { state: "disconnected" },
    nodes: [],
    watchlist: [],
    inspections: {},
    trends: {},
  };
  await page.addInitScript(() => {
    class MockEventSource {
      onopen: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {}
    }
    window.EventSource = MockEventSource as unknown as typeof EventSource;
  });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/session") {
      await route.fulfill({ json: { authenticated: true, insecureDevelopment: false } });
    } else if (path === "/api/v1/controller/attach") {
      await route.fulfill({ json: { role: "controller", controllerGeneration: 1 } });
    } else if (path === "/api/v1/snapshot") {
      await route.fulfill({ json: currentSnapshot });
    } else if (path === "/api/v1/diagnostics") {
      await route.fulfill({ json: [] });
    } else if (path === "/api/v1/saved-connections") {
      await route.fulfill({ json: { mode: "durable", savedConnections } });
    } else if (path === "/api/v1/opcua/mounted-credentials") {
      await route.fulfill({
        json: {
          certificates: [{ reference: certificateReference, label: "PLC client" }],
          keys: [{ reference: keyReference, label: "PLC key" }],
        },
      });
    } else if (path.endsWith("/certificate-review")) {
      reviewedId = path.split("/").at(-2);
      await route.fulfill({ json: { reviewId: "review-token", fingerprint } });
    } else if (path.endsWith("/connect") && path.startsWith("/api/v1/saved-connections/")) {
      reconnectRequests.push({ id: path.split("/").at(-2)!, ...route.request().postDataJSON() });
      await route.fulfill({ json: currentSnapshot });
    } else if (path.startsWith("/api/v1/saved-connections/")) {
      const body = route.request().postDataJSON() as SavedConnectionRequest;
      requests.push(body);
      savedConnections.push({ ...body, id: path.split("/").at(-1)! });
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ json: {} });
    }
  });

  await page.setViewportSize({ width: 1280, height: 1024 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
  await expect(page.getByText("No active OPC UA Server connection")).toBeVisible();
  await expect(page.getByText("No Saved Connections yet.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Workspace" }).getByRole("link")).toHaveText([
    "Connection Manager",
    "Address Space",
    "Search",
    "Watchlist",
    "Session Trend",
    "Diagnostic Logs",
  ]);
  await page.screenshot({ path: testInfo.outputPath("dashboard-desktop.png"), fullPage: true });
  for (const [name, hash] of [
    ["Connection Manager", "#connections"],
    ["Address Space", "#address-space"],
    ["Watchlist", "#watchlist-heading"],
    ["Diagnostic Logs", "#diagnostic-report"],
    ["Connection Manager", "#connections"],
  ]) {
    const link = page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
    await expect(link).toHaveAttribute("aria-current", "location");
  }
  const create = page.getByRole("button", { name: "Create Connection" });
  await create.click();
  const dialog = page.getByRole("dialog", { name: "Create Connection" });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("create-desktop.png"), fullPage: true });
  await dialog.getByRole("button", { name: "Save Connection" }).click();
  await expect(dialog.getByLabel("Saved Connection name")).toBeFocused();
  expect(requests).toHaveLength(0);
  await dialog.getByLabel("Saved Connection name").fill("Packaging Line");
  await dialog.getByRole("button", { name: "Save Connection" }).click();
  await expect(dialog.getByLabel("Endpoint URL")).toBeFocused();
  await dialog.getByLabel("Endpoint URL").fill("opc.tcp://plc.example:4840");
  await dialog.getByLabel("Security mode").selectOption("SignAndEncrypt");
  await dialog.getByLabel("Security policy").fill("Basic256Sha256");
  const save = dialog.getByRole("button", { name: "Save Connection" });
  const review = dialog.getByRole("button", { name: "Review OPC UA Server identity" });
  const accept = dialog.getByRole("button", { name: "Accept reviewed OPC UA Server identity" });
  await expect(save).toBeDisabled();
  await review.click();
  await expect(dialog.getByText(`Discovered SHA-256 fingerprint: ${fingerprint}`)).toBeVisible();
  await expect(save).toBeDisabled();
  await accept.click();
  await expect(save).toBeEnabled();
  await dialog.getByLabel("Endpoint URL").fill("opc.tcp://plc.example:4841");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Endpoint URL").fill("opc.tcp://plc.example:4840");
  await expect(save).toBeDisabled();
  await review.click();
  await accept.click();
  await dialog.getByLabel("Client Certificate").selectOption({ label: "PLC client" });
  await dialog.getByLabel("Private key").selectOption({ label: "PLC key" });
  await dialog.getByLabel("Username").fill("engineer");
  await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save Connection" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("list", { name: "Saved Connections" }).getByText("Packaging Line")).toBeVisible();
  expect(requests).toEqual([
    {
      name: "Packaging Line",
      endpoint: "opc.tcp://plc.example:4840",
      securityPolicy: "Basic256Sha256",
      securityMode: "SignAndEncrypt",
      username: "engineer",
      clientCertificateReference: certificateReference,
      clientKeyReference: keyReference,
      certificateReviewId: "review-token",
      serverCertificatePin: fingerprint,
    },
  ]);
  expect(savedConnections[0]?.id).toBe(reviewedId);
  await create.click();
  await dialog.getByLabel("Saved Connection name").fill("Cancelled");
  await dialog.getByLabel("Endpoint URL").fill("opc.tcp://cancelled.example:4840");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Endpoint URL", { exact: true })).toHaveValue("opc.tcp://plc.example:4840");
  expect(requests).toHaveLength(1);
  savedConnections.push({
    id: "second",
    name: "Test Bench",
    endpoint: "opc.tcp://bench:4840",
    securityPolicy: "None",
    securityMode: "None",
  });
  await page.reload();
  const connections = page.getByRole("list", { name: "Saved Connections" });
  await expect(connections.getByText("Test Bench")).toBeVisible();
  await connections.getByRole("button", { name: /Packaging Line/ }).click();
  await page.getByLabel("Password (never saved)").fill("one-time-secret");
  await connections.getByRole("button", { name: /Test Bench/ }).click();
  await expect(page.getByLabel("Password (never saved)")).toHaveCount(0);
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect.poll(() => reconnectRequests.length).toBe(1);
  expect(reconnectRequests[0]).toEqual({ id: "second" });
  await connections.getByRole("button", { name: /Packaging Line/ }).click();
  await page.getByLabel("Password (never saved)").fill("one-time-secret");
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect.poll(() => reconnectRequests.length).toBe(2);
  expect(reconnectRequests[1]).toEqual({ id: savedConnections[0]!.id, userSecret: "one-time-secret" });
  await expect(page.getByLabel("Password (never saved)")).toHaveValue("");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#dashboard");
  await expect(page.getByRole("link", { name: "Connection Manager" })).toHaveAttribute("aria-current", "location");
  await expect(create).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("dashboard-mobile.png"), fullPage: true });
  await create.click();
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("create-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
});

test("creates and deletes a Saved Connection through the running server", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Admin password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
  const takeover = page.getByRole("button", { name: /Take over control|Recover control/ });
  if (await takeover.isVisible()) await takeover.click();
  await page.getByRole("button", { name: "Create Connection" }).click();
  const dialog = page.getByRole("dialog", { name: "Create Connection" });
  await dialog.getByLabel("Saved Connection name").fill("Browser test connection");
  await dialog.getByLabel("Endpoint URL").fill("opc.tcp://localhost:4840");
  await dialog.getByRole("button", { name: "Save Connection" }).click();
  await expect(dialog).toBeHidden();
  const row = page
    .getByRole("list", { name: "Saved Connections" })
    .getByRole("listitem")
    .filter({ hasText: "Browser test connection" });
  await expect(row).toBeVisible();
  await expect(page.getByText(/disconnected · Controller · Read-Only Mode/)).toBeVisible();
  page.once("dialog", (confirmation) => void confirmation.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
});

test("lost-session disconnect and stale Saved Connection refresh", async ({ page }) => {
  const saved = {
    id: "one",
    name: "One",
    endpoint: "opc.tcp://plc:4840",
    securityPolicy: "None",
    securityMode: "None",
  };
  let connections = [saved];
  let state = "lost";
  let disconnects = 0;
  let holdNextList = false;
  let releaseList!: () => void;
  let listStarted!: () => void;
  const listHeld = new Promise<void>((resolve) => (listStarted = resolve));
  const release = new Promise<void>((resolve) => (releaseList = resolve));
  await page.addInitScript(() => {
    class MockEventSource {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        window.addEventListener("test-refresh", () =>
          this.onmessage?.({ data: JSON.stringify({ type: "snapshot-required", payload: {} }) }),
        );
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {}
    }
    window.EventSource = MockEventSource as unknown as typeof EventSource;
  });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const snapshot = {
      sequence: 0,
      buildVersion: "test",
      generatedAt: "2026-01-01T00:00:00Z",
      controller: { role: "controller", controllerGeneration: 1 },
      safety: { readOnly: true, safetyGeneration: 1 },
      connection: { state },
      nodes: [],
      watchlist: [],
      inspections: {},
      trends: {},
    };
    if (path === "/api/v1/auth/session") await route.fulfill({ json: { authenticated: true } });
    else if (path === "/api/v1/controller/attach") await route.fulfill({ json: snapshot.controller });
    else if (path === "/api/v1/snapshot") await route.fulfill({ json: snapshot });
    else if (path === "/api/v1/diagnostics") await route.fulfill({ json: [] });
    else if (path === "/api/v1/opcua/mounted-credentials")
      await route.fulfill({ json: { certificates: [], keys: [] } });
    else if (path === "/api/v1/opcua/disconnect") {
      disconnects += 1;
      state = "disconnected";
      await route.fulfill({ json: { ...snapshot, connection: { state } } });
    } else if (path === "/api/v1/saved-connections") {
      const response = { mode: "durable", savedConnections: [...connections] };
      if (holdNextList) {
        holdNextList = false;
        listStarted();
        await release;
      }
      await route.fulfill({ json: response });
    } else if (path === "/api/v1/saved-connections/one" && route.request().method() === "DELETE") {
      connections = [];
      await route.fulfill({ status: 204 });
    } else await route.fulfill({ json: {} });
  });
  try {
    await page.goto("/#saved-connections");
    await expect(page.getByRole("heading", { name: "One" })).toBeVisible();
    const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
    await expect(disconnect).toBeEnabled();
    await disconnect.click();
    expect(disconnects).toBe(1);
    await expect(disconnect).toBeDisabled();
    state = "recovering";
    holdNextList = true;
    await page.evaluate(() => window.dispatchEvent(new Event("test-refresh")));
    await listHeld;
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("heading", { name: "One" })).toHaveCount(0);
    const releasedResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v1/saved-connections",
    );
    releaseList();
    await releasedResponse;
    await expect(page.getByText("recovering · Controller · Read-Only Mode", { exact: true })).toBeVisible();
    await expect(page.getByText("One", { exact: true })).toHaveCount(0);
    await expect(page.getByText("No Saved Connections yet.")).toBeVisible();
  } finally {
    releaseList();
  }
});
