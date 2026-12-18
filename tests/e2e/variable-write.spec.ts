import { expect, test, type Page } from "@playwright/test";
import type { MutationChallenge, Snapshot } from "../../packages/contracts/src/index.js";
import {
  addOpcUaTestWritableVariable,
  createOpcUaTestServer,
  disposeOpcUaTestServer,
} from "../../packages/node-opcua-adapter/src/test-fixture.js";

const nodeId = "ns=1;s=WriteFixture";
const origin = "http://127.0.0.1:8080";
const confirmationRoute = /\/api\/v1\/mutations\/op-[A-Za-z0-9]+\/confirm\?/;

async function login(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Admin password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();
}

async function snapshot(page: Page): Promise<Snapshot> {
  return (await page.request.get("/api/v1/snapshot")).json();
}

async function disableReadOnly(page: Page, proveEnterIsSafe = false): Promise<void> {
  await page.getByRole("button", { name: "Disable Read-Only Mode…", exact: true }).click();
  const confirm = page.getByRole("button", { name: "Confirm disable Read-Only Mode", exact: true });
  if (proveEnterIsSafe) {
    await confirm.press("Enter");
    await expect(confirm).toBeVisible();
    expect((await snapshot(page)).safety.readOnly).toBe(true);
  }
  await confirm.click();
  await expect(page.getByLabel("Session status")).toContainText("Read-Only Mode Off");
}

async function prepare(page: Page, value: number): Promise<MutationChallenge> {
  await page.getByLabel("New value (Double)").fill(String(value));
  const response = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/mutations/prepare");
  await page.getByRole("button", { name: "Prepare Variable Node Write", exact: true }).click();
  const prepared = await response;
  expect(prepared.status(), await prepared.text()).toBe(200);
  await expect(page.getByRole("button", { name: "Confirm Variable Node Write", exact: true })).toBeVisible();
  return (await prepared.json()).challenge;
}

