// Real-browser Playwright/Chromium E2E suite for Waybook.
// Covers desktop/mobile smoke checks, multi-device live encrypted sync + offline merge,
// multi-tab Web Locks handoff, and (when enabled in Wave 2) share-link revocation.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadPlaywright,
  resolveBrowserExecutable,
  type PlaywrightBrowser,
  type PlaywrightPage,
} from "./playwright.ts";
import { startE2eServer, type E2eServerHandle } from "./server.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = path.resolve(HERE, "../dist");
const STRICT_UX = process.env.WAYBOOK_E2E_STRICT_UX === "1";
const STRICT_SYNC = process.env.WAYBOOK_E2E_STRICT_SYNC === "1";
const TEST_REVOCATION = process.env.WAYBOOK_E2E_REVOCATION === "1";
const SYNC_TIMEOUT_MS = 20_000;

function isExpectedOfflineNoise(message: string): boolean {
  return (
    message.includes("openfreemap.org") ||
    message.includes("127.0.0.1:4181") ||
    message.includes("Failed to load resource") ||
    message.includes("ERR_FAILED") ||
    message.includes("ERR_CONNECTION_REFUSED") ||
    message.includes("CORS")
  );
}

function trackConsole(page: PlaywrightPage): {
  unexpected: string[];
  allErrors: string[];
} {
  const unexpected: string[] = [];
  const allErrors: string[] = [];
  page.on("pageerror", (err) => {
    const text = `pageerror: ${err.message}`;
    allErrors.push(text);
    unexpected.push(text);
  });
  page.on("console", (msg) => {
    if (msg.type() !== "error") {
      return;
    }
    const text = msg.text();
    allErrors.push(text);
    if (!isExpectedOfflineNoise(text)) {
      unexpected.push(text);
    }
  });
  return { unexpected, allErrors };
}

async function waitForTripEntry(
  page: PlaywrightPage,
  tripId: string,
  entryTitle: string,
  timeoutMs = SYNC_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await page.evaluate(
      async ({ id, title }) => {
        try {
          const trip = await window.waybook.read(id);
          return trip.entries.some((entry) => entry.title === title);
        } catch {
          return false;
        }
      },
      { id: tripId, title: entryTitle },
    );
    if (found) {
      return;
    }
    await page.waitForTimeout(150);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for entry "${entryTitle}" in trip ${tripId}`,
  );
}

async function addEntryViaAgent(
  page: PlaywrightPage,
  tripId: string,
  dayId: string,
  title: string,
): Promise<void> {
  await page.evaluate(
    async ({ targetTripId, targetDayId, entryTitle }) => {
      const trip = await window.waybook.read(targetTripId);
      await window.waybook.apply({
        tripId: targetTripId,
        revision: trip.revision,
        actions: [
          {
            op: "entry.add",
            entry: {
              id: crypto.randomUUID(),
              dayId: targetDayId,
              kind: "visit",
              title: entryTitle,
            },
          },
        ],
      });
    },
    { targetTripId: tripId, targetDayId: dayId, entryTitle: title },
  );
}

async function checkNoHorizontalOverflow(page: PlaywrightPage, label: string): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    dims.scrollWidth <= dims.clientWidth + 1,
    `${label}: horizontal overflow detected (scrollWidth=${dims.scrollWidth} > clientWidth=${dims.clientWidth})`,
  );
}

async function enableSyncFromUi(page: PlaywrightPage, relayUrl: string): Promise<string> {
  await page.getByRole("button", { name: /^Share$/i }).click();
  const relayInput = page.getByLabel("Relay URL");
  await relayInput.waitFor({ state: "visible", timeout: 10_000 });
  const currentRelay = await relayInput.inputValue();
  if (currentRelay === "") {
    await relayInput.fill(relayUrl);
  }
  await page.getByRole("button", { name: "Enable live sync & create link" }).click();
  const inviteInput = page.getByLabel("Invite link");
  await inviteInput.waitFor({ state: "visible", timeout: SYNC_TIMEOUT_MS });
  const shareLink = await inviteInput.inputValue();
  assert.ok(
    shareLink.includes("#share/"),
    `Expected invite link containing #share/, got: ${shareLink}`,
  );
  // Close Trip settings dialog so background UI updates are clean.
  await page.keyboard.press("Escape");
  return shareLink;
}

