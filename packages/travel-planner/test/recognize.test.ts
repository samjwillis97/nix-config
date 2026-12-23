// Tests the pure travel text recognizers for map links, @ mentions and
// plain-prose suggestion extraction using deterministic direct calls.
import test from "node:test";
import assert from "node:assert/strict";
import {
  detectAtQuery,
  inferCaptureKind,
  normalizeSoftTime,
  parseMapUrl,
  recognizeSuggestions,
} from "../src/recognize.ts";

test("parseMapUrl extracts Google Maps @ coordinates and place labels", () => {
  assert.deepEqual(
    parseMapUrl("https://www.google.com/maps/place/Eiffel+Tower/@48.8584,2.2945,17z"),
    { lat: 48.8584, lon: 2.2945, label: "Eiffel Tower" },
  );
  assert.deepEqual(parseMapUrl("https://www.google.com/maps/@48.8566,2.3522,15z/data=!3m1"), {
    lat: 48.8566,
    lon: 2.3522,
  });
});

test("parseMapUrl extracts Google Maps query and ll coordinates", () => {
  assert.deepEqual(parseMapUrl("https://www.google.com/maps/search/?api=1&q=48.8566,2.3522"), {
    lat: 48.8566,
    lon: 2.3522,
  });
  assert.deepEqual(parseMapUrl("https://www.google.com/maps/?q=48.8566%2C2.3522%20(Paris)"), {
    lat: 48.8566,
    lon: 2.3522,
    label: "Paris",
  });
  assert.deepEqual(parseMapUrl("https://maps.google.com/?ll=48.8566,2.3522"), {
    lat: 48.8566,
    lon: 2.3522,
  });
});

test("parseMapUrl extracts OpenStreetMap hash and marker coordinates", () => {
  assert.deepEqual(parseMapUrl("https://www.openstreetmap.org/#map=15/48.8566/2.3522"), {
    lat: 48.8566,
    lon: 2.3522,
  });
  assert.deepEqual(parseMapUrl("https://www.openstreetmap.org/?mlat=48.8566&mlon=2.3522"), {
    lat: 48.8566,
    lon: 2.3522,
  });
  assert.deepEqual(
    parseMapUrl(
      "https://www.openstreetmap.org/?mlon=-73.9857&mlat=40.7484#map=16/40.7484/-73.9857",
    ),
    { lat: 40.7484, lon: -73.9857 },
  );
});

test("parseMapUrl extracts Apple Maps ll coordinates with q label", () => {
  assert.deepEqual(parseMapUrl("https://maps.apple.com/?ll=48.8566,2.3522&q=Eiffel+Tower"), {
    lat: 48.8566,
    lon: 2.3522,
    label: "Eiffel Tower",
  });
});

test("parseMapUrl accepts plain coordinate pairs and boundary values", () => {
  assert.deepEqual(parseMapUrl("48.8566, 2.3522"), {
    lat: 48.8566,
    lon: 2.3522,
  });
  assert.deepEqual(parseMapUrl("-33.8688, 151.2093"), {
    lat: -33.8688,
    lon: 151.2093,
  });
  assert.deepEqual(parseMapUrl("90, -180"), { lat: 90, lon: -180 });
  assert.deepEqual(parseMapUrl("-90, 180"), { lat: -90, lon: 180 });
});

test("parseMapUrl rejects invalid ranges and non-coordinate text", () => {
  assert.equal(parseMapUrl("91, 0"), null);
  assert.equal(parseMapUrl("0, 181"), null);
  assert.equal(parseMapUrl("https://www.google.com/maps/@95,10,15z"), null);
  assert.equal(parseMapUrl("https://maps.google.com/?ll=0,200"), null);
  assert.equal(parseMapUrl("https://www.openstreetmap.org/#map=15/100/0"), null);
  assert.equal(parseMapUrl("Meet under the big clock"), null);
  assert.equal(parseMapUrl(""), null);
});

test("detectAtQuery finds an active mention before the cursor", () => {
  assert.deepEqual(detectAtQuery("Meet @eiff", 10), {
    start: 5,
    end: 10,
    query: "eiff",
  });
  assert.deepEqual(detectAtQuery("@louvre then", 7), {
    start: 0,
    end: 7,
    query: "louvre",
  });
  assert.deepEqual(detectAtQuery("@Eiffel Tow", 11), {
    start: 0,
    end: 11,
    query: "Eiffel Tow",
  });
});

