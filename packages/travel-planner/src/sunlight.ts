// Zero-API astronomical sunrise, sunset and evening golden hour calculations (NOAA solar equations).
import type { Day, Entry, Place, Trip } from "./types.ts";
import { dayDate, isActiveEntry } from "./model.ts";
import { lookupNearestAirportZone } from "./airports.ts";
import { localToUtcMs, zoneOffsetMinutes } from "./timezones.ts";

const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_JD = 2440587.5;
const J2000_JD = 2451545.0;
const DAYS_PER_JULIAN_CENTURY = 36525.0;
const MINUTES_PER_DAY = 1440;
const MINUTES_PER_HOUR = 60;
const SOLAR_NOON_MINUTES = 720;
const MINUTES_PER_DEGREE = 4;
const DEGREES_PER_HOUR = 15;

// Civil sunrise/sunset includes standard atmospheric refraction (-0.566°) plus solar semi-diameter (-0.267°).
const SUNRISE_ELEVATION_DEG = -0.833;
// Evening golden hour begins when the sun drops below +6° elevation above the horizon.
const GOLDEN_HOUR_ELEVATION_DEG = 6;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const STOP_OR_STAY_KINDS: ReadonlySet<Entry["kind"]> = new Set(["stay", "visit", "meal"]);

export interface DaylightInfo {
  sunriseMin: number | null;
  sunsetMin: number | null;
  goldenHourMin: number | null;
  sunriseLabel: string;
  sunsetLabel: string;
  goldenHourLabel: string;
  daylightHours: number;
  polarState?: "polar-day" | "polar-night";
  timeZoneUsed: string;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

interface SolarGeometry {
  eqTimeMin: number;
  declRad: number;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

function wrapDegrees(degrees: number): number {
  const wrapped = degrees % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function normalizeLongitude(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

function wrapMinutes(minutes: number): number {
  const rounded = Math.round(minutes);
  const wrapped = rounded % MINUTES_PER_DAY;
  return wrapped < 0 ? wrapped + MINUTES_PER_DAY : wrapped;
}

function formatClock(minutes: number | null): string {
  if (minutes === null) {
    return "";
  }
  const wrapped = wrapMinutes(minutes);
  const hours = Math.floor(wrapped / MINUTES_PER_HOUR);
  const mins = wrapped % MINUTES_PER_HOUR;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function parseIsoDate(dateIso: string): DateParts | null {
  const match = DATE_PATTERN.exec(dateIso.trim());
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function julianCentury(julianDay: number): number {
  return (julianDay - J2000_JD) / DAYS_PER_JULIAN_CENTURY;
}

// NOAA solar declination (radians) and equation of time (minutes) at the given Julian century.
function computeSolarGeometry(t: number): SolarGeometry {
  const meanLonDeg = wrapDegrees(280.46646 + t * (36000.76983 + 0.0003032 * t));
  const meanAnomalyDeg = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const meanAnomalyRad = toRadians(meanAnomalyDeg);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

  const equationOfCenterDeg =
    Math.sin(meanAnomalyRad) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * meanAnomalyRad) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * meanAnomalyRad) * 0.000289;

  const trueLonDeg = meanLonDeg + equationOfCenterDeg;
  const omegaDeg = 125.04 - 1934.136 * t;
  const apparentLonDeg = trueLonDeg - 0.00569 - 0.00478 * Math.sin(toRadians(omegaDeg));

  const meanObliquityDeg =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const correctedObliquityDeg = meanObliquityDeg + 0.00256 * Math.cos(toRadians(omegaDeg));

  const sinDecl = Math.sin(toRadians(correctedObliquityDeg)) * Math.sin(toRadians(apparentLonDeg));
  const clampedSinDecl = Math.max(-1, Math.min(1, sinDecl));
  const declRad = Math.asin(clampedSinDecl);

  const y = Math.tan(toRadians(correctedObliquityDeg / 2)) ** 2;
  const meanLonRad = toRadians(meanLonDeg);
  const eqTimeRad =
    y * Math.sin(2 * meanLonRad) -
    2 * eccentricity * Math.sin(meanAnomalyRad) +
    4 * eccentricity * y * Math.sin(meanAnomalyRad) * Math.cos(2 * meanLonRad) -
    0.5 * y * y * Math.sin(4 * meanLonRad) -
    1.25 * eccentricity * eccentricity * Math.sin(2 * meanAnomalyRad);

  return {
    eqTimeMin: MINUTES_PER_DEGREE * toDegrees(eqTimeRad),
    declRad,
  };
}

type HourAngleResult =
  | { kind: "ok"; degrees: number }
  | { kind: "always-above" }
  | { kind: "always-below" };

function computeHourAngle(latDeg: number, declRad: number, elevationDeg: number): HourAngleResult {
  const latRad = toRadians(latDeg);
  const denominator = Math.cos(latRad) * Math.cos(declRad);
  const numerator = Math.sin(toRadians(elevationDeg)) - Math.sin(latRad) * Math.sin(declRad);

  if (Math.abs(denominator) < 1e-12) {
    return numerator <= 0 ? { kind: "always-above" } : { kind: "always-below" };
  }

  const cosHa = numerator / denominator;
  if (cosHa <= -1) {
    return { kind: "always-above" };
  }
  if (cosHa >= 1) {
    return { kind: "always-below" };
  }
  return { kind: "ok", degrees: toDegrees(Math.acos(cosHa)) };
}

function refineEventUtcMinutes(
  baseJd: number,
  lonDeg: number,
  latDeg: number,
  elevationDeg: number,
  direction: -1 | 1,
  initialUtcMin: number,
): number | null {
  let utcMin = initialUtcMin;
  for (let pass = 0; pass < 2; pass += 1) {
    const geom = computeSolarGeometry(julianCentury(baseJd + utcMin / MINUTES_PER_DAY));
    const ha = computeHourAngle(latDeg, geom.declRad, elevationDeg);
    if (ha.kind !== "ok") {
      return null;
    }
    const noonUtcMin = SOLAR_NOON_MINUTES - MINUTES_PER_DEGREE * lonDeg - geom.eqTimeMin;
    utcMin = noonUtcMin + direction * MINUTES_PER_DEGREE * ha.degrees;
  }
  return utcMin;
}

function resolveOffset(
  dateIso: string,
  lonDeg: number,
  timeZone?: string,
): { offsetMin: number; timeZoneUsed: string } {
  const trimmed = timeZone?.trim();
  if (trimmed !== undefined && trimmed !== "") {
    const localNoonUtcMs = localToUtcMs(dateIso, "12:00", trimmed);
    if (localNoonUtcMs !== null) {
      const offsetMin = zoneOffsetMinutes(trimmed, localNoonUtcMs);
      if (offsetMin !== null) {
        return { offsetMin, timeZoneUsed: trimmed };
      }
    }
  }

  const offsetHours = Math.round(lonDeg / DEGREES_PER_HOUR);
  const offsetMin = offsetHours * MINUTES_PER_HOUR;
  if (offsetHours === 0) {
    return { offsetMin, timeZoneUsed: "UTC" };
  }
  const sign = offsetHours > 0 ? "+" : "-";
  return { offsetMin, timeZoneUsed: `UTC${sign}${Math.abs(offsetHours)}` };
}

function validPlaceCoord(place: Place | undefined): { lat: number; lon: number } | null {
  if (!place) {
    return null;
  }
  const { lat, lon } = place;
  if (typeof lat !== "number" || typeof lon !== "number") {
    return null;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    return null;
  }
  return { lat, lon: normalizeLongitude(lon) };
}

/** Computes astronomical sunrise, sunset, evening golden hour, and daylight length for a date. */
export function computeDaylight(
  lat: number,
  lon: number,
  dateIso: string,
  timeZone?: string,
): DaylightInfo | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    return null;
  }
  const parts = parseIsoDate(dateIso);
  if (parts === null) {
    return null;
  }

  const normLon = normalizeLongitude(lon);
  const { offsetMin, timeZoneUsed } = resolveOffset(dateIso.trim(), normLon, timeZone);

  const baseJd = Date.UTC(parts.year, parts.month - 1, parts.day) / MS_PER_DAY + UNIX_EPOCH_JD;
  const noonEstimateJd = baseJd + (SOLAR_NOON_MINUTES - offsetMin) / MINUTES_PER_DAY;
  const initialGeom = computeSolarGeometry(julianCentury(noonEstimateJd));
  const initialNoonUtcMin =
    SOLAR_NOON_MINUTES - MINUTES_PER_DEGREE * normLon - initialGeom.eqTimeMin;

  const sunHa = computeHourAngle(lat, initialGeom.declRad, SUNRISE_ELEVATION_DEG);
  if (sunHa.kind === "always-above") {
    return {
      sunriseMin: null,
      sunsetMin: null,
      goldenHourMin: null,
      sunriseLabel: "",
      sunsetLabel: "",
      goldenHourLabel: "",
      daylightHours: 24,
      polarState: "polar-day",
      timeZoneUsed,
    };
  }
  if (sunHa.kind === "always-below") {
    return {
      sunriseMin: null,
      sunsetMin: null,
      goldenHourMin: null,
      sunriseLabel: "",
      sunsetLabel: "",
      goldenHourLabel: "",
      daylightHours: 0,
      polarState: "polar-night",
      timeZoneUsed,
    };
  }

  const approxSunriseUtcMin = initialNoonUtcMin - MINUTES_PER_DEGREE * sunHa.degrees;
  const approxSunsetUtcMin = initialNoonUtcMin + MINUTES_PER_DEGREE * sunHa.degrees;

  const sunriseUtcMin =
    refineEventUtcMinutes(baseJd, normLon, lat, SUNRISE_ELEVATION_DEG, -1, approxSunriseUtcMin) ??
    approxSunriseUtcMin;
  const sunsetUtcMin =
    refineEventUtcMinutes(baseJd, normLon, lat, SUNRISE_ELEVATION_DEG, 1, approxSunsetUtcMin) ??
    approxSunsetUtcMin;

  const goldenHa = computeHourAngle(lat, initialGeom.declRad, GOLDEN_HOUR_ELEVATION_DEG);
  let goldenHourUtcMin: number | null = null;
  if (goldenHa.kind === "ok") {
    const approxGoldenUtcMin = initialNoonUtcMin + MINUTES_PER_DEGREE * goldenHa.degrees;
    goldenHourUtcMin =
      refineEventUtcMinutes(
        baseJd,
        normLon,
        lat,
        GOLDEN_HOUR_ELEVATION_DEG,
        1,
        approxGoldenUtcMin,
      ) ?? approxGoldenUtcMin;
  }

  const sunriseMin = wrapMinutes(sunriseUtcMin + offsetMin);
  const sunsetMin = wrapMinutes(sunsetUtcMin + offsetMin);
  const goldenHourMin =
    goldenHourUtcMin === null ? null : wrapMinutes(goldenHourUtcMin + offsetMin);
  const daylightHours = Math.max(
    0,
    Math.min(24, Math.round(((sunsetUtcMin - sunriseUtcMin) / MINUTES_PER_HOUR) * 10) / 10),
  );

  return {
    sunriseMin,
    sunsetMin,
    goldenHourMin,
    sunriseLabel: formatClock(sunriseMin),
    sunsetLabel: formatClock(sunsetMin),
    goldenHourLabel: formatClock(goldenHourMin),
    daylightHours,
    timeZoneUsed,
  };
}

function validTimeZone(zone: string | undefined, dateIso: string): string | undefined {
  if (zone === undefined) {
    return undefined;
  }
  const candidate = zone.trim();
  if (candidate === "") {
    return undefined;
  }
  return localToUtcMs(dateIso, "12:00", candidate) !== null ? candidate : undefined;
}

/** Resolves daylight information for a scheduled trip day, preferring destination stops/arrivals over departure origins. */
export function dayDaylight(trip: Trip, day: Day): DaylightInfo | null {
  if (day.kind === "bucket") {
    return null;
  }
  const dateIso = dayDate(trip, day.id);
  if (dateIso === "") {
    return null;
  }

  const placeById = new Map<string, Place>();
  for (const place of trip.places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }

  const dayEntries = trip.entries.filter(
    (entry) => entry.dayId === day.id && entry.isIdea !== true && isActiveEntry(trip, entry),
  );

  let coord: { lat: number; lon: number } | null = null;
  let anchorPlaceId: string | undefined;
  let timeZone: string | undefined;

  // Prefer destination stops (stay, visit, meal) and pair only with the same anchor's zone.
  for (const entry of dayEntries) {
    if (!STOP_OR_STAY_KINDS.has(entry.kind) || entry.placeId === undefined) {
      continue;
    }
    const stopCoord = validPlaceCoord(placeById.get(entry.placeId));
    if (stopCoord !== null) {
      coord = stopCoord;
      anchorPlaceId = entry.placeId;
      timeZone = validTimeZone(entry.zone, dateIso);
      break;
    }
  }

  // If the chosen stop has no explicit zone, inherit endZone from a leg arriving at the exact same place.
  if (coord !== null && timeZone === undefined && anchorPlaceId !== undefined) {
    for (const entry of dayEntries) {
      if (entry.kind === "leg" && entry.toPlaceId === anchorPlaceId) {
        const arrivalZone = validTimeZone(entry.endZone, dateIso);
        if (arrivalZone !== undefined) {
          timeZone = arrivalZone;
          break;
        }
      }
    }
  }

  // Fall back to an arriving leg's destination place and endZone.
  if (coord === null) {
    for (const entry of dayEntries) {
      if (entry.kind !== "leg" || entry.toPlaceId === undefined) {
        continue;
      }
      const arrivalCoord = validPlaceCoord(placeById.get(entry.toPlaceId));
      if (arrivalCoord !== null) {
        coord = arrivalCoord;
        anchorPlaceId = entry.toPlaceId;
        timeZone = validTimeZone(entry.endZone, dateIso);
        break;
      }
    }
  }

  // Final fallback: departing leg origin when the day has no destination stops or mapped arrivals.
  if (coord === null) {
    for (const entry of dayEntries) {
      if (entry.kind !== "leg" || entry.placeId === undefined) {
        continue;
      }
      const originCoord = validPlaceCoord(placeById.get(entry.placeId));
      if (originCoord !== null) {
        coord = originCoord;
        anchorPlaceId = entry.placeId;
        timeZone = validTimeZone(entry.zone, dateIso);
        break;
      }
    }
  }

  if (coord === null) {
    return null;
  }
  const resolvedZone = timeZone ?? lookupNearestAirportZone(coord.lat, coord.lon);
  return computeDaylight(coord.lat, coord.lon, dateIso, resolvedZone);
}