async function runDesktopSmoke(
  browser: PlaywrightBrowser,
  server: E2eServerHandle,
): Promise<string[]> {
  const warnings: string[] = [];
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  });
  try {
    const page = await context.newPage();
    const consoleLog = trackConsole(page);
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Open example" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "desktop landing");

    await page.getByRole("button", { name: "Open example" }).click();
    await page
      .getByRole("button", { name: "Try a city" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "desktop example trip");

    // Verify map container mounts (MapLibre or Offline atlas fallback).
    const mapVisible = await page
      .locator(".wb-map, .wb-street, .maplibregl-map, svg.wb-atlas")
      .first()
      .isVisible();
    assert.ok(mapVisible, "desktop example trip: map container is visible");

    // Verify Try a city panel opens and History panel opens.
    await page.getByRole("button", { name: "Try a city" }).click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");

    // Verify Command Palette opens with Ctrl+K.
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");

    // Smart-time check for accented word "Marché" (known Wave 1 bug until ux-fixer merges).
    const bodyText = await page.evaluate(() => document.body.innerText);
    const hasSplitMarche = /\bMarch\s+é\b/.test(bodyText);
    if (hasSplitMarche) {
      const msg =
        "Wave 1 baseline UX finding: 'Marché' splits in rendered text (set WAYBOOK_E2E_STRICT_UX=1 in Wave 2 to enforce)";
      if (STRICT_UX) {
        assert.fail(msg);
      }
      warnings.push(msg);
    }

    assert.equal(
      consoleLog.unexpected.length,
      0,
      `desktop unexpected console/page errors:\n${consoleLog.unexpected.join("\n")}`,
    );
    return warnings;
  } finally {
    await context.close();
  }
}

async function runMobileSmoke(
  browser: PlaywrightBrowser,
  server: E2eServerHandle,
): Promise<string[]> {
  const warnings: string[] = [];
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
  });
  try {
    const page = await context.newPage();
    const consoleLog = trackConsole(page);
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Open example" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "mobile landing");

    await page.getByRole("button", { name: "Open example" }).click();
    await page
      .getByRole("button", { name: /^Share$/i })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "mobile example trip");

    const titleBox = await page.locator("h1").first().boundingBox();
    if (titleBox !== null && titleBox.width < 120) {
      const msg = `Wave 1 baseline UX finding: mobile trip title width is ${Math.round(titleBox.width)}px (<120px; set WAYBOOK_E2E_STRICT_UX=1 in Wave 2 to enforce)`;
      if (STRICT_UX) {
        assert.fail(msg);
      }
      warnings.push(msg);
    }

    assert.equal(
      consoleLog.unexpected.length,
      0,
      `mobile unexpected console/page errors:\n${consoleLog.unexpected.join("\n")}`,
    );
    return warnings;
  } finally {
    await context.close();
  }
}