test("detectAtQuery handles empty trimmed queries and earlier text", () => {
  assert.deepEqual(detectAtQuery("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(detectAtQuery("hi @ ", 5), { start: 3, end: 5, query: "" });
  assert.deepEqual(detectAtQuery("go (@par", 8), {
    start: 4,
    end: 8,
    query: "par",
  });
  assert.deepEqual(detectAtQuery("old @one now @two", 17), {
    start: 13,
    end: 17,
    query: "two",
  });
});

test("detectAtQuery ignores emails, missing mentions and multiline text", () => {
  assert.equal(detectAtQuery("foo@bar.com", 11), null);
  assert.equal(detectAtQuery("a@b", 3), null);
  assert.equal(detectAtQuery("no mention here", 15), null);
  assert.equal(detectAtQuery("@only", 0), null);
  assert.equal(detectAtQuery("@foo\nbar", 8), null);
  assert.equal(detectAtQuery("", 0), null);
});

test("recognizeSuggestions extracts time, duration, cost and booked", () => {
  const suggestions = recognizeSuggestions("Meet at 2:30pm (~90m) €22 booked", "EUR");
  assert.deepEqual(suggestions, [
    { kind: "time", label: "2:30pm", value: "14:30" },
    { kind: "duration", label: "90m", minutes: 90 },
    { kind: "cost", label: "€22", amount: "22", currency: "EUR" },
    { kind: "booked", label: "booked", value: true },
  ]);
});

test("recognizeSuggestions extracts soft time, duration and hedge", () => {
  const suggestions = recognizeSuggestions("Afternoon walk, 1.5h, maybe if it rains", "EUR");
  assert.deepEqual(suggestions, [
    { kind: "softTime", label: "Afternoon", value: "afternoon" },
    { kind: "duration", label: "1.5h", minutes: 90 },
    { kind: "hedge", label: "maybe", reason: "maybe" },
  ]);
});

test("recognizeSuggestions parses 12h and 24h times", () => {
  const cases: Array<[string, string]> = [
    ["2pm", "14:00"],
    ["9:30am", "09:30"],
    ["18:00", "18:00"],
    ["12am", "00:00"],
    ["12pm", "12:00"],
    ["9:30", "09:30"],
  ];
  for (const [text, expected] of cases) {
    const time = recognizeSuggestions(text, "EUR").find((suggestion) => suggestion.kind === "time");
    assert.ok(time);
    assert.equal(time.kind === "time" ? time.value : "", expected);
  }
  assert.deepEqual(recognizeSuggestions("25:00 and 13pm", "EUR"), []);
});

test("recognizeSuggestions parses soft time windows", () => {
  for (const word of ["morning", "afternoon", "evening", "night"]) {
    const suggestions = recognizeSuggestions(`Walk in the ${word}`, "EUR");
    assert.deepEqual(suggestions, [{ kind: "softTime", label: word, value: word }]);
  }
});

test("recognizeSuggestions parses duration formats", () => {
  const cases: Array<[string, number]> = [
    ["90m", 90],
    ["45 min", 45],
    ["1.5h", 90],
    ["2 hours", 120],
    ["1h 30m", 90],
  ];
  for (const [text, minutes] of cases) {
    const suggestion = recognizeSuggestions(`Stay ${text}`, "EUR").find(
      (item) => item.kind === "duration",
    );
    assert.ok(suggestion);
    assert.equal(suggestion.kind === "duration" ? suggestion.minutes : -1, minutes);
  }
});

test("recognizeSuggestions parses currency symbol costs", () => {
  const cases: Array<[string, string, string]> = [
    ["€22", "22", "EUR"],
    ["$45.50", "45.50", "USD"],
    ["¥1800", "1800", "JPY"],
    ["£12", "12", "GBP"],
  ];
  for (const [text, amount, currency] of cases) {
    const suggestions = recognizeSuggestions(`Pay ${text}`, currency);
    assert.deepEqual(suggestions, [{ kind: "cost", label: text, amount, currency }]);
  }
});

test("recognizeSuggestions recognizes booked words and hedges", () => {
  for (const word of ["booked", "Confirmed", "RESERVED"]) {
    const suggestions = recognizeSuggestions(`Hotel ${word}`, "EUR");
    assert.equal(suggestions.length, 1);
    assert.deepEqual(suggestions[0], {
      kind: "booked",
      label: word,
      value: true,
    });
  }

  const hedges: Array<[string, string]> = [
    ["if it rains", "if it rains"],
    ["rainy", "rainy"],
    ["maybe", "maybe"],
    ["backup", "backup"],
    ["or instead", "or instead"],
  ];
  for (const [text, reason] of hedges) {
    const suggestions = recognizeSuggestions(`Plan ${text}`, "EUR");
    assert.deepEqual(suggestions, [{ kind: "hedge", label: text, reason }]);
  }
});

test("recognizeSuggestions dedupes by kind and ignores empty text", () => {
  const suggestions = recognizeSuggestions("2pm 3pm €10 $20 booked confirmed maybe backup", "EUR");
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.kind),
    ["time", "cost", "booked", "hedge"],
  );
  assert.equal(suggestions[0].kind === "time" ? suggestions[0].value : "", "14:00");
  assert.equal(suggestions[1].kind === "cost" ? suggestions[1].amount : "", "10");
});

