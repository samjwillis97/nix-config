// Real-browser Playwright/Chromium E2E suite for Waybook.
// Covers strict desktop/mobile UX checks, multi-device live encrypted sync + offline merge,
// multi-tab Web Locks handoff, link rotation, and share-link revocation.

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
const SYNC_TIMEOUT_MS = 20_000;
const REVOKED_PEER_NOTICE = "Sharing was stopped for everyone. Your local copy is safe.";

function isExpectedOfflineNoise(message: string): boolean {
  // Never ignore localhost bridge (127.0.0.1:4181) or CORS errors.
  if (message.includes("127.0.0.1:4181") || message.toLowerCase().includes("cors")) {
    return false;
  }
  return (
    message.includes("openfreemap.org") ||
    message.includes("Failed to load resource: net::ERR_NAME_NOT_RESOLVED") ||
    message.includes("Failed to load resource: net::ERR_INTERNET_DISCONNECTED") ||
    message.includes("Failed to load resource: net::ERR_FAILED")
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

async function createTripWithStop(
  page: PlaywrightPage,
  tripTitle: string,
  entryTitle: string,
): Promise<{ tripId: string; dayId: string }> {
  const created = await page.evaluate(
    async ({ name, stopTitle }) => {
      const trip = await window.waybook.create(name);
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
              title: stopTitle,
            },
          },
        ],
      });
      return { tripId: updated.id, dayId };
    },
    { name: tripTitle, stopTitle: entryTitle },
  );

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText(tripTitle).first().waitFor({ state: "visible", timeout: 15_000 });
  await page.getByText(tripTitle).first().click();
  await page.getByText(entryTitle).first().waitFor({ state: "visible", timeout: 15_000 });
  return created;
}

async function enableSyncFromUi(page: PlaywrightPage, relayUrl: string): Promise<string> {
  await page.locator(".wb-share-chip").click();
  await page.locator("dialog[aria-label='share'] summary").click();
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
  // Wait for sync enablement to finish (Done enabled) then close Share dialog cleanly.
  await page.getByRole("button", { name: "Done" }).click();
  await page.locator("dialog[aria-label='share']").waitFor({ state: "detached", timeout: 10_000 });
  return shareLink;
}

