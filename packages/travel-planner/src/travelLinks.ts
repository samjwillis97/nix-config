// Pure deep-link builders for external hotel and flight search providers.

import { lookupAirportByCity, lookupAirportByCode } from "./airports.ts";
import { computeDayLabels } from "./dayLabels.ts";
import { dayDate } from "./model.ts";
import type { Entry, Trip } from "./types.ts";

export interface ExternalSearchLink {
  id: "google-hotels" | "booking" | "airbnb" | "google-flights";
  label: string;
  url: string;
  hint?: string;
}

export interface StaySearchContext {
  city: string;
  checkIn?: string;
  checkOut?: string;
  nights?: number;
  adults?: number;
  currency?: string;
}

export interface FlightSearchContext {
  from: string;
  to: string;
  fromCode?: string;
  toCode?: string;
  departDate?: string;
  returnDate?: string;
  adults?: number;
  currency?: string;
}

const DEFAULT_ADULTS = 2;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ROUTE_ARROW_PATTERN = /^(.+?)\s*(?:→|->|\bto\b)\s*(.+)$/i;
const PAREN_IATA_PATTERN = /\(([A-Z]{3})\)/;
const DAY_TITLE_PREFIX_PATTERN =
  /^(?:day\s+\d+|transit|travel|fly|flight|before|after)\s*[·•:\-–—]\s*/i;
const DAY_GENERIC_TITLE_PATTERN = /^(?:day\s+\d+|transit|travel|ideas|before|after)$/i;
const DAY_TITLE_NOISE_SUFFIX_PATTERN =
  /\s*(?:[-–—·•:]\s*|\s+)(?:arrival|arrive|departure|depart|explore|day|check[-\s]?in|check[-\s]?out|rest|free(?:\s+day)?|morning|afternoon|evening)$/i;
const MS_PER_DAY = 86_400_000;

const GOOGLE_HOTELS_BASE = "https://www.google.com/travel/search";
const BOOKING_SEARCH_BASE = "https://www.booking.com/searchresults.html";
const AIRBNB_SEARCH_BASE = "https://www.airbnb.com/s";
const GOOGLE_FLIGHTS_BASE = "https://www.google.com/travel/flights";

