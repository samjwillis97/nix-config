// Tests offline country cheat-sheets, route auto-detection, lookups, and field card formatting.
import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Place, Trip } from "../src/types.ts";
import { exampleTrip } from "../src/example.ts";
import {
  FIELD_CARD_PRESETS,
  buildFieldCardDisplay,
  detectTripCountries,
  findCountryGuide,
  listAllCountryGuides,
} from "../src/countryGuide.ts";

// Rejects pictographic OS emojis and regional indicator flags while allowing currency symbols.
const EMOJI_PATTERN = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function makeTrip(days: Day[], entries: Entry[] = [], places: Place[] = []): Trip {
  return {
    id: "trip-test",
    revision: 1,
    title: "Test trip",
    currency: "EUR",
    days,
    entries,
    places,
  };
}

test("all bundled country guides are complete, unique, and emoji-free", () => {
  const guides = listAllCountryGuides();
  assert.equal(guides.length, 48);

  const codes = new Set<string>();
  for (const guide of guides) {
    assert.match(guide.code, /^[A-Z]{2}$/);
    assert.equal(codes.has(guide.code), false, `duplicate code ${guide.code}`);
    codes.add(guide.code);

    assert.ok(guide.name.trim().length > 0, `${guide.code} name`);
    assert.ok(guide.currency.trim().length > 0, `${guide.code} currency`);
    assert.ok(guide.plugs.trim().length > 0, `${guide.code} plugs`);
    assert.ok(guide.emergency.police.trim().length > 0, `${guide.code} police`);
    assert.ok(guide.emergency.ambulance.trim().length > 0, `${guide.code} ambulance`);
    assert.ok(guide.emergency.fire.trim().length > 0, `${guide.code} fire`);
    assert.ok(["safe", "caution", "avoid"].includes(guide.tapWater), `${guide.code} tapWater`);
    assert.ok(guide.tapWaterNote.trim().length > 0, `${guide.code} tapWaterNote`);
    assert.ok(guide.tipping.trim().length > 0, `${guide.code} tipping`);
    assert.ok(guide.drivingSide === "left" || guide.drivingSide === "right");
    assert.ok(guide.transitNote.trim().length > 0, `${guide.code} transitNote`);
    assert.ok(
      guide.phrases.length >= 5 && guide.phrases.length <= 6,
      `${guide.code} phrases count`,
    );
    assert.ok(guide.cities.length > 0, `${guide.code} cities`);

    const [minLat, minLon, maxLat, maxLon] = guide.bounds;
    assert.ok(minLat < maxLat && minLon < maxLon, `${guide.code} valid bounds`);

    const textFields = [
      guide.code,
      guide.name,
      guide.currency,
      guide.plugs,
      guide.tapWaterNote,
      guide.tipping,
      guide.transitNote,
      ...guide.phrases.flatMap((phrase) => [phrase.meaning, phrase.local, phrase.phonetic ?? ""]),
    ];
    for (const value of textFields) {
      assert.equal(EMOJI_PATTERN.test(value), false, `unexpected emoji in ${guide.code}: ${value}`);
    }
  }
});

test("detectTripCountries detects exampleTrip route countries in exact itinerary order", () => {
  const trip = exampleTrip();
  const countries = detectTripCountries(trip);
  assert.deepEqual(
    countries.map((country) => country.code),
    ["FR", "DE", "AT", "HU", "RS", "BG", "TR"],
  );
  assert.deepEqual(
    countries.map((country) => country.name),
    ["France", "Germany", "Austria", "Hungary", "Serbia", "Bulgaria", "Turkey"],
  );
});

test("coordinate fallback detects countries when place names omit city and country text", () => {
  const trip = makeTrip(
    [{ id: "d1", title: "Day 1 · Exploring" }],
    [
      { id: "e1", kind: "visit", title: "Temple walk", dayId: "d1", placeId: "p-kyoto" },
      { id: "e2", kind: "visit", title: "Tower view", dayId: "d1", placeId: "p-lisbon" },
      { id: "e3", kind: "visit", title: "Bay walk", dayId: "d1", placeId: "p-singapore" },
    ],
    [
      { id: "p-kyoto", name: "Quiet Garden", lat: 35.0116, lon: 135.7681 },
      { id: "p-lisbon", name: "Riverfront Tower", lat: 38.6916, lon: -9.216 },
      { id: "p-singapore", name: "Botanic Conservatory", lat: 1.2816, lon: 103.8636 },
    ],
  );

  assert.deepEqual(
    detectTripCountries(trip).map((country) => country.code),
    ["JP", "PT", "SG"],
  );
});