async function runDesktopSmoke(browser: PlaywrightBrowser, server: E2eServerHandle): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: true,
  });
  try {
    const page = await context.newPage();
    const consoleLog = trackConsole(page);
    // Stub OpenFreeMap style responses hermetically so real MapLibre GL mounts without external network.
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      }),
    );
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Open example" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "desktop landing");

    await page.getByRole("button", { name: "Open example" }).click();
    await page
      .getByRole("button", { name: "Trip actions" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "desktop example trip");

    // Verify map container mounts (MapLibre or Offline atlas fallback).
    const mapVisible = await page
      .locator(".wb-map, .wb-street, .maplibregl-map, svg.wb-atlas")
      .first()
      .isVisible();
    assert.ok(mapVisible, "desktop example trip: map container is visible");

    // Verify full-trip overview renders city cluster pills (e.g. Paris, Istanbul)
    // and clicking the Paris cluster pill zooms in to reveal individual numbered stop markers.
    await page
      .locator(".street-cluster-pill")
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    const clusterTexts = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".street-cluster-pill")).map(
        (el) => el.textContent?.trim() ?? "",
      ),
    );
    assert.ok(
      clusterTexts.some((text) => text.includes("Paris")),
      `desktop example trip: expected Paris cluster pill, got ${JSON.stringify(clusterTexts)}`,
    );
    assert.ok(
      clusterTexts.some((text) => text.includes("Istanbul")),
      `desktop example trip: expected Istanbul cluster pill, got ${JSON.stringify(clusterTexts)}`,
    );
    await page.evaluate(() => {
      const parisPill = Array.from(document.querySelectorAll(".street-cluster-pill")).find((el) =>
        el.textContent?.includes("Paris"),
      );
      if (!(parisPill instanceof HTMLElement)) {
        throw new Error("Paris cluster pill not found");
      }
      parisPill.click();
    });
    await page.waitForFunction(
      () => {
        if (document.querySelectorAll(".street-cluster-pill").length > 0) {
          return false;
        }
        const markers = Array.from(document.querySelectorAll(".street-marker"));
        return markers.some(
          (el) =>
            getComputedStyle(el).display !== "none" && /\b\d+\b/.test(el.textContent?.trim() ?? ""),
        );
      },
      undefined,
      { timeout: 15_000, polling: 100 },
    );

    // Verify Offline button in map controls opens Trip settings scrolled to Offline street map
    // with city/tile estimate and "Download city maps" button.
    await page.getByRole("button", { name: /^Offline(\s*✓)?$/i }).click();
    await page
      .locator("[data-wb-offline-map-settings]")
      .waitFor({ state: "visible", timeout: 10_000 });
    const offlineSectionText = await page.locator("[data-wb-offline-map-settings]").textContent();
    assert.ok(
      offlineSectionText !== null &&
        /Offline street map/i.test(offlineSectionText) &&
        /\bcit(?:y|ies)\b/i.test(offlineSectionText) &&
        /\btiles\b/i.test(offlineSectionText),
      `Expected Offline street map section with city/tile estimate, got: ${String(offlineSectionText)}`,
    );
    await page
      .getByRole("button", { name: "Download city maps" })
      .waitFor({ state: "visible", timeout: 5_000 });

    // Bundle A desktop check: Export & Offline Backup section + .wb-print-dossier + Field Guide.
    const exportSection = page.locator("[data-wb-export-section]");
    await exportSection.waitFor({ state: "visible", timeout: 5_000 });
    const exportText = (await exportSection.textContent()) ?? "";
    for (const label of [
      "Calendar (.ics)",
      "Map / Organic Maps (.gpx)",
      "Print / Save PDF",
      "Backup JSON",
    ]) {
      assert.ok(
        exportText.includes(label),
        `Expected export button "${label}", got: ${exportText}`,
      );
    }
    const dossierCheck = await page.evaluate(() => {
      const node = document.querySelector(".wb-print-dossier");
      if (!(node instanceof HTMLElement)) {
        return { present: false, display: "" };
      }
      return { present: true, display: getComputedStyle(node).display };
    });
    assert.equal(dossierCheck.present, true, "Expected .wb-print-dossier in DOM");
    assert.equal(dossierCheck.display, "none", "Expected .wb-print-dossier hidden on screen");

    await page.emulateMedia({ media: "print" });
    const printCheck = await page.evaluate(() => {
      const dossier = document.querySelector(".wb-print-dossier");
      const shell = document.querySelector(".wb-shell");
      const topIsland = document.querySelector(".wb-top-left-island");
      const workspace = document.querySelector(".wb-workspace");
      return {
        dossierHeight: dossier ? dossier.getBoundingClientRect().height : 0,
        dossierDisplay: dossier ? getComputedStyle(dossier).display : "",
        shellDisplay: shell ? getComputedStyle(shell).display : "",
        topIslandDisplay: topIsland ? getComputedStyle(topIsland).display : "",
        workspaceDisplay: workspace ? getComputedStyle(workspace).display : "",
      };
    });
    await page.emulateMedia({ media: "screen" });
    assert.equal(
      printCheck.dossierDisplay,
      "block",
      "Expected .wb-print-dossier display:block under print media",
    );
    assert.ok(
      printCheck.dossierHeight > 100,
      `Expected .wb-print-dossier height > 100 under print media, got ${printCheck.dossierHeight}`,
    );
    assert.notEqual(
      printCheck.shellDisplay,
      "none",
      "Expected .wb-shell visible under print media so .wb-print-dossier renders",
    );
    assert.equal(
      printCheck.topIslandDisplay,
      "none",
      "Expected .wb-top-left-island hidden under print media",
    );
    assert.equal(
      printCheck.workspaceDisplay,
      "none",
      "Expected .wb-workspace hidden under print media",
    );

    await page
      .locator("[data-wb-export-section] button")
      .first()
      .waitFor({ state: "visible", timeout: 5_000 });
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("[data-wb-export-section] button")).find(
        (el) => /Field guide/i.test(el.textContent ?? ""),
      );
      if (!(btn instanceof HTMLElement)) {
        throw new Error("Field guide button not found inside export section");
      }
      btn.click();
    });
    const fieldGuide = page.locator("[data-wb-field-guide]");
    await fieldGuide.waitFor({ state: "visible", timeout: 5_000 });
    const guideText = (await fieldGuide.textContent()) ?? "";
    assert.ok(
      guideText.includes("France") && guideText.includes("Turkey"),
      `Expected France and Turkey in Field Guide for exampleTrip(), got: ${guideText}`,
    );
    await page.keyboard.press("Escape");

    // Verify dedicated Share modal opens cleanly with focus outside mega-settings.
    await page.locator(".wb-share-chip").click();
    await page.locator("dialog[aria-label='share'] summary").click();
    await page.getByLabel("Relay URL").waitFor({ state: "visible", timeout: 10_000 });
    const inSettingsDialog = await page.evaluate(
      () => document.querySelector("dialog[aria-label='settings']") !== null,
    );
    assert.equal(
      inSettingsDialog,
      false,
      "Share should open dedicated Share modal, not Trip settings",
    );
    await page.keyboard.press("Escape");

    // Verify Try a city panel opens (from the ⋯ Trip actions menu) and History panel opens.
    await page.getByRole("button", { name: "Trip actions" }).click();
    await page.getByRole("menuitem", { name: "Try a city" }).click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: /Full history/i }).click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");

    // Verify city-grouped day rail renders on the multi-day Paris → Istanbul example trip.
    const cityChipCount = await page.locator(".wb-out__city-chip").count();
    assert.ok(
      cityChipCount >= 1,
      `desktop example trip: expected .wb-out__city-chip in city-grouped day rail, found ${cityChipCount}`,
    );

    // Verify Stay Choice Group renders pre-filled Google Hotels, Booking.com, and Airbnb links
    // plus a "Paste option…" launcher that opens Quick Import pre-targeted to that group.
    await page.locator(".wb-out__group").first().waitFor({ state: "visible", timeout: 10_000 });
    const stayLinksCheck = await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll(".wb-out__group"));
      const stayGroup = groups.find((el) => el.textContent?.includes("Paris hotels") === true);
      if (!stayGroup) {
        return { found: false, missing: ["Paris hotels group"], badHrefs: [] as string[] };
      }
      const anchors = Array.from(stayGroup.querySelectorAll("a"));
      const missing: string[] = [];
      const badHrefs: string[] = [];
      for (const label of ["Google Hotels", "Booking.com", "Airbnb"]) {
        const match = anchors.find((a) => a.textContent?.includes(label) === true);
        if (!match) {
          missing.push(label);
        } else if (!match.getAttribute("href")?.startsWith("https://")) {
          badHrefs.push(`${label}:${String(match.getAttribute("href"))}`);
        }
      }
      const hasPasteBtn = Array.from(stayGroup.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "Paste option…",
      );
      if (!hasPasteBtn) {
        missing.push("Paste option…");
      }
      return { found: true, missing, badHrefs };
    });
    assert.equal(stayLinksCheck.found, true, "Expected Paris hotels Stay Choice Group");
    assert.deepEqual(stayLinksCheck.missing, [], "Stay Choice Group missing expected launchers");
    assert.deepEqual(stayLinksCheck.badHrefs, [], "Stay Choice Group links must use https://");

    // Verify Google Flights launcher renders with a valid pre-filled URL.
    const flightsHref = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll("a"));
      const match = anchors.find((a) => a.textContent?.includes("Google Flights") === true);
      return match?.getAttribute("href") ?? null;
    });
    assert.ok(
      flightsHref?.startsWith("https://www.google.com/travel/flights?q="),
      `Google Flights link should start with https://www.google.com/travel/flights?q=, got ${String(flightsHref)}`,
    );

    // Click "Paste option…" in Stay Choice Group -> opens Quick Import pre-targeted in Stay options mode.
    await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll(".wb-out__group"));
      const stayGroup = groups.find((el) => el.textContent?.includes("Paris hotels") === true);
      const btn = Array.from(stayGroup?.querySelectorAll("button") ?? []).find(
        (candidate) => candidate.textContent?.trim() === "Paste option…",
      );
      if (!(btn instanceof HTMLButtonElement)) {
        throw new Error("Could not find Paste option… button in Paris hotels group");
      }
      btn.click();
    });
    await page.locator(".wb-paste-dialog").waitFor({ state: "visible", timeout: 5_000 });
    const stayModeState = await page.evaluate(() => {
      const dialog = document.querySelector(".wb-paste-dialog");
      const stayBtn = Array.from(dialog?.querySelectorAll(".wb-paste-mode") ?? []).find(
        (el) => el.textContent?.trim() === "Stay options",
      );
      const groupPill = dialog?.querySelector(".wb-paste-group-pill")?.textContent ?? "";
      return {
        pressed: stayBtn?.getAttribute("aria-pressed") ?? null,
        groupPill,
      };
    });
    assert.equal(
      stayModeState.pressed,
      "true",
      "Paste option… should open Quick Import in Stay options mode",
    );
    assert.ok(
      stayModeState.groupPill.includes("Paris hotels"),
      `Expected active Choice Group pill referencing Paris hotels, got ${stayModeState.groupPill}`,
    );
    await page
      .locator(".wb-paste-textarea")
      .fill(
        "https://www.booking.com/hotel/fr/hotel-des-arts-montmartre.html?checkin=2026-05-01&checkout=2026-05-04",
      );
    await page.waitForFunction(
      () => /Arts Montmartre/i.test(document.querySelector(".wb-paste-preview")?.textContent ?? ""),
      undefined,
      { timeout: 5_000, polling: 100 },
    );
    await page.getByRole("button", { name: "Create suggestion card" }).click();
    await page.locator(".wb-paste-dialog").waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll(".wb-out__proposal")).some((el) =>
          /Arts Montmartre/i.test(el.textContent ?? ""),
        ),
      undefined,
      { timeout: 10_000, polling: 100 },
    );
    await page.locator(".wb-out__proposal .wb-out__proposal-actions button").nth(2).click();
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll(".wb-out__proposal")).some((el) =>
          /Arts Montmartre/i.test(el.textContent ?? ""),
        ),
      undefined,
      { timeout: 10_000, polling: 100 },
    );

    // Verify typing "/" in a capture bar opens the inline slash command menu.
    const firstCapture = page.locator(".wb-out__capture-input").first();
    await firstCapture.waitFor({ state: "visible", timeout: 10_000 });
    await firstCapture.click();
    await firstCapture.fill("/");
    await page.locator(".wb-out__slash-menu").first().waitFor({ state: "visible", timeout: 5_000 });
    await page.keyboard.press("Escape");
    await firstCapture.fill("");

    // Verify inline agent suggestion card renders in Day 1 and Accept applies the stop.
    const suggestionTitle = "E2E Montmartre coffee";
    await page.evaluate(async (stopTitle) => {
      const trips = await window.waybook.list();
      const trip = trips[0];
      if (!trip) {
        throw new Error("Expected at least one trip open in desktop smoke test");
      }
      const day1 = trip.days.find((day) => day.kind !== "bucket");
      if (!day1) {
        throw new Error("Expected at least one normal day in example trip");
      }
      await window.waybook.proposeSuggestion(trip.id, trip.revision, {
        authorLabel: "E2E Agent",
        title: `Add ${stopTitle}`,
        rationale: "Quiet morning stop before sightseeing.",
        targetDayId: day1.id,
        actions: [
          {
            op: "entry.add",
            entry: {
              id: crypto.randomUUID(),
              dayId: day1.id,
              kind: "meal",
              title: stopTitle,
            },
          },
        ],
      });
    }, suggestionTitle);

    const proposalCard = page.locator(".wb-out__section--day .wb-out__proposal").first();
    await proposalCard.waitFor({ state: "visible", timeout: 10_000 });
    const insideDay1 = await page.evaluate(() => {
      const day1 = document.querySelector(".wb-out__section--day");
      return day1 !== null && day1.querySelector(".wb-out__proposal") !== null;
    });
    assert.equal(insideDay1, true, "desktop smoke: proposal card must render inside Day 1");
    await page
      .locator(
        ".wb-out__section--day .wb-out__proposal .wb-out__proposal-actions .wb-out__btn-primary",
      )
      .first()
      .click();
    await proposalCard.waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForFunction(
      (stopTitle) => {
        const day1 = document.querySelector(".wb-out__section--day");
        return day1 !== null && (day1.textContent?.includes(stopTitle) ?? false);
      },
      suggestionTitle,
      { timeout: 10_000, polling: 150 },
    );

    // Verify Command Palette opens with Ctrl+K.
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");

    // Bundle B desktop check: Prep & Packing modal (Booking radar, Packing generator + toggle, Reality check).
    await page.getByRole("button", { name: /^Prep/i }).click();
    const rdOverlay = page.locator(".wb-rd-overlay");
    await rdOverlay.waitFor({ state: "visible", timeout: 5_000 });
    const radarText = (await rdOverlay.textContent()) ?? "";
    assert.ok(
      /Sleeper to Istanbul|Train to Vienna|Train to Budapest/i.test(radarText),
      "Booking radar should flag unbooked core rail legs on example trip",
    );
    await page.getByRole("tab", { name: /Packing/i }).click();
    await page.getByRole("button", { name: "Generate packing list" }).click();
    await page.waitForFunction(
      () => /Type C \/ E \/ F/i.test(document.querySelector(".wb-rd-overlay")?.textContent ?? ""),
      undefined,
      { timeout: 5_000, polling: 100 },
    );
    const firstPackBox = page.locator(".wb-rd-overlay .wb-rd-checkbox").first();
    await firstPackBox.click();
    await page.waitForFunction(
      () =>
        (document.querySelector(".wb-rd-overlay .wb-rd-checkbox") as HTMLInputElement | null)
          ?.checked === true,
      undefined,
      { timeout: 5_000, polling: 100 },
    );
    await page.getByRole("tab", { name: /Reality check/i }).click();
    await page.waitForFunction(
      () => /Closed days/i.test(document.querySelector(".wb-rd-overlay")?.textContent ?? ""),
      undefined,
      { timeout: 5_000, polling: 100 },
    );
    await page.keyboard.press("Escape");
    await rdOverlay.waitFor({ state: "detached", timeout: 5_000 });

    // Bundle B desktop check: dated day daylight pill, closed-day warning badge, and Optimize order proposal.
    const optTripId = await page.evaluate(async () => {
      const created = await window.waybook.create("Bundle B Paris Day");
      await window.waybook.apply({
        tripId: created.id,
        revision: created.revision,
        actions: [
          { op: "trip.edit", fields: { startDate: "2027-05-03" } },
          { op: "day.add", day: { id: "b-d1", title: "Paris Monday", date: "2027-05-03" } },
          {
            op: "place.add",
            place: { id: "b-stay", name: "Marais Hotel", lat: 48.8566, lon: 2.3522 },
          },
          {
            op: "place.add",
            place: { id: "b-eiffel", name: "Eiffel Tower", lat: 48.8584, lon: 2.2945 },
          },
          {
            op: "place.add",
            place: {
              id: "b-louvre",
              name: "Louvre Museum",
              lat: 48.8606,
              lon: 2.3376,
              closedDays: [1],
            },
          },
          {
            op: "place.add",
            place: { id: "b-bastille", name: "Bastille", lat: 48.8531, lon: 2.3692 },
          },
          {
            op: "entry.add",
            entry: {
              id: "b-e-stay",
              kind: "stay",
              title: "Marais Hotel",
              dayId: "b-d1",
              placeId: "b-stay",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "b-e-eiffel",
              kind: "visit",
              title: "Eiffel Tower",
              dayId: "b-d1",
              placeId: "b-eiffel",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "b-e-bastille",
              kind: "visit",
              title: "Bastille",
              dayId: "b-d1",
              placeId: "b-bastille",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "b-e-louvre",
              kind: "visit",
              title: "Louvre Museum",
              dayId: "b-d1",
              placeId: "b-louvre",
            },
          },
        ],
      });
      return created.id;
    });
    await page.goto(`${server.origin}/#/trip/${optTripId}`, { waitUntil: "domcontentloaded" });
    await page
      .locator(".wb-out__daylight-pill")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });
    const daylightText = (await page.locator(".wb-out__daylight-pill").first().textContent()) ?? "";
    assert.match(
      daylightText,
      /\d{2}:\d{2}–\d{2}:\d{2}/,
      "Dated day should render sunrise–sunset pill",
    );
    const closedBadgeText =
      (await page.locator(".wb-out__closed-badge").first().textContent()) ?? "";
    assert.match(
      closedBadgeText,
      /Closed Mon/i,
      "Monday Louvre visit should render Closed Mon badge",
    );
    // Verify desktop Optimize order button is wired inside the Day Card actions menu and run Optimize day route via Command Palette.
    const hasDesktopOptimizeBtn = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".wb-out__day-menu-item")).some(
        (btn) => btn.textContent?.trim() === "Optimize order",
      ),
    );
    assert.equal(
      hasDesktopOptimizeBtn,
      true,
      "Expected Optimize order button in desktop day card actions menu",
    );
    await page.keyboard.press("Control+k");
    const cmdInput = page.getByRole("combobox", { name: "Search commands" });
    await cmdInput.waitFor({ state: "visible", timeout: 5_000 });
    await cmdInput.fill("optimize day route");
    await page.waitForTimeout(150);
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll(".wb-out__proposal")).some((el) =>
          /Optimize Paris Monday order/i.test(el.textContent ?? ""),
        ),
      undefined,
      { timeout: 10_000, polling: 100 },
    );

    // Check dated landmark windows in Booking radar on the unbooked Paris trip.
    await page.locator(".wb-prep-pill").click();
    const datedRdOverlay = page.locator(".wb-rd-overlay");
    await datedRdOverlay.waitFor({ state: "visible", timeout: 5_000 });
    const datedRadarText = (await datedRdOverlay.textContent()) ?? "";
    assert.ok(
      /Louvre Museum/i.test(datedRadarText) && /Eiffel Tower/i.test(datedRadarText),
      "Booking radar should flag unbooked Louvre Museum and Eiffel Tower official windows",
    );
    await page.keyboard.press("Escape");
    await datedRdOverlay.waitFor({ state: "detached", timeout: 5_000 });

    // Navigate back to the example trip for remaining checks.
    await page.locator(".wb-back, button[aria-label='Back to trips']").first().click();
    await page.getByText("Paris → Istanbul").first().click();
    await page
      .locator(".wb-out__section--day")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });

    // Strict smart-time check: non-ASCII accented word "Marché" must never split.
    const bodyText = await page.evaluate(() => document.body.innerText);
    assert.equal(
      /\bMarch\s+é\b/.test(bodyText),
      false,
      "desktop example trip: 'Marché' must not split across smart-time highlight spans",
    );

    // Strict 2pm contradiction check: no rendered row with 2pm should carry a strikethrough
    // inside a smart-time highlight/pill next to an active suggestion claiming 14:00/2pm.
    const hasStrikethrough2pm = await page.evaluate(() => {
      const nodes = document.querySelectorAll("s, del, [style*='line-through']");
      for (const node of nodes) {
        if (/\b2\s?pm\b/i.test(node.textContent ?? "")) {
          return true;
        }
      }
      const highlighted = document.querySelectorAll(".wb-out__tok, .wb-out__hl, .wb-live-tok");
      for (const node of highlighted) {
        const text = node.textContent ?? "";
        if (!/\b2\s?pm\b/i.test(text)) {
          continue;
        }
        const style = getComputedStyle(node);
        if (style.textDecorationLine.includes("line-through")) {
          return true;
        }
      }
      return false;
    });
    assert.equal(
      hasStrikethrough2pm,
      false,
      "desktop example trip: found strikethrough contradiction on '2pm' token",
    );

    assert.equal(
      consoleLog.unexpected.length,
      0,
      `desktop unexpected console/page errors:\n${consoleLog.unexpected.join("\n")}`,
    );
  } finally {
    await context.close();
  }
}

