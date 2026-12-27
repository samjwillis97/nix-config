// Tests offline global airport lookup and endpoint enrichment helpers.
import test from "node:test";
import assert from "node:assert/strict";
import {
  lookupAirportByCity,
  lookupAirportByCode,
  lookupNearestAirportZone,
  resolveFlightEndpoint,
} from "../src/airports.ts";
import { isValidTimeZone } from "../src/model.ts";

const REQUIRED_CODES = [
  "SYD",
  "MEL",
  "BNE",
  "PER",
  "AKL",
  "SIN",
  "KUL",
  "BKK",
  "NRT",
  "HND",
  "KIX",
  "ICN",
  "HKG",
  "TPE",
  "DEL",
  "BOM",
  "DXB",
  "DOH",
  "AUH",
  "IST",
  "LHR",
  "LGW",
  "CDG",
  "ORY",
  "AMS",
  "FRA",
  "MUC",
  "ZRH",
  "GVA",
  "VIE",
  "BUD",
  "PRG",
  "BEG",
  "INI",
  "SOF",
  "SKP",
  "TIA",
  "SJJ",
  "TGD",
  "OTP",
  "ZAG",
  "LJU",
  "BTS",
  "RIX",
  "TLL",
  "VNO",
  "FCO",
  "MXP",
  "VCE",
  "BCN",
  "MAD",
  "LIS",
  "OPO",
  "ATH",
  "DUB",
  "CPH",
  "ARN",
  "OSL",
  "HEL",
  "WAW",
  "JFK",
  "EWR",
  "LGA",
  "BOS",
  "IAD",
  "ORD",
  "ATL",
  "MIA",
  "DFW",
  "DEN",
  "LAX",
  "SFO",
  "SEA",
  "HNL",
  "YVR",
  "YYZ",
  "YUL",
  "MEX",
  "GRU",
  "EZE",
  "SCL",
  "BOG",
  "JNB",
  "CPT",
  "CAI",
];

test("lookupAirportByCode resolves all major global airports with valid coordinates and timezones", () => {
  for (const code of REQUIRED_CODES) {
    const info = lookupAirportByCode(code);
    assert.ok(info !== undefined, `missing airport code ${code}`);
    assert.equal(info.code, code);
    assert.ok(info.name.length > 0, `empty name for ${code}`);
    assert.ok(info.city.length > 0, `empty city for ${code}`);
    assert.ok(info.lat >= -90 && info.lat <= 90, `invalid lat for ${code}`);
    assert.ok(info.lon >= -180 && info.lon <= 180, `invalid lon for ${code}`);
    assert.equal(isValidTimeZone(info.zone), true, `invalid timezone ${info.zone} for ${code}`);
  }
});

test("lookupAirportByCode is case-insensitive and trimmed", () => {
  const syd = lookupAirportByCode("  syd ");
  assert.ok(syd !== undefined);
  assert.equal(syd.code, "SYD");
  assert.equal(syd.zone, "Australia/Sydney");
  assert.equal(lookupAirportByCode("ZZZ"), undefined);
  assert.equal(lookupAirportByCode("SY"), undefined);
});

test("lookupAirportByCity is case-insensitive, accent-folded, and prefers primary hub", () => {
  assert.equal(lookupAirportByCity("  paris ")?.code, "CDG");
  assert.equal(lookupAirportByCity("London")?.code, "LHR");
  assert.equal(lookupAirportByCity("tokyo")?.code, "NRT");
  assert.equal(lookupAirportByCity("Zürich")?.code, "ZRH");
  assert.equal(lookupAirportByCity("São Paulo")?.code, "GRU");
  assert.equal(lookupAirportByCity("Paris, France")?.code, "CDG");
  assert.equal(lookupAirportByCity("New York City")?.code, "JFK");
  assert.equal(lookupAirportByCity("Nonexistentville"), undefined);
});

test("resolveFlightEndpoint enriches missing fields without overwriting caller values", () => {
  const fromCode = resolveFlightEndpoint({ code: "syd" });
  assert.equal(fromCode.code, "SYD");
  assert.equal(fromCode.name, "Sydney Kingsford Smith Airport");
  assert.equal(fromCode.zone, "Australia/Sydney");
  assert.ok(typeof fromCode.lat === "number" && typeof fromCode.lon === "number");

  const fromCity = resolveFlightEndpoint({ name: "Paris" });
  assert.equal(fromCity.name, "Paris");
  assert.equal(fromCity.code, "CDG");
  assert.equal(fromCity.zone, "Europe/Paris");

  const preserved = resolveFlightEndpoint({
    name: "CDG",
    lat: 49.01,
    lon: 2.55,
    zone: "UTC",
  });
  assert.equal(preserved.name, "CDG");
  assert.equal(preserved.code, "CDG");
  assert.equal(preserved.lat, 49.01);
  assert.equal(preserved.lon, 2.55);
  assert.equal(preserved.zone, "UTC");

  const unknown = resolveFlightEndpoint({ name: "Mystery Strip" });
  assert.deepEqual(unknown, { name: "Mystery Strip" });
});

test("lookupNearestAirportZone resolves Niš Serbia to Europe/Belgrade", () => {
  assert.equal(lookupNearestAirportZone(43.32, 21.9), "Europe/Belgrade");
  assert.equal(lookupNearestAirportZone(44.81, 20.46), "Europe/Belgrade");
  assert.equal(lookupNearestAirportZone(42.6977, 23.3219), "Europe/Sofia");
  assert.equal(lookupNearestAirportZone(46.0569, 14.5058), "Europe/Ljubljana");
  assert.equal(lookupNearestAirportZone(41.9981, 21.4254), "Europe/Skopje");
});
