import { expect, test } from "@playwright/test";

test("serves the React shell from the Node.js process", async ({ page }, testInfo) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "OPC UA Studio" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("sign-in-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("sign-in-mobile.png") });
});

test("controller connects, browses and searches; observer follows and cannot operate", async ({ page, browser }) => {
  const { createOpcUaTestServer, disposeOpcUaTestServer } =
    await import("../../packages/node-opcua-adapter/src/test-fixture.js");
  const fixture = await createOpcUaTestServer();
  try {
    await fixture.server.start();
    await page.goto("/");
    const loginStatus = await page.evaluate(async () => {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "correct horse battery staple" }),
      });
      return response.status;
    });
    expect(loginStatus).toBe(204);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
    await expect(page.getByText(/(?:connected|disconnected) · (?:Controller|Observer) · Read-Only Mode/)).toBeVisible();
    const takeover = page.getByRole("button", { name: "Take over control" });
    if (await takeover.isVisible()) await takeover.click();
    await page.setViewportSize({ width: 320, height: 720 });
    const sessionStatus = page.getByRole("status", { name: "Session status" });
    await expect(sessionStatus.getByText("disconnected", { exact: true })).toBeVisible();
    await expect(sessionStatus.getByText("Read-Only Mode", { exact: true })).toBeVisible();
    const managerLink = page.getByRole("link", { name: "Connection Manager", exact: true });
    await expect(managerLink).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(/#search$/);
    await managerLink.click();
    const observer = await browser.newContext();
    try {
      const other = await observer.newPage();
      await other.goto("/");
      await other.getByLabel("Password").fill("correct horse battery staple");
      await other.getByRole("button", { name: "Sign in" }).click();
      await expect(other.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
      await expect(other.getByRole("button", { name: "Discover advertised endpoints" })).toHaveCount(0);
      await expect(other.getByRole("button", { name: "Browse", exact: true })).toHaveCount(0);
      await expect(other.getByRole("button", { name: "Disconnect active connection" })).toHaveCount(0);
      await page.getByLabel("Endpoint URL", { exact: true }).fill(fixture.endpointUrl);
      await page.getByRole("button", { name: "Discover advertised endpoints" }).click();
      await expect(page.getByRole("button", { name: "Connect anonymously" })).toBeEnabled();
      await page.getByRole("button", { name: "Connect anonymously" }).click();
      await expect(sessionStatus.getByText("connected", { exact: true })).toBeVisible();
      await expect(sessionStatus.getByText("Read-Only Mode", { exact: true })).toBeVisible();
      const disconnect = page.getByRole("button", { name: "Disconnect active connection" });
      await expect(disconnect).toBeEnabled();
      for (const locator of [sessionStatus, managerLink, page.getByRole("button", { name: "Sign out" })]) {
        await expect(locator).toBeVisible();
        const box = await locator.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(320);
      }
      await page.setViewportSize({ width: 1280, height: 720 });
      await expect(page.getByText("SecurityPolicy None: OPC UA Server identity is unverified.")).toBeVisible();
      await expect(other.getByText("SecurityPolicy None: OPC UA Server identity is unverified.")).toBeVisible();
      await page.getByRole("link", { name: "Address Space" }).click();
      await expect(page.getByRole("banner").getByRole("button", { name: /Disconnect/ })).toHaveCount(0);
      await expect(page.getByRole("banner").getByText(fixture.endpointUrl, { exact: true })).toBeVisible();
      await expect(page.getByRole("main").getByText(fixture.endpointUrl, { exact: true })).toHaveCount(0);
      await other.getByRole("link", { name: "Address Space" }).click();
      await expect(other.getByRole("button", { name: /Take over control|Recover control/ })).toHaveCount(0);
      const openManager = other.getByRole("link", { name: "Open Connection Manager", exact: true });
      await openManager.press("Enter");
      await expect(other).toHaveURL(/#connections$/);
      await expect(other.getByRole("button", { name: "Take over control" })).toBeVisible();
      await other.getByRole("link", { name: "Address Space" }).click();
      await page.getByRole("button", { name: "Expand Root (i=84)" }).click();
      await expect(page.getByRole("button", { name: "Objects · Object", exact: true })).toBeVisible();
      await expect(other.getByRole("button", { name: "Discover advertised endpoints" })).toHaveCount(0);
      await expect(other.getByRole("button", { name: "Objects · Object", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Search", exact: true }).click();
      await other.getByRole("link", { name: "Search", exact: true }).click();
      await page.getByLabel("Address Space Search").fill("Objects");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(page.getByText(/[1-9]\d* result\(s\); coverage/)).toBeVisible();
      const object = { name: "Objects · Object", exact: true };
      await expect(other.getByRole("button", object)).toBeDisabled();
      await expect(other.getByLabel("Address Space Search")).toHaveCount(0);
      await page.waitForTimeout(1100);
      await page.getByRole("button", object).click();
      await expect(page).toHaveURL(/#address-space$/);
      await expect(page.getByText(/Browsing (?:ns=0;)?i=85/)).toBeVisible();
      await expect(page.getByRole("textbox")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Search results" })).toHaveCount(0);
      await page.getByRole("link", { name: "Search", exact: true }).click();
      await expect(page.getByText(/[1-9]\d* result\(s\); coverage/)).toBeVisible();
      await managerLink.click();
      await disconnect.click();
      await expect(sessionStatus.getByText("disconnected", { exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Search", exact: true }).click();
      await expect(page.getByText(/result\(s\); coverage/)).toHaveCount(0);
      await managerLink.click();
      await other.getByRole("link", { name: "Connection Manager", exact: true }).click();
      await expect(
        page.getByText(/(?:connected|disconnected) · (?:Controller|Observer) · Read-Only Mode/),
      ).toBeVisible();
      await expect(page.getByText(/disconnected · Controller/)).toBeVisible();
      await expect(other.getByText(/disconnected · Observer/)).toBeVisible();
      await expect(
        other.getByText(/(?:connected|disconnected) · (?:Controller|Observer) · Read-Only Mode/),
      ).toBeVisible();
      await page.getByRole("button", { name: "Discover advertised endpoints" }).click();
      await expect(page.getByRole("button", { name: "Connect anonymously" })).toBeEnabled();
      await fixture.server.shutdown();
      await page.getByRole("button", { name: "Connect anonymously" }).click();
      await page.getByRole("link", { name: "Diagnostic Logs" }).click();
      await expect(page.getByRole("cell", { name: "connection_failed", exact: true }).last()).toBeVisible();
    } finally {
      await observer.close();
    }
  } finally {
    await disposeOpcUaTestServer(fixture);
  }
});