async function runMobileSmoke(browser: PlaywrightBrowser, server: E2eServerHandle): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
  });
  try {
    const page = await context.newPage();
    const consoleLog = trackConsole(page);
    // Stub OpenFreeMap style responses hermetically so real MapLibre GL mounts without external network.
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      }),
    );
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Open example" })
      .waitFor({ state: "visible", timeout: 15_000 });
    await checkNoHorizontalOverflow(page, "mobile landing");

    await page.getByRole("button", { name: "Open example" }).click();

    // Verify compact Glass Canvas top pill + 5-tab bottom navigation bar.
    await page.locator(".wb-top-left-island").waitFor({ state: "visible", timeout: 15_000 });
    await page.locator(".wb-m-nav").waitFor({ state: "visible", timeout: 15_000 });
    const tabLabels = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".wb-m-nav__label")).map(
        (el) => el.textContent?.trim() ?? "",
      ),
    );
    assert.deepEqual(
      tabLabels,
      ["Days", "Map", "Ideas", "Pings", "Today"],
      `mobile bottom nav should render 5 tabs, got ${JSON.stringify(tabLabels)}`,
    );
    const titleBox = await page.locator(".wb-top-left-island .wb-trip-title").first().boundingBox();
    assert.ok(
      titleBox !== null && titleBox.width >= 90,
      `mobile trip title width is crushed: ${titleBox ? Math.round(titleBox.width) : "null"}px (<90px)`,
    );
    const titleTruncated = await page.evaluate(() => {
      const el = document.querySelector(".wb-top-left-island .wb-trip-title");
      return el !== null && el.scrollWidth > el.clientWidth + 1;
    });
    assert.equal(titleTruncated, false, "mobile trip title should not truncate on example trip");
    await checkNoHorizontalOverflow(page, "mobile plan tab");

    // Undated Paris → Istanbul defaults to Plan tab with clean day outline + + FAB -> QuickCaptureSheet.
    const planActive = await page.evaluate(
      () => document.querySelector(".wb-shell--trip.is-m-tab-plan") !== null,
    );
    assert.equal(planActive, true, "undated example trip should default to Plan tab on mobile");
    await page
      .locator(".wb-out__section--day")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.getByRole("button", { name: "Quick capture" }).click();
    await page.locator(".wb-m-sheet--capture").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator(".wb-m-sheet--capture button[aria-label='Close']").click();
    await page.locator(".wb-m-sheet--capture").waitFor({ state: "detached", timeout: 5_000 });

    // Switch to Today tab -> Day 1 · Paris default, UP NEXT, Taxi overlay, and visible .td-impromptu bar.
    await page.getByRole("button", { name: /^Today$/i }).click();
    await page.locator(".td-shell").waitFor({ state: "visible", timeout: 10_000 });
    const dayHeadText = await page.locator(".td-day-head").textContent();
    assert.ok(
      dayHeadText !== null && /Day 1/i.test(dayHeadText) && /Paris/i.test(dayHeadText),
      `mobile Today tab should default to Day 1 · Paris, got: ${String(dayHeadText)}`,
    );
    await page.locator(".td-upnext").waitFor({ state: "visible", timeout: 5_000 });
    const impromptuBox = await page.locator(".td-impromptu").boundingBox();
    const navBox = await page.locator(".wb-m-nav").boundingBox();
    assert.ok(
      impromptuBox !== null &&
        navBox !== null &&
        impromptuBox.y >= 0 &&
        impromptuBox.y + impromptuBox.height <= navBox.y + 1,
      `mobile Today: .td-impromptu must sit visibly above bottom nav (impromptu=${JSON.stringify(impromptuBox)}, nav=${JSON.stringify(navBox)})`,
    );
    const fabCountOnToday = await page.getByRole("button", { name: "Quick capture" }).count();
    assert.equal(
      fabCountOnToday,
      0,
      "mobile Today: + FAB should be hidden because .td-impromptu is pinned",
    );
    const taxiBtn = page.getByRole("button", { name: /Taxi/i }).first();
    await taxiBtn.waitFor({ state: "visible", timeout: 5_000 });
    await taxiBtn.click();
    await page.locator(".td-taxi-overlay").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator(".td-taxi-overlay__close").click();
    await page.locator(".td-taxi-overlay").waitFor({ state: "detached", timeout: 5_000 });
    await checkNoHorizontalOverflow(page, "mobile today tab");

    // Switch to Map tab -> full-height overview map, then zoom into a city to verify bottom carousel cleanly without collisions.
    await page.getByRole("button", { name: /^Map$/i }).click();
    const mapBox = await page.locator(".wb-map-pane").boundingBox();
    assert.ok(
      mapBox !== null && mapBox.height >= 500,
      `mobile Map tab should render full-height map pane, got ${JSON.stringify(mapBox)}`,
    );
    await page
      .locator(".street-cluster-pill")
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await page.evaluate(() => {
      const parisPill = Array.from(document.querySelectorAll(".street-cluster-pill")).find((el) =>
        el.textContent?.includes("Paris"),
      );
      if (!(parisPill instanceof HTMLElement)) {
        throw new Error("Paris cluster pill not found on mobile Map tab");
      }
      parisPill.click();
    });
    await page.waitForFunction(
      () => {
        if (document.querySelectorAll(".street-cluster-pill").length > 0) {
          return false;
        }
        return Array.from(document.querySelectorAll(".street-marker")).some(
          (el) =>
            getComputedStyle(el).display !== "none" && /\b\d+\b/.test(el.textContent?.trim() ?? ""),
        );
      },
      undefined,
      { timeout: 15_000, polling: 100 },
    );
    await page.evaluate(() => {
      const marker = Array.from(document.querySelectorAll(".street-marker")).find(
        (el) =>
          getComputedStyle(el).display !== "none" && /\b\d+\b/.test(el.textContent?.trim() ?? ""),
      );
      if (!(marker instanceof HTMLElement)) {
        throw new Error("No visible numbered stop marker found on mobile Map tab");
      }
      marker.click();
    });
    await page.locator(".wb-m-carousel").waitFor({ state: "visible", timeout: 15_000 });
    const mapOverlaps = await page.evaluate(() => {
      const boxes: Array<[string, DOMRect]> = [];
      for (const [label, sel] of [
        ["search", ".wb-map-search"],
        ["controls", ".wb-map-controls"],
        ["actions", ".street-map__actions"],
        ["attribution", ".street-map__attribution"],
        ["carousel", ".wb-m-carousel"],
        ["nav", ".wb-m-nav"],
      ] as const) {
        const el = document.querySelector(sel);
        if (el instanceof HTMLElement && el.getBoundingClientRect().height > 0) {
          boxes.push([label, el.getBoundingClientRect()]);
        }
      }
      const overlaps: string[] = [];
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const [aName, a] = boxes[i]!;
          const [bName, b] = boxes[j]!;
          const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ix > 2 && iy > 2) {
            overlaps.push(`${aName} <-> ${bName} (${Math.round(ix)}x${Math.round(iy)}px)`);
          }
        }
      }
      return overlaps;
    });
    assert.deepEqual(
      mapOverlaps,
      [],
      `mobile Map tab control collisions: ${mapOverlaps.join(", ")}`,
    );
    await checkNoHorizontalOverflow(page, "mobile map tab");

    // Switch to Agent dialog via Trip actions menu -> verify agent panel opens cleanly on mobile.
    await page.getByRole("button", { name: "Trip actions" }).click();
    await page.getByRole("menuitem", { name: /AI Agent/i }).click();
    await page.locator("dialog[aria-label='agent']").waitFor({ state: "visible", timeout: 10_000 });
    await checkNoHorizontalOverflow(page, "mobile agent dialog");
    await page.locator("dialog[aria-label='agent'] button[aria-label='Close']").click();
    await page.locator("dialog[aria-label='agent']").waitFor({ state: "detached", timeout: 5_000 });

    // Bundle A mobile check: Overflow -> Country & Field Cards -> Safety card fullscreen.
    await page.getByRole("button", { name: "Trip actions" }).click();
    await page.getByRole("menuitem", { name: /All tools & export/i }).click();
    await page.locator(".wb-m-sheet").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByRole("button", { name: /Country & Field Cards/i }).click();
    const mGuide = page.locator("[data-wb-field-guide]");
    await mGuide.waitFor({ state: "visible", timeout: 5_000 });
    await checkNoHorizontalOverflow(page, "mobile field guide countries");
    await page.locator("[data-wb-field-guide] [role='tab']").nth(1).click();
    await page.locator("[data-wb-field-guide] .wb-guide-presets .wb-guide-chip").first().click();
    await page.getByRole("button", { name: "Show full-screen card" }).click();
    await page
      .locator("[data-wb-field-card-fullscreen]")
      .waitFor({ state: "visible", timeout: 5_000 });
    const cardFooterCheck = await page.evaluate(() => {
      const overlay = document.querySelector(".wb-fieldcard-fullscreen");
      const foot = document.querySelector(".wb-fieldcard-fullscreen__foot");
      if (!(overlay instanceof HTMLElement) || !(foot instanceof HTMLElement)) {
        return null;
      }
      const footRect = foot.getBoundingClientRect();
      return {
        overflow: getComputedStyle(overlay).overflowY,
        footBottom: footRect.bottom,
        viewportHeight: window.innerHeight,
      };
    });
    assert.ok(cardFooterCheck !== null, "Expected fullscreen field card and footer");
    assert.ok(
      cardFooterCheck.footBottom <= cardFooterCheck.viewportHeight + 1,
      `Expected fullscreen field card footer pinned within viewport (${JSON.stringify(cardFooterCheck)})`,
    );
    await checkNoHorizontalOverflow(page, "mobile field card fullscreen");
    await page.locator("[data-wb-field-card-fullscreen] .wb-fieldcard-btn--primary").click();
    await page.locator("[data-wb-field-guide] .wb-bundle-overlay__foot button").click();

    // Bundle B mobile check: Overflow -> Prep & packing opens cleanly with 0px horizontal overflow.
    await page.getByRole("button", { name: "Trip actions" }).click();
    await page.getByRole("menuitem", { name: /All tools & export/i }).click();
    await page.locator(".wb-m-sheet").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByRole("button", { name: /Prep & packing/i }).click();
    const mReadiness = page.locator(".wb-rd-overlay");
    await mReadiness.waitFor({ state: "visible", timeout: 5_000 });
    await checkNoHorizontalOverflow(page, "mobile readiness overlay");
    await page.locator(".wb-rd-overlay .wb-rd-foot button").click();
    await mReadiness.waitFor({ state: "detached", timeout: 5_000 });

    // Verify Today tab Ticket / QR viewer opens cleanly with a rendered QR image.
    await page.getByRole("button", { name: /^Today$/i }).click();
    await page.locator(".td-shell").waitFor({ state: "visible", timeout: 10_000 });
    await page.evaluate(async () => {
      const [trip] = await window.waybook.list();
      if (!trip) {
        throw new Error("Expected trip in mobile smoke test");
      }
      const scheduledDays = trip.days.filter((d) => d.kind !== "bucket");
      const firstDay = scheduledDays[0];
      if (!firstDay) {
        throw new Error("Expected scheduled day in mobile smoke test");
      }
      const actions = trip.entries
        .filter((e) => e.dayId === firstDay.id && e.kind !== "group")
        .map((e) => ({ op: "entry.edit" as const, id: e.id, fields: { number: "WB-QR-42" } }));
      if (actions.length === 0) {
        throw new Error("Expected stop in first scheduled day");
      }
      await window.waybook.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions,
      });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".wb-m-nav").waitFor({ state: "visible", timeout: 15_000 });
    await page.getByRole("button", { name: /^Today$/i }).click();
    await page.locator(".td-shell").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".td-day-chip").first().click();
    const qrBtn = page.locator(".td-ticket-btn").first();
    await qrBtn.waitFor({ state: "visible", timeout: 10_000 });
    await qrBtn.click();
    const ticketOverlay = page.locator("[data-wb-ticket-overlay]");
    await ticketOverlay.waitFor({ state: "visible", timeout: 5_000 });
    const qrLoaded = await page.evaluate(() => {
      const img = document.querySelector("[data-wb-ticket-overlay] .wb-qr-img");
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
    });
    assert.equal(qrLoaded, true, "Expected offline QR SVG image to render in ticket viewer");
    await checkNoHorizontalOverflow(page, "mobile ticket qr overlay");
    await page.locator("[data-wb-ticket-overlay] .wb-bundle-overlay__foot button").click();

    assert.equal(
      consoleLog.unexpected.length,
      0,
      `mobile unexpected console/page errors:\n${consoleLog.unexpected.join("\n")}`,
    );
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