test("detectTripCountries preserves left-to-right text order and avoids English word false positives", () => {
  const trip = makeTrip(
    [
      { id: "d1", title: "Day 1 · Lisbon to Madrid" },
      { id: "d2", title: "Day 2 · Split bill at a nice cafe" },
      { id: "d3", title: "Day 3 · Afternoon nap by the sea with dad after a live gig" },
    ],
    [
      { id: "e1", kind: "meal", title: "Nice breakfast", dayId: "d2" },
      { id: "e2", kind: "meal", title: "New York Café", dayId: "d1", placeId: "p-budapest-cafe" },
    ],
    [{ id: "p-budapest-cafe", name: "New York Café", lat: 47.4986, lon: 19.0707 }],
  );

  assert.deepEqual(
    detectTripCountries(trip).map((country) => country.code),
    ["PT", "ES", "HU"],
  );
});

test("detectTripCountries matches uppercase IATA codes without matching lowercase English words", () => {
  const trip = makeTrip([
    { id: "d1", title: "Day 1 · Arrive CDG, connect to NRT" },
    { id: "d2", title: "Day 2 · Saw a mad man with a pen per day" },
  ]);

  assert.deepEqual(
    detectTripCountries(trip).map((country) => country.code),
    ["FR", "JP"],
  );
});

test("findCountryGuide supports ISO codes, case-insensitivity, names, and common aliases", () => {
  assert.equal(findCountryGuide("JP")?.name, "Japan");
  assert.equal(findCountryGuide("jp")?.code, "JP");
  assert.equal(findCountryGuide("Japan")?.code, "JP");
  assert.equal(findCountryGuide("  france ")?.code, "FR");
  assert.equal(findCountryGuide("uk")?.code, "GB");
  assert.equal(findCountryGuide("USA")?.code, "US");
  assert.equal(findCountryGuide("Türkiye")?.code, "TR");
  assert.equal(findCountryGuide("Atlantis"), undefined);
  assert.equal(findCountryGuide(""), undefined);
});

test("FIELD_CARD_PRESETS and buildFieldCardDisplay produce clean offline display cards", () => {
  assert.ok(FIELD_CARD_PRESETS.length >= 6);
  for (const preset of FIELD_CARD_PRESETS) {
    assert.equal(EMOJI_PATTERN.test(preset.label), false);
    assert.equal(EMOJI_PATTERN.test(preset.headline), false);
    assert.equal(EMOJI_PATTERN.test(preset.detail), false);
  }

  const preset = FIELD_CARD_PRESETS.find((item) => item.id === "nut-allergy");
  assert.ok(preset);
  const japan = findCountryGuide("JP");
  const france = findCountryGuide("FR");
  assert.ok(japan && france);

  const display = buildFieldCardDisplay(
    {
      presetId: preset.id,
      headline: preset.headline,
      contactName: "Sam",
      contactPhone: "+61 400 000 000",
      bloodType: "O+",
      medications: "EpiPen in daypack",
      notes: "Carry spare inhaler",
    },
    [france, japan],
  );

  assert.equal(display.category, "allergy");
  assert.equal(display.badge, "ALLERGY");
  assert.equal(display.headline, "Severe peanut and tree nut allergy");
  assert.equal(display.detail, preset.detail);
  assert.deepEqual(display.metaLines, [
    "Emergency contact: Sam · +61 400 000 000",
    "Blood type: O+",
    "Medications: EpiPen in daypack",
    "Notes: Carry spare inhaler",
  ]);
  assert.equal(display.countryLines.length, 2);
  assert.equal(display.countryLines[0]?.code, "FR");
  assert.equal(display.countryLines[0]?.emergencyUnified, "112");
  assert.equal(display.countryLines[1]?.code, "JP");
  assert.equal(display.countryLines[1]?.emergencyUnified, undefined);
  assert.equal(display.countryLines[1]?.ambulance, "119");
  assert.ok(display.plainText.includes("[ALLERGY] Severe peanut and tree nut allergy"));
  assert.ok(display.plainText.includes("FR · France: 112 (ambulance 15)"));
  assert.ok(display.plainText.includes("JP · Japan: ambulance 119"));
});