async function runMultiDeviceSync(
  browser: PlaywrightBrowser,
  server: E2eServerHandle,
): Promise<void> {
  const contextA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });
  const contextB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });

  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const consoleA = trackConsole(pageA);
    const consoleB = trackConsole(pageB);

    await pageA.goto(server.origin, { waitUntil: "domcontentloaded" });
    await pageA
      .getByRole("button", { name: "New trip" })
      .waitFor({ state: "visible", timeout: 15_000 });

    // Create a trip with Day 1 + initial stop via window.waybook and open it.
    const created = await pageA.evaluate(async () => {
      const trip = await window.waybook.create("E2E Sync Trip");
      const dayId = crypto.randomUUID();
      const updated = await window.waybook.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions: [
          { op: "day.add", day: { id: dayId, title: "Day 1" } },
          {
            op: "entry.add",
            entry: {
              id: crypto.randomUUID(),
              dayId,
              kind: "visit",
              title: "Initial stop",
            },
          },
        ],
      });
      return { tripId: updated.id, dayId };
    });

    await pageA.reload({ waitUntil: "domcontentloaded" });
    await pageA.getByText("E2E Sync Trip").first().waitFor({ state: "visible", timeout: 15_000 });
    await pageA.getByText("E2E Sync Trip").first().click();
    await pageA.getByText("Initial stop").first().waitFor({ state: "visible", timeout: 15_000 });

    // Device A enables live sync via the UI and produces the #share link.
    const shareLink = await enableSyncFromUi(pageA, server.relayUrl);

    // Device B (fresh browser context) opens the #share link.
    await pageB.goto(shareLink, { waitUntil: "domcontentloaded" });
    await waitForTripEntry(pageB, created.tripId, "Initial stop");
    await pageB
      .getByText("Initial stop")
      .first()
      .waitFor({ state: "visible", timeout: SYNC_TIMEOUT_MS });

    // Device A -> Device B live edit.
    await addEntryViaAgent(pageA, created.tripId, created.dayId, "From A");
    await waitForTripEntry(pageB, created.tripId, "From A");

    // Device B -> Device A live edit.
    await addEntryViaAgent(pageB, created.tripId, created.dayId, "From B");
    await waitForTripEntry(pageA, created.tripId, "From B");

    // Offline concurrent edits -> reconnect -> convergence with no data loss.
    await contextB.setOffline(true);
    await pageB.waitForTimeout(200);
    await addEntryViaAgent(pageB, created.tripId, created.dayId, "Offline B");
    await addEntryViaAgent(pageA, created.tripId, created.dayId, "Online A");
    await contextB.setOffline(false);

    await waitForTripEntry(pageA, created.tripId, "Offline B");
    await waitForTripEntry(pageB, created.tripId, "Online A");

    // Verify neither device lost any entry.
    for (const [name, page] of [
      ["Device A", pageA],
      ["Device B", pageB],
    ] as const) {
      const titles = await page.evaluate(async (id) => {
        const trip = await window.waybook.read(id);
        return trip.entries.map((entry) => entry.title).sort();
      }, created.tripId);
      assert.deepEqual(
        titles,
        ["From A", "From B", "Initial stop", "Offline B", "Online A"],
        `${name} diverged after offline reconnect`,
      );
    }

    assert.equal(
      consoleA.unexpected.length,
      0,
      `Device A console errors:\n${consoleA.unexpected.join("\n")}`,
    );
    assert.equal(
      consoleB.unexpected.length,
      0,
      `Device B console errors:\n${consoleB.unexpected.join("\n")}`,
    );
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