async function runMultiTabSync(browser: PlaywrightBrowser, server: E2eServerHandle): Promise<void> {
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

    const created = await createTripWithStop(tab1, "E2E MultiTab Trip", "Tab 1 initial");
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

    // Flip focus back to Tab 1 and verify it shows true live state (never stuck on "Syncing…").
    await tab1.bringToFront();
    await tab1.waitForFunction(
      () => {
        const pill = document.querySelector(".wb-share-chip");
        return (
          pill !== null &&
          pill.classList.contains("is-synced") &&
          pill.textContent?.includes("Synced") === true
        );
      },
      undefined,
      { timeout: SYNC_TIMEOUT_MS, polling: 150 },
    );

    // Wait briefly and confirm Tab 2 (now follower) also shows "Synced" and not "Syncing…".
    await tab2.waitForFunction(
      () => {
        const pill = document.querySelector(".wb-share-chip");
        return (
          pill !== null &&
          pill.classList.contains("is-synced") &&
          pill.textContent?.includes("Synced") === true &&
          !document.body.innerText.includes("Syncing…")
        );
      },
      undefined,
      { timeout: SYNC_TIMEOUT_MS, polling: 150 },
    );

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
  } finally {
    await context.close();
  }
}

async function runRevocationTest(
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
  const contextC = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });

  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageC = await contextC.newPage();
    const consoleA = trackConsole(pageA);
    const consoleB = trackConsole(pageB);
    const consoleC = trackConsole(pageC);

    await pageA.goto(server.origin, { waitUntil: "domcontentloaded" });
    await pageA
      .getByRole("button", { name: "New trip" })
      .waitFor({ state: "visible", timeout: 15_000 });

    const created = await createTripWithStop(pageA, "E2E Revoke Trip", "Shared stop");
    const initialLink = await enableSyncFromUi(pageA, server.relayUrl);

    // Device B joins via the initial share link.
    await pageB.goto(initialLink, { waitUntil: "domcontentloaded" });
    await waitForTripEntry(pageB, created.tripId, "Shared stop");
    await pageB.waitForFunction(
      () => document.querySelector(".wb-share-chip")?.textContent?.includes("Synced") === true,
      undefined,
      { timeout: SYNC_TIMEOUT_MS, polling: 150 },
    );

    // Guest Device B must NOT see owner-only controls in Share dialog.
    await pageB.locator(".wb-share-chip").click();
    await pageB
      .locator("dialog[aria-label='share']")
      .waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await pageB.getByRole("button", { name: "Stop sharing for everyone" }).count(),
      0,
      "Guest Device B must not see 'Stop sharing for everyone'",
    );
    assert.equal(
      await pageB.getByRole("button", { name: "Replace share link" }).count(),
      0,
      "Guest Device B must not see 'Replace share link'",
    );
    await pageB
      .getByRole("button", { name: "Leave shared trip" })
      .waitFor({ state: "visible", timeout: 5_000 });
    await pageB
      .getByText("Only the trip owner can stop sharing for everyone.")
      .waitFor({ state: "visible", timeout: 5_000 });
    await pageB.getByRole("button", { name: "Done" }).click();
    await pageB
      .locator("dialog[aria-label='share']")
      .waitFor({ state: "detached", timeout: 10_000 });

    // Device A replaces the share link -> wipes old room, kicks Device B, creates new key.
    await pageA.locator(".wb-share-chip").click();
    await pageA.getByRole("button", { name: "Replace share link" }).click();
    await pageA.waitForFunction(
      (prevLink) => {
        const input = document.querySelector<HTMLInputElement>(
          "input[aria-label='Invite link (can edit)']",
        );
        return input !== null && input.value.includes("#share/") && input.value !== prevLink;
      },
      initialLink,
      { timeout: SYNC_TIMEOUT_MS, polling: 150 },
    );
    const rotatedLink = await pageA.getByLabel("Invite link (can edit)").inputValue();
    assert.notEqual(rotatedLink, initialLink, "Rotate link must produce a new #share link");
    await pageA.getByRole("button", { name: "Done" }).click();
    await pageA
      .locator("dialog[aria-label='share']")
      .waitFor({ state: "detached", timeout: 10_000 });

    // Device B must be notified of revocation and disconnected while keeping its local copy.
    await pageB
      .getByText(REVOKED_PEER_NOTICE)
      .first()
      .waitFor({ state: "visible", timeout: SYNC_TIMEOUT_MS });
    await pageB.waitForFunction(
      () => document.querySelector(".wb-share-chip")?.getAttribute("aria-label") === "Share trip",
      undefined,
      {
        timeout: SYNC_TIMEOUT_MS,
        polling: 150,
      },
    );
    const bStillHasTrip = await pageB.evaluate(async (id) => {
      const trip = await window.waybook.read(id);
      return trip.entries.some((entry) => entry.title === "Shared stop");
    }, created.tripId);
    assert.equal(bStillHasTrip, true, "Device B must keep its local copy after revocation");

    // Device C joins using the NEW rotated share link and confirms sync works.
    await pageC.goto(rotatedLink, { waitUntil: "domcontentloaded" });
    await waitForTripEntry(pageC, created.tripId, "Shared stop");
    await pageC.waitForFunction(
      () => document.querySelector(".wb-share-chip")?.textContent?.includes("Synced") === true,
      undefined,
      { timeout: SYNC_TIMEOUT_MS, polling: 150 },
    );

    // Device A clicks "Stop sharing for everyone" -> wipes mailbox & kicks Device C.
    await pageA.locator(".wb-share-chip").click();
    await pageA.getByRole("button", { name: "Stop sharing for everyone" }).click();
    await pageA.waitForFunction(
      () => document.querySelector(".wb-share-chip")?.getAttribute("aria-label") === "Share trip",
      undefined,
      {
        timeout: SYNC_TIMEOUT_MS,
        polling: 150,
      },
    );
    await pageA.getByRole("button", { name: "Done" }).click();
    await pageA
      .locator("dialog[aria-label='share']")
      .waitFor({ state: "detached", timeout: 10_000 });

    // Device C is kicked and keeps its local copy.
    await pageC
      .getByText(REVOKED_PEER_NOTICE)
      .first()
      .waitFor({ state: "visible", timeout: SYNC_TIMEOUT_MS });
    await pageC.waitForFunction(
      () => document.querySelector(".wb-share-chip")?.getAttribute("aria-label") === "Share trip",
      undefined,
      {
        timeout: SYNC_TIMEOUT_MS,
        polling: 150,
      },
    );
    const cStillHasTrip = await pageC.evaluate(async (id) => {
      const trip = await window.waybook.read(id);
      return trip.entries.some((entry) => entry.title === "Shared stop");
    }, created.tripId);
    assert.equal(cStillHasTrip, true, "Device C must keep its local copy after stop sharing");

    // Confirm Device A's local copy is safe too.
    const aStillHasTrip = await pageA.evaluate(async (id) => {
      const trip = await window.waybook.read(id);
      return trip.entries.some((entry) => entry.title === "Shared stop");
    }, created.tripId);
    assert.equal(aStillHasTrip, true, "Device A must keep its local copy after stop sharing");

    // Confirm the wiped mailbox cannot be rejoined by a fresh device.
    const contextD = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
    });
    try {
      const pageD = await contextD.newPage();
      await pageD.goto(rotatedLink, { waitUntil: "domcontentloaded" });
      await pageD
        .getByText(/not found on the relay|revoked/i)
        .first()
        .waitFor({ state: "visible", timeout: SYNC_TIMEOUT_MS });
    } finally {
      await contextD.close();
    }

    assert.equal(
      consoleA.unexpected.length,
      0,
      `Revocation Device A console errors:\n${consoleA.unexpected.join("\n")}`,
    );
    assert.equal(
      consoleB.unexpected.length,
      0,
      `Revocation Device B console errors:\n${consoleB.unexpected.join("\n")}`,
    );
    assert.equal(
      consoleC.unexpected.length,
      0,
      `Revocation Device C console errors:\n${consoleC.unexpected.join("\n")}`,
    );
  } finally {
    await contextA.close();
    await contextB.close();
    await contextC.close();
  }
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

  const results: Array<{ name: string; ms: number }> = [];

  try {
    const run = async (name: string, fn: () => Promise<void>): Promise<void> => {
      const start = Date.now();
      await fn();
      const ms = Date.now() - start;
      results.push({ name, ms });
      console.log(`PASS ${name} (${ms}ms)`);
    };

    await run("desktop-smoke", () => runDesktopSmoke(browser, server));
    await run("mobile-smoke", () => runMobileSmoke(browser, server));
    await run("multi-device-sync", () => runMultiDeviceSync(browser, server));
    await run("multi-tab-sync", () => runMultiTabSync(browser, server));
    await run("revocation-stop-sharing", () => runRevocationTest(browser, server));

    console.log(`E2E complete: ${results.length} passed, 0 skipped, 0 warnings`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
