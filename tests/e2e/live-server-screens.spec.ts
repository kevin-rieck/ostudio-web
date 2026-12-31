import net from "node:net";
import { expect, test, type Locator } from "@playwright/test";

// Opt in only on the workstation with the demo server and Windows visual baselines.
// The live server closes idle OPC UA sessions after 60 seconds, so the flow keeps the session exercised
// (tree browsing, then a Watchlist subscription) like a real Troubleshooting Session would.
const liveHost = "DESKTOP-5VML061";
const endpoint = `opc.tcp://${liveHost}:48010`;
const connectionName = "Live comparison";

async function reachable(): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = net.connect({ host: liveHost, port: 48010 });
    socket.setTimeout(4000);
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

test("screens against a live OPC UA Server stay visually stable", async ({ page }) => {
  test.skip(process.env.OSTUDIO_LIVE_TEST !== "1", "Set OSTUDIO_LIVE_TEST=1 for the local demo server");
  expect(await reachable(), `live OPC UA server ${endpoint} is unreachable`).toBe(true);

  const compare = (name: string, mask: Locator[] = []) =>
    expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, animations: "disabled", caret: "hide", mask });

  // Normalize state other specs may have left on the shared app server: force-disconnect any OPC UA
  // connection (including a lost one the UI offers no control for) and empty the Saved Connections list,
  // so the compared manager page starts reproducible.
  const normalizeAppState = async (): Promise<void> => {
    const headers = { Origin: new URL(page.url()).origin };
    const attach = await page.request.post("/api/v1/controller/attach", { headers, data: {} });
    if (attach.status() !== 200) return;
    const generation = ((await attach.json()) as { controllerGeneration: number }).controllerGeneration;
    const snapshot = (await (await page.request.get("/api/v1/snapshot", { headers })).json()) as {
      connection?: { state?: string };
    };
    if (snapshot.connection?.state && snapshot.connection.state !== "disconnected") {
      await page.request.post(`/api/v1/opcua/disconnect?controllerGeneration=${generation}`, { headers, data: {} });
    }
    const list = (await (await page.request.get("/api/v1/saved-connections", { headers })).json()) as {
      savedConnections?: Array<{ id: string }>;
    };
    for (const connection of list.savedConnections ?? []) {
      await page.request.delete(
        `/api/v1/saved-connections/${connection.id}/delete?controllerGeneration=${generation}`,
        {
          headers,
        },
      );
    }
  };

  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  await page.getByLabel("Admin password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();
  const control = page.getByRole("button", { name: /Take over control|Recover control/ });
  await expect(
    page.getByText(/(?:connected|disconnected|lost) · (?:Controller|Observer) · Read-Only Mode/),
  ).toBeVisible();
  if (await control.isVisible()) await control.click();
  await normalizeAppState();
  await expect(page.getByRole("heading", { name: "Connect to an OPC UA Server" })).toBeVisible();

  const discovery = page.getByRole("region", { name: "Endpoint Discovery" });
  await discovery.getByLabel("Endpoint URL").fill(endpoint);
  await discovery.getByRole("button", { name: "Discover advertised endpoints" }).click();
  const advertised = page.getByRole("region", { name: "Advertised endpoints" });
  await expect(advertised.getByRole("heading", { name: "Advertised endpoints" })).toBeVisible();
  await advertised
    .getByRole("listitem")
    .filter({ hasText: "None · None" })
    .getByRole("button", { name: "Configure Saved Connection" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Create Connection" });
  await expect(dialog.getByLabel("Endpoint URL")).toHaveValue(endpoint);
  await dialog.getByLabel("Saved Connection name").fill(connectionName);
  await dialog.getByRole("button", { name: "Save Connection" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: connectionName })).toBeVisible();
  // Server certificate fingerprints are stable per server certificate but must not pin the baseline.
  await compare("manager-live-desktop", [page.getByText(/SHA-256/)]);

  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByText("connected · Controller · Read-Only Mode", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Address Space" }).click();
  await expect(page.getByRole("heading", { name: "Address Space", exact: true })).toBeVisible();
  // Address Space browsing is rate-limited to one request per second, so space out the tree expansion.
  const expand = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Expand Root (i=84)" }).click();
  await page.waitForTimeout(1100);
  await expand("Expand Objects");
  await page.waitForTimeout(1100);
  await expand("Expand Demo");
  await page.waitForTimeout(1100);
  await expand("Expand 000_Static");
  await page.waitForTimeout(1100);
  await expand("Expand Scalar");
  await expect(page.locator(".explorer-status")).not.toContainText("Loading");
  await compare("address-space-live-desktop");

  await page.getByRole("button", { name: "Double · Variable" }).click();
  await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toBeVisible();
  await expect(page.locator(".explorer-status")).not.toContainText("Loading");
  // Sample timestamps change on every read; the inspection layout is the compared surface.
  await compare("inspection-live-desktop", [page.getByRole("region", { name: "Timestamps" })]);

  await page.getByRole("button", { name: "Add to Watchlist" }).click();
  await expect(page.getByRole("button", { name: "Remove from Watchlist", exact: true })).toBeEnabled({
    timeout: 15_000,
  });
  await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Watchlist" }).click();
  await expect(page.getByRole("heading", { name: "Watched Variable Nodes" })).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: /Double/ })
      .getByRole("cell", { name: "0", exact: true }),
  ).toBeVisible();
  await compare("watchlist-live-desktop");

  const row = page.getByRole("row").filter({ hasText: /Double/ });
  await row.getByRole("button", { name: "Double", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Variable Node Inspection" })).toBeVisible();
  await page.getByRole("link", { name: "Open Session Trend" }).click();
  await expect(page.getByRole("heading", { name: "Observed Variable Nodes", exact: true })).toBeVisible();
  const trendChoice = page.getByRole("button", { name: /Double/ }).first();
  await trendChoice.click();
  await expect(trendChoice).toHaveAttribute("aria-pressed", "true");
  // Sample timestamps freeze at the live server's start time; mask them so baselines survive a server restart.
  await compare("trend-live-desktop", [page.getByRole("cell", { name: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/ })]);

  // Leave the app server clean for the next spec sharing it.
  await normalizeAppState();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