test("recognizeSuggestions returns nothing for empty or quiet text", () => {
  assert.deepEqual(recognizeSuggestions("", "EUR"), []);
  assert.deepEqual(recognizeSuggestions("   \n\t ", "EUR"), []);
  assert.deepEqual(recognizeSuggestions("Stroll through the old town", "EUR"), []);
});

test("normalizeSoftTime canonicalizes legacy late to night", () => {
  assert.equal(normalizeSoftTime("late"), "night");
  assert.equal(normalizeSoftTime("  Late "), "night");
  assert.equal(normalizeSoftTime("Night"), "night");
  assert.equal(normalizeSoftTime("morning"), "morning");
  assert.deepEqual(recognizeSuggestions("Jazz bar late", "EUR"), [
    { kind: "softTime", label: "late", value: "night" },
  ]);
});

test("inferCaptureKind detects stays and transit legs without false positives", () => {
  assert.deepEqual(inferCaptureKind("Check-in Hotel Bairro Alto €180"), { kind: "stay" });
  assert.deepEqual(inferCaptureKind("Hotel Paris Lafayette"), { kind: "stay" });
  assert.deepEqual(inferCaptureKind("Check-out Airbnb 11:00"), { kind: "stay" });
  assert.deepEqual(inferCaptureKind("Book hostel in Porto"), { kind: "stay" });

  assert.deepEqual(inferCaptureKind("tram 28 ride 30m €3"), { kind: "leg", mode: "train" });
  assert.deepEqual(inferCaptureKind("train to Lyon 2h"), { kind: "leg", mode: "train" });
  assert.deepEqual(inferCaptureKind("Eurostar 09:00"), { kind: "leg", mode: "train" });
  assert.deepEqual(inferCaptureKind("flight AF123 to Lisbon"), { kind: "leg", mode: "flight" });
  assert.deepEqual(inferCaptureKind("Check-in for flight to Rome"), {
    kind: "leg",
    mode: "flight",
  });
  assert.deepEqual(inferCaptureKind("bus to Hotel Bairro Alto"), { kind: "leg", mode: "bus" });
  assert.deepEqual(inferCaptureKind("ferry to Capri 45m"), { kind: "leg", mode: "ferry" });
  assert.deepEqual(inferCaptureKind("taxi to airport"), { kind: "leg", mode: "drive" });
  assert.deepEqual(inferCaptureKind("walk to Gare de Lyon 20m"), { kind: "leg", mode: "walk" });
  assert.deepEqual(inferCaptureKind("cycle to Belém 35m"), { kind: "leg", mode: "cycle" });

  // Non-stay / non-leg prose stays neutral (null).
  assert.equal(inferCaptureKind("Coffee at hotel lobby"), null);
  assert.equal(inferCaptureKind("Morning walk along the river"), null);
  assert.equal(inferCaptureKind("Lunch near the train station"), null);
  assert.equal(inferCaptureKind("Visit Louvre Museum 2pm"), null);
  assert.equal(inferCaptureKind(""), null);
});