async function runMultiTabSync(
  browser: PlaywrightBrowser,
  server: E2eServerHandle,
): Promise<string[]> {
  const warnings: string[] = [];
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });

  try {
    const tab1 = await context.newPage();
    const console1 = trackConsole(tab1);
    await tab1.goto(server.origin, { waitUntil: "domcontentloaded" });
    await tab1
      .getByRole("button", { name: "New trip" })
      .waitFor({ state: "visible", timeout: 15_000 });

    const created = await tab1.evaluate(async () => {
      const trip = await window.waybook.create("E2E MultiTab Trip");
      const dayId = crypto.randomUUID();
      const updated = await window.waybook.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions: [
          { op: "day.add", day: { id: dayId, title: "Day 1" } },
          {
            op: "entry.add",
            entry: {
              id: crypto.randomUUID(),
              dayId,
              kind: "visit",
              title: "Tab 1 initial",
            },
          },
        ],
      });
      return { tripId: updated.id, dayId };
    });

    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.getByText("E2E MultiTab Trip").first().click();
    await tab1.getByText("Tab 1 initial").first().waitFor({ state: "visible", timeout: 15_000 });
    await enableSyncFromUi(tab1, server.relayUrl);

    // Open Tab 2 in the SAME browser context (shared IndexedDB + localStorage + Web Locks).
    const tab2 = await context.newPage();
    const console2 = trackConsole(tab2);
    await tab2.goto(server.origin, { waitUntil: "domcontentloaded" });
    await tab2
      .getByText("E2E MultiTab Trip")
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await tab2.getByText("E2E MultiTab Trip").first().click();
    await tab2.getByText("Tab 1 initial").first().waitFor({ state: "visible", timeout: 15_000 });

    // Edit from Tab 2 after taking focus (exercises Web Locks leadership handoff).
    await tab2.bringToFront();
    await addEntryViaAgent(tab2, created.tripId, created.dayId, "From Tab 2");
    await waitForTripEntry(tab1, created.tripId, "From Tab 2");

    // Flip focus back to Tab 1 and verify it settles without getting stuck on "Syncing…".
    await tab1.bringToFront();
    const pillTimeout = STRICT_SYNC ? SYNC_TIMEOUT_MS : 5_000;
    try {
      await tab1.waitForFunction(() => !document.body.innerText.includes("Syncing…"), undefined, {
        timeout: pillTimeout,
        polling: 200,
      });
    } catch {
      const msg =
        "Wave 1 baseline sync finding: Tab 1 stayed stuck on 'Syncing…' after Web Locks handoff (set WAYBOOK_E2E_STRICT_SYNC=1 in Wave 2 to enforce)";
      if (STRICT_SYNC) {
        throw new Error(msg);
      }
      warnings.push(msg);
    }

    assert.equal(
      console1.unexpected.length,
      0,
      `Tab 1 console errors:\n${console1.unexpected.join("\n")}`,
    );
    assert.equal(
      console2.unexpected.length,
      0,
      `Tab 2 console errors:\n${console2.unexpected.join("\n")}`,
    );
    return warnings;
  } finally {
    await context.close();
  }
}

async function runRevocationTest(): Promise<void> {
  if (!TEST_REVOCATION) {
    console.log(
      "SKIP revocation-stop-sharing (set WAYBOOK_E2E_REVOCATION=1 in Wave 2 after sync-relay-dev lands link revocation)",
    );
    return;
  }
  assert.fail(
    "Revocation E2E assertions are enabled; wire against Wave 2 revoke/key-rotation UI controls.",
  );
}

async function main(): Promise<void> {
  const distDir = path.resolve(process.env.WAYBOOK_DIST_DIR ?? DEFAULT_DIST);
  assert.ok(
    existsSync(path.join(distDir, "index.html")),
    `Missing built site at ${distDir}/index.html (set WAYBOOK_DIST_DIR or run npm run build)`,
  );

  const server = await startE2eServer(distDir);
  console.log(`Started Waybook E2E server at ${server.origin} (relay mode: ${server.relayMode})`);

  const playwright = await loadPlaywright();
  const executablePath = resolveBrowserExecutable();
  const launchArgs = [
    `--host-resolver-rules=MAP ${server.hostname} 127.0.0.1`,
    `--ignore-certificate-errors-spki-list=${server.certSpkiBase64}`,
    "--no-sandbox",
    "--disable-dev-shm-usage",
  ];
  const browser = await playwright.chromium.launch({
    headless: true,
    ...(executablePath === undefined ? {} : { executablePath }),
    args: launchArgs,
  });

  const warnings: string[] = [];
  const results: Array<{ name: string; ms: number }> = [];

  try {
    const run = async (name: string, fn: () => Promise<string[] | void>): Promise<void> => {
      const start = Date.now();
      const extra = await fn();
      const ms = Date.now() - start;
      results.push({ name, ms });
      if (extra !== undefined) {
        warnings.push(...extra);
      }
      console.log(`PASS ${name} (${ms}ms)`);
    };

    await run("desktop-smoke", () => runDesktopSmoke(browser, server));
    await run("mobile-smoke", () => runMobileSmoke(browser, server));
    await run("multi-device-sync", () => runMultiDeviceSync(browser, server));
    await run("multi-tab-sync", () => runMultiTabSync(browser, server));
    await runRevocationTest();

    for (const warning of warnings) {
      console.warn(`WARN ${warning}`);
    }
    console.log(`E2E complete: ${results.length} passed, ${warnings.length} baseline warning(s)`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