test("deliberate, single-use scalar writes fail closed on mismatch, lost responses and takeover", async ({
  page,
  browser,
}) => {
  const fixture = await createOpcUaTestServer();
  const writes: number[] = [];
  addOpcUaTestWritableVariable(fixture, nodeId, (value) => {
    writes.push(value);
    return value === 12 ? "rejected" : value === 13 ? "unknown" : "succeeded";
  });
  const observerContext = await browser.newContext({ baseURL: origin });
  const observer = await observerContext.newPage();
  try {
    await fixture.server.start();
    await login(page);
    const recovery = page.getByRole("button", { name: "Recover control", exact: true });
    const takeover = page.getByRole("button", { name: "Take over control", exact: true });
    const controller = page.getByText(/(?:connected|disconnected|lost) · Controller · Read-Only Mode/);
    await expect(controller.or(recovery).or(takeover)).toBeVisible();
    if (await recovery.isVisible()) await recovery.click();
    else if (await takeover.isVisible()) await takeover.click();
    await expect(controller).toBeVisible();
    if ((await snapshot(page)).connection.state !== "disconnected")
      await page.getByRole("button", { name: "Disconnect active connection" }).click();
    await page.getByLabel("Endpoint URL", { exact: true }).fill(fixture.endpointUrl);
    await page.getByRole("button", { name: "Discover advertised endpoints" }).click();
    await page.getByRole("button", { name: "Connect anonymously" }).click();
    await expect(page.getByLabel("Session status")).toContainText("connected");
    await page.getByRole("link", { name: "Address Space", exact: true }).click();
    await page.getByRole("button", { name: "Expand Root (i=84)" }).click();
    const objects = page.getByRole("button", { name: "Objects · Object", exact: true });
    await expect(objects).toBeVisible();
    // Browsing is rate-limited independently of Variable Node Writes.
    await page.waitForTimeout(1_100);
    await objects.click();
    await page.getByRole("button", { name: "WritableScalar · Variable", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Variable Node Inspection" }).getByText("Double", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Variable Node Write", exact: true })).toHaveCount(0);
    await disableReadOnly(page, true);

    const confirmButton = page.getByRole("button", { name: "Confirm Variable Node Write", exact: true });
    await prepare(page, 11);
    await confirmButton.press("Enter");
    await expect(confirmButton).toBeVisible();
    expect(writes).toEqual([]);
    await page.route(
      confirmationRoute,
      async (route) => {
        const first = await route.fetch({ maxRetries: 0 });
        expect((await first.json()).status).toBe("succeeded");
        const duplicate = await route.fetch({ maxRetries: 0 });
        await route.fulfill({ response: duplicate });
      },
      { times: 1 },
    );
    await confirmButton.click();
    await expect(page.getByText("Retained result: Variable Node Write succeeded.", { exact: true })).toBeVisible();
    expect(writes).toEqual([11]);

    await prepare(page, 12);
    await confirmButton.click();
    await expect(page.getByText("Variable Node Write rejected.", { exact: true })).toBeVisible();
    await prepare(page, 14);
    await page.route(
      confirmationRoute,
      async (route) => {
        const original = route.request().postDataJSON();
        const response = await route.fetch({ postData: { ...original, targetNodeId: "ns=1;s=Other" }, maxRetries: 0 });
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await confirmButton.click();
    await expect(page.getByText(/Variable Node Write mismatch: The selected Variable Node/)).toBeVisible();
    expect(writes).toEqual([11, 12]);

    await prepare(page, 13);
    await confirmButton.click();
    const inspect = page.getByRole("button", { name: "Inspect after unknown write", exact: true });
    await expect(inspect).toBeVisible();
    await expect(page.getByRole("button", { name: "Disable Read-Only Mode…", exact: true })).toBeDisabled();
    expect((await snapshot(page)).safety.writeInspectionRequired).toEqual({ nodeId, canInspect: true });
    await inspect.click();
    await expect(page.getByText(/Fresh Variable Node Inspection completed/)).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Variable Node Inspection" }).getByText("13", { exact: true }),
    ).toBeVisible();
    await disableReadOnly(page);

    const confirmationRequests: string[] = [];
    page.on("request", (request) => {
      if (confirmationRoute.test(request.url())) confirmationRequests.push(request.url());
    });
    await prepare(page, 15);
    await page.route(
      confirmationRoute,
      async (route) => {
        expect((await route.fetch({ maxRetries: 0 })).status()).toBe(200);
        await route.abort("connectionreset");
      },
      { times: 1 },
    );
    await confirmButton.click();
    await expect(page.getByText(/outcome unknown\. The response was lost/)).toBeVisible();
    await expect(inspect).toBeVisible();
    expect((await snapshot(page)).safety.readOnly).toBe(true);
    await inspect.click();
    await expect(page.getByText(/Fresh Variable Node Inspection completed/)).toBeVisible();
    expect(confirmationRequests).toHaveLength(1);
    expect(writes).toEqual([11, 12, 13, 15]);
    await disableReadOnly(page);

    const stale = await prepare(page, 16);
    await login(observer);
    await expect(observer.getByRole("button", { name: "Disable Read-Only Mode…", exact: true })).toHaveCount(0);
    await observer.getByRole("button", { name: "Take over control", exact: true }).click();
    await expect(confirmButton).toHaveCount(0);
    const response = await page.request.post(
      `/api/v1/mutations/${stale.operationId}/confirm?controllerGeneration=${stale.controllerGeneration}`,
      {
        headers: { origin },
        data: { challenge: stale.challenge, targetNodeId: nodeId },
      },
    );
    expect(response.status()).toBe(409);
    expect((await observer.request.get("/api/v1/snapshot").then((response) => response.json())).safety.readOnly).toBe(
      true,
    );
    expect(writes).toEqual([11, 12, 13, 15]);
    await observer.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(observer.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  } finally {
    await observerContext.close();
    await disposeOpcUaTestServer(fixture);
  }
});