function parseIsoUtc(date: string): number | undefined {
  const match = ISO_DATE_PATTERN.exec(date);
  if (match === null) {
    return undefined;
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? ms : undefined;
}

function formatIsoUtc(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDaysIso(date: string, days: number): string | undefined {
  const ms = parseIsoUtc(date);
  if (ms === undefined) {
    return undefined;
  }
  return formatIsoUtc(ms + days * MS_PER_DAY);
}

function diffDaysIso(start: string, end: string): number | undefined {
  const startMs = parseIsoUtc(start);
  const endMs = parseIsoUtc(end);
  if (startMs === undefined || endMs === undefined) {
    return undefined;
  }
  return Math.round((endMs - startMs) / MS_PER_DAY);
}

function cleanCityCandidate(raw: string): string {
  let text = raw.trim();
  let previous = "";
  while (text !== previous) {
    previous = text;
    text = text.replace(DAY_TITLE_PREFIX_PATTERN, "").trim();
  }
  if (text === "" || DAY_GENERIC_TITLE_PATTERN.test(text)) {
    return "";
  }
  // Drop parenthetical annotations like "(arrive late)" or "(2 nights)".
  text = text.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  // Drop trailing generic labels without harming multi-word city names.
  let stripped = text;
  previous = "";
  while (stripped !== previous) {
    previous = stripped;
    stripped = stripped.replace(DAY_TITLE_NOISE_SUFFIX_PATTERN, "").trim();
  }
  return stripped || text;
}

function extractCityFromRoute(text: string): { from: string; to: string } | null {
  const cleaned = text.replace(DAY_TITLE_PREFIX_PATTERN, "").trim();
  const match = ROUTE_ARROW_PATTERN.exec(cleaned);
  if (match === null) {
    return null;
  }
  const from = cleanCityCandidate(match[1]);
  const to = cleanCityCandidate(match[2]);
  if (from === "" || to === "") {
    return null;
  }
  return { from, to };
}

function cityFromPlaceNameOrAddress(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") {
    return "";
  }
  const parenCode = PAREN_IATA_PATTERN.exec(trimmed);
  if (parenCode !== null) {
    const airport = lookupAirportByCode(parenCode[1]);
    if (airport !== undefined) {
      return airport.city;
    }
  }
  const direct = lookupAirportByCity(trimmed);
  if (direct !== undefined) {
    return direct.city;
  }
  const parts = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  for (let idx = parts.length - 1; idx >= 0; idx -= 1) {
    const airport = lookupAirportByCity(parts[idx]);
    if (airport !== undefined) {
      return airport.city;
    }
  }
  return "";
}

function inferCityFromDayPlaces(trip: Trip, dayId: string): string {
  const entries = trip.entries.filter(
    (entry) => entry.dayId === dayId && entry.placeId !== undefined,
  );
  for (const entry of entries) {
    const place = trip.places.find((candidate) => candidate.id === entry.placeId);
    if (place === undefined) {
      continue;
    }
    if (place.address !== undefined) {
      const fromAddress = cityFromPlaceNameOrAddress(place.address);
      if (fromAddress !== "") {
        return fromAddress;
      }
    }
    const fromName = cityFromPlaceNameOrAddress(place.name);
    if (fromName !== "") {
      return fromName;
    }
  }
  return "";
}

function inferSingleDayCity(
  trip: Trip,
  dayId: string,
  labels: ReturnType<typeof computeDayLabels>,
): string {
  const day = trip.days.find((candidate) => candidate.id === dayId);
  if (day === undefined || day.kind === "bucket") {
    return "";
  }
  const label = labels.get(day.id);
  const rawTitle = label !== undefined && label.chipLabel !== "" ? label.chipLabel : day.title;
  const route = extractCityFromRoute(rawTitle);
  if (route !== null) {
    const airport = lookupAirportByCode(route.to);
    return airport !== undefined ? airport.city : route.to;
  }
  const fromTitle = cleanCityCandidate(rawTitle);
  if (fromTitle !== "") {
    const airport = lookupAirportByCode(fromTitle);
    return airport !== undefined ? airport.city : fromTitle;
  }
  return inferCityFromDayPlaces(trip, dayId);
}

function normalizeCityKey(city: string): string {
  return city
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizeAdults(adults: number | undefined): number {
  if (adults === undefined || !Number.isFinite(adults) || adults < 1) {
    return DEFAULT_ADULTS;
  }
  return Math.max(1, Math.round(adults));
}

function normalizeCurrency(currency: string | undefined): string | undefined {
  const trimmed = currency?.trim().toUpperCase() ?? "";
  return trimmed !== "" ? trimmed : undefined;
}

function formatStayHint(ctx: StaySearchContext, adults: number): string | undefined {
  const parts: string[] = [];
  if (ctx.checkIn !== undefined && ctx.checkOut !== undefined) {
    parts.push(`${ctx.checkIn} → ${ctx.checkOut}`);
  }
  if (ctx.nights !== undefined && ctx.nights > 0) {
    parts.push(`${ctx.nights} ${ctx.nights === 1 ? "night" : "nights"}`);
  }
  parts.push(`${adults} ${adults === 1 ? "adult" : "adults"}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function resolveAirportEndpoint(raw: string): { label: string; code?: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { label: "" };
  }
  const parenCode = PAREN_IATA_PATTERN.exec(trimmed);
  if (parenCode !== null) {
    const airport = lookupAirportByCode(parenCode[1]);
    if (airport !== undefined) {
      return { label: airport.city, code: airport.code };
    }
  }
  const byCode = lookupAirportByCode(trimmed);
  if (byCode !== undefined) {
    return { label: byCode.code, code: byCode.code };
  }
  const byCity = lookupAirportByCity(trimmed);
  if (byCity !== undefined) {
    return { label: trimmed, code: byCity.code };
  }
  return { label: trimmed };
}

function resolvePlaceEndpoint(
  trip: Trip,
  placeId: string | undefined,
): { label: string; code?: string } {
  if (placeId === undefined) {
    return { label: "" };
  }
  const place = trip.places.find((candidate) => candidate.id === placeId);
  if (place === undefined) {
    return { label: "" };
  }
  const fromName = resolveAirportEndpoint(place.name);
  if (fromName.code !== undefined) {
    return fromName;
  }
  if (place.address !== undefined) {
    const city = cityFromPlaceNameOrAddress(place.address);
    if (city !== "") {
      return resolveAirportEndpoint(city);
    }
  }
  return { label: place.name };
}

// Derives hotel search city, check-in, check-out, nights, and currency for a trip day.
export function deriveStaySearchContext(trip: Trip, dayId: string): StaySearchContext {
  const dayIndex = trip.days.findIndex((day) => day.id === dayId);
  const currency = normalizeCurrency(trip.currency);
  if (dayIndex === -1) {
    return {
      city: "",
      ...(currency !== undefined ? { currency } : {}),
    };
  }

  const labels = computeDayLabels(trip);
  let city = inferSingleDayCity(trip, dayId, labels);
  if (city === "") {
    for (let idx = dayIndex - 1; idx >= 0; idx -= 1) {
      const prev = trip.days[idx];
      if (prev.kind === "bucket") {
        continue;
      }
      const prevCity = inferSingleDayCity(trip, prev.id, labels);
      if (prevCity !== "") {
        city = prevCity;
        break;
      }
    }
  }

  const rawCheckIn = dayDate(trip, dayId);
  const checkIn = rawCheckIn !== "" ? rawCheckIn : undefined;
  let checkOut: string | undefined;
  let nights: number | undefined;

  if (checkIn !== undefined) {
    let stayDays = 1;
    if (city !== "") {
      const targetKey = normalizeCityKey(city);
      for (let idx = dayIndex + 1; idx < trip.days.length; idx += 1) {
        const nextDay = trip.days[idx];
        if (nextDay.kind === "bucket") {
          break;
        }
        const nextCity = inferSingleDayCity(trip, nextDay.id, labels);
        if (nextCity === "" || normalizeCityKey(nextCity) !== targetKey) {
          break;
        }
        stayDays += 1;
      }
    }
    checkOut = addDaysIso(checkIn, stayDays);
    if (checkOut !== undefined) {
      const diff = diffDaysIso(checkIn, checkOut);
      if (diff !== undefined && diff > 0) {
        nights = diff;
      }
    }
  }

  return {
    city,
    ...(checkIn !== undefined ? { checkIn } : {}),
    ...(checkOut !== undefined ? { checkOut } : {}),
    ...(nights !== undefined ? { nights } : {}),
    ...(currency !== undefined ? { currency } : {}),
  };
}

// Builds pre-filled Google Hotels, Booking.com, and Airbnb deep links for a stay search.
export function buildHotelSearchLinks(ctx: StaySearchContext): ExternalSearchLink[] {
  const city = ctx.city.trim();
  if (city === "") {
    return [];
  }
  const adults = normalizeAdults(ctx.adults);
  const currency = normalizeCurrency(ctx.currency);
  const checkIn = ctx.checkIn?.trim() || undefined;
  const checkOut = ctx.checkOut?.trim() || undefined;
  const hint = formatStayHint({ ...ctx, checkIn, checkOut }, adults);

  const googleParams = new URLSearchParams();
  googleParams.set("q", `hotels in ${city}`);
  if (checkIn !== undefined) {
    googleParams.set("checkin", checkIn);
  }
  if (checkOut !== undefined) {
    googleParams.set("checkout", checkOut);
  }
  if (currency !== undefined) {
    googleParams.set("curr", currency);
  }

  const bookingParams = new URLSearchParams();
  bookingParams.set("ss", city);
  if (checkIn !== undefined) {
    bookingParams.set("checkin", checkIn);
  }
  if (checkOut !== undefined) {
    bookingParams.set("checkout", checkOut);
  }
  bookingParams.set("group_adults", String(adults));
  bookingParams.set("no_rooms", "1");
  if (currency !== undefined) {
    bookingParams.set("selected_currency", currency);
  }

  const airbnbParams = new URLSearchParams();
  if (checkIn !== undefined) {
    airbnbParams.set("checkin", checkIn);
  }
  if (checkOut !== undefined) {
    airbnbParams.set("checkout", checkOut);
  }
  airbnbParams.set("adults", String(adults));

  return [
    {
      id: "google-hotels",
      label: "Google Hotels",
      url: `${GOOGLE_HOTELS_BASE}?${googleParams.toString()}`,
      ...(hint !== undefined ? { hint } : {}),
    },
    {
      id: "booking",
      label: "Booking.com",
      url: `${BOOKING_SEARCH_BASE}?${bookingParams.toString()}`,
      ...(hint !== undefined ? { hint } : {}),
    },
    {
      id: "airbnb",
      label: "Airbnb",
      url: `${AIRBNB_SEARCH_BASE}/${encodeURIComponent(city)}/homes?${airbnbParams.toString()}`,
      ...(hint !== undefined ? { hint } : {}),
    },
  ];
}

// Derives origin, destination, optional IATA codes, date, and currency for a flight search.
export function deriveFlightSearchContext(
  trip: Trip,
  dayId: string,
  entry?: Entry,
): FlightSearchContext {
  const dayIndex = trip.days.findIndex((day) => day.id === dayId);
  const currency = normalizeCurrency(trip.currency);

  let from = "";
  let to = "";
  let fromCode: string | undefined;
  let toCode: string | undefined;

  if (entry !== undefined) {
    const startPlace = resolvePlaceEndpoint(trip, entry.placeId);
    const endPlace = resolvePlaceEndpoint(trip, entry.toPlaceId);
    if (startPlace.label !== "") {
      from = startPlace.label;
      fromCode = startPlace.code;
    }
    if (endPlace.label !== "") {
      to = endPlace.label;
      toCode = endPlace.code;
    }
    if (from === "" || to === "") {
      const entryRoute = extractCityFromRoute(entry.title);
      if (entryRoute !== null) {
        if (from === "") {
          const resolved = resolveAirportEndpoint(entryRoute.from);
          from = resolved.label;
          fromCode = fromCode ?? resolved.code;
        }
        if (to === "") {
          const resolved = resolveAirportEndpoint(entryRoute.to);
          to = resolved.label;
          toCode = toCode ?? resolved.code;
        }
      }
    }
  }

  if (dayIndex !== -1 && (from === "" || to === "")) {
    const labels = computeDayLabels(trip);
    const day = trip.days[dayIndex];
    const label = labels.get(day.id);
    const rawTitle = label !== undefined && label.chipLabel !== "" ? label.chipLabel : day.title;
    const dayRoute = extractCityFromRoute(rawTitle);
    if (dayRoute !== null) {
      if (from === "") {
        const resolved = resolveAirportEndpoint(dayRoute.from);
        from = resolved.label;
        fromCode = fromCode ?? resolved.code;
      }
      if (to === "") {
        const resolved = resolveAirportEndpoint(dayRoute.to);
        to = resolved.label;
        toCode = toCode ?? resolved.code;
      }
    } else {
      const currentCity = inferSingleDayCity(trip, dayId, labels);
      let prevCity = "";
      for (let idx = dayIndex - 1; idx >= 0; idx -= 1) {
        const prev = trip.days[idx];
        if (prev.kind === "bucket") {
          continue;
        }
        const candidate = inferSingleDayCity(trip, prev.id, labels);
        if (candidate !== "") {
          prevCity = candidate;
          break;
        }
      }
      if (to === "" && currentCity !== "") {
        const resolved = resolveAirportEndpoint(currentCity);
        to = resolved.label;
        toCode = toCode ?? resolved.code;
      }
      if (from === "" && prevCity !== "" && normalizeCityKey(prevCity) !== normalizeCityKey(to)) {
        const resolved = resolveAirportEndpoint(prevCity);
        from = resolved.label;
        fromCode = fromCode ?? resolved.code;
      }
    }
  }

  const rawDayDate = dayIndex !== -1 ? dayDate(trip, dayId) : "";
  const departDate = entry?.date ?? (rawDayDate !== "" ? rawDayDate : undefined);

  return {
    from,
    to,
    ...(fromCode !== undefined ? { fromCode } : {}),
    ...(toCode !== undefined ? { toCode } : {}),
    ...(departDate !== undefined ? { departDate } : {}),
    ...(currency !== undefined ? { currency } : {}),
  };
}

// Builds a pre-filled Google Flights deep link supporting one-way, round-trip, codes, and adults.
export function buildFlightSearchLinks(ctx: FlightSearchContext): ExternalSearchLink[] {
  const fromTerm = ctx.fromCode?.trim().toUpperCase() || ctx.from.trim();
  const toTerm = ctx.toCode?.trim().toUpperCase() || ctx.to.trim();
  if (fromTerm === "" && toTerm === "") {
    return [];
  }

  const departDate = ctx.departDate?.trim() || undefined;
  const returnDate = ctx.returnDate?.trim() || undefined;
  const currency = normalizeCurrency(ctx.currency);
  const adults =
    ctx.adults !== undefined && Number.isFinite(ctx.adults) && ctx.adults >= 1
      ? Math.round(ctx.adults)
      : undefined;

  const queryParts: string[] = ["Flights"];
  if (toTerm !== "") {
    queryParts.push("to", toTerm);
  }
  if (fromTerm !== "") {
    queryParts.push("from", fromTerm);
  }
  if (departDate !== undefined) {
    queryParts.push("on", departDate);
  }
  if (returnDate !== undefined) {
    queryParts.push("through", returnDate);
  }
  if (adults !== undefined && adults > 1) {
    queryParts.push("for", String(adults), "adults");
  }

  const params = new URLSearchParams();
  params.set("q", queryParts.join(" "));
  if (currency !== undefined) {
    params.set("curr", currency);
  }

  const hintParts: string[] = [];
  if (fromTerm !== "" && toTerm !== "") {
    hintParts.push(`${fromTerm} → ${toTerm}`);
  }
  if (departDate !== undefined) {
    hintParts.push(returnDate !== undefined ? `${departDate} ↔ ${returnDate}` : departDate);
  }
  if (adults !== undefined && adults > 1) {
    hintParts.push(`${adults} adults`);
  }

  return [
    {
      id: "google-flights",
      label: "Google Flights",
      url: `${GOOGLE_FLIGHTS_BASE}?${params.toString()}`,
      ...(hintParts.length > 0 ? { hint: hintParts.join(" · ") } : {}),
    },
  ];
}
