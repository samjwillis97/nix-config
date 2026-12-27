// Offline booking-window radar, pre-trip & packing checklist generators, and .ics alarm export.
import { detectTripCountries } from "./countryGuide.ts";
import { isTransitDay } from "./dayLabels.ts";
import { dayDate, isActiveEntry } from "./model.ts";
import type { ChecklistItem, Entry, Place, Trip } from "./types.ts";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const ICS_CRLF = "\r\n";
const ICS_MAX_LINE_OCTETS = 75;
const ICS_CONTINUATION_PREFIX = " ";
const TEXT_ENCODER = new TextEncoder();

const URGENT_MAX_DAYS = 7;
const SOON_MAX_DAYS = 21;
const MIN_PACKING_NIGHTS = 1;
const MAX_PACKING_NIGHTS = 21;
const FLIGHT_STAY_LEAD_DAYS = 30;
const TRAIN_LEAD_DAYS = 21;
const CHECKIN_LEAD_DAYS = 1;

const MAX_TOPS = 8;
const MAX_BOTTOMS = 5;
const MAX_UNDERWEAR = 10;
const MAX_SOCKS = 8;

export type RadarUrgency = "overdue" | "urgent" | "soon" | "upcoming" | "undated";

type BookingRadarKind = "book-by" | "cancel-by" | "landmark-window" | "unbooked-core" | "checkin";

export interface BookingRadarItem {
  id: string;
  entryId?: string;
  title: string;
  reason: string;
  dueDate?: string;
  daysUntilDue?: number;
  urgency: RadarUrgency;
  kind: BookingRadarKind;
  officialUrl?: string;
}

export interface LandmarkBookingRule {
  readonly id: string;
  readonly name: string;
  readonly patterns: readonly string[];
  readonly leadDays: number;
  readonly officialUrl: string;
  readonly note: string;
}

export interface EntryDeadlineOverride {
  bookBy?: string;
  cancelBy?: string;
}

type EntryWithOptionalDeadlines = Entry & {
  bookBy?: string;
  cancelBy?: string;
};

// Strictly official attraction and rail ticket windows (zero affiliate or reseller links).
export const LANDMARK_BOOKING_RULES: readonly LandmarkBookingRule[] = [
  {
    id: "louvre",
    name: "Louvre Museum",
    patterns: ["louvre museum", "louvre", "musee du louvre"],
    leadDays: 30,
    officialUrl: "https://www.ticketlouvre.fr/",
    note: "Timed entry strongly advised; official slots sell out weeks ahead.",
  },
  {
    id: "eiffel-tower",
    name: "Eiffel Tower",
    patterns: ["eiffel tower", "tour eiffel"],
    leadDays: 60,
    officialUrl: "https://www.toureiffel.paris/en/rates-opening-times",
    note: "Summit lift tickets open 60 days ahead at midnight Paris time.",
  },
  {
    id: "sainte-chapelle",
    name: "Sainte-Chapelle",
    patterns: ["sainte chapelle", "saint chapelle"],
    leadDays: 30,
    officialUrl: "https://tickets.monuments-nationaux.fr/",
    note: "Advance timed entry required via Centre des Monuments Nationaux.",
  },
  {
    id: "vatican-museums",
    name: "Vatican Museums",
    patterns: ["vatican museums", "vatican museum", "musei vaticani", "sistine chapel"],
    leadDays: 60,
    officialUrl: "https://tickets.museivaticani.va/",
    note: "Official Vatican tickets release roughly 60 days ahead.",
  },
  {
    id: "colosseum",
    name: "Colosseum",
    patterns: ["colosseum", "colosseo"],
    leadDays: 30,
    officialUrl: "https://ticketing.colosseo.it/",
    note: "Rolling 30-day release; named tickets require matching ID.",
  },
  {
    id: "uffizi",
    name: "Uffizi Gallery",
    patterns: ["uffizi gallery", "uffizi", "gallerie degli uffizi"],
    leadDays: 45,
    officialUrl: "https://www.uffizi.it/en/tickets",
    note: "Book peak-season morning entry well ahead on the official site.",
  },
  {
    id: "sagrada-familia",
    name: "Sagrada Família",
    patterns: ["sagrada familia"],
    leadDays: 60,
    officialUrl: "https://sagradafamilia.org/en/tickets",
    note: "Tower access slots sell out first; released ~2 months ahead.",
  },
  {
    id: "alhambra",
    name: "Alhambra",
    patterns: ["alhambra", "nasrid palaces"],
    leadDays: 90,
    officialUrl: "https://tickets.alhambra-patronato.es/",
    note: "Nasrid Palaces entry requires exact timed tickets & passport.",
  },
  {
    id: "anne-frank-house",
    name: "Anne Frank House",
    patterns: ["anne frank house", "anne frank huis"],
    leadDays: 42,
    officialUrl: "https://www.annefrank.org/en/museum/tickets/",
    note: "Tickets drop every Tuesday at 10:00 CET for 6 weeks ahead.",
  },
  {
    id: "rijksmuseum",
    name: "Rijksmuseum",
    patterns: ["rijksmuseum"],
    leadDays: 30,
    officialUrl: "https://www.rijksmuseum.nl/en/tickets",
    note: "Time-slot entry required; popular weekend mornings sell out.",
  },
  {
    id: "schonbrunn",
    name: "Schönbrunn Palace",
    patterns: ["schonbrunn palace", "schonbrunn", "schoenbrunn"],
    leadDays: 30,
    officialUrl: "https://www.imperialtickets.com/en/schoenbrunn-palace",
    note: "Grand Tour timed slots sell out quickly in peak travel months.",
  },
  {
    id: "acropolis",
    name: "Acropolis of Athens",
    patterns: ["acropolis of athens", "acropolis", "parthenon"],
    leadDays: 30,
    officialUrl: "https://hhticket.gr/",
    note: "Hourly entry quotas apply; morning slots go earliest.",
  },
  {
    id: "neuschwanstein",
    name: "Neuschwanstein Castle",
    patterns: ["neuschwanstein castle", "neuschwanstein"],
    leadDays: 30,
    officialUrl: "https://www.hohenschwangau.de/en",
    note: "Interior tours require fixed-time tickets via official ticket center.",
  },
  {
    id: "hagia-sophia",
    name: "Hagia Sophia",
    patterns: ["hagia sophia", "ayasofya"],
    leadDays: 14,
    officialUrl: "https://muze.gov.tr/",
    note: "Check official upper-gallery visitor hours and ticket rules.",
  },
  {
    id: "topkapi-palace",
    name: "Topkapı Palace",
    patterns: ["topkapi palace", "topkapi"],
    leadDays: 14,
    officialUrl: "https://muze.gov.tr/",
    note: "Combined Harem tickets are cheapest via the official site.",
  },
  {
    id: "ghibli-museum",
    name: "Ghibli Museum",
    patterns: ["ghibli museum", "mitaka ghibli"],
    leadDays: 30,
    officialUrl: "https://www.ghibli-museum.jp/en/tickets/",
    note: "Next month's tickets open on the 10th at 10:00 JST and vanish fast.",
  },
  {
    id: "shibuya-sky",
    name: "Shibuya Sky",
    patterns: ["shibuya sky"],
    leadDays: 28,
    officialUrl: "https://www.shibuya-scramble-square.com/sky/ticket/",
    note: "Sunset slots open 4 weeks ahead and sell out within minutes.",
  },
  {
    id: "teamlab",
    name: "teamLab Borderless / Planets",
    patterns: ["teamlab borderless", "teamlab planets", "teamlab"],
    leadDays: 60,
    officialUrl: "https://www.teamlab.art/",
    note: "Reserve timed entry directly through the official teamLab site.",
  },
  {
    id: "jr-shinkansen",
    name: "JR Shinkansen",
    patterns: ["shinkansen", "bullet train", "nozomi", "hikari"],
    leadDays: 30,
    officialUrl: "https://smart-ex.jp/en/",
    note: "SmartEX opens seat reservations 30 days ahead; book oversized luggage seats.",
  },
  {
    id: "eurostar",
    name: "Eurostar",
    patterns: ["eurostar"],
    leadDays: 90,
    officialUrl: "https://www.eurostar.com/",
    note: "Cheapest fares release months ahead; prices rise sharply near departure.",
  },
  {
    id: "tgv-sncf",
    name: "TGV / SNCF",
    patterns: ["tgv", "sncf", "inoui", "ouigo"],
    leadDays: 90,
    officialUrl: "https://www.sncf-connect.com/en-en",
    note: "High-speed SNCF fares open 3–4 months ahead on SNCF Connect.",
  },
  {
    id: "machu-picchu",
    name: "Machu Picchu",
    patterns: ["machu picchu"],
    leadDays: 90,
    officialUrl: "https://tuboleto.cultura.pe/",
    note: "Circuit 2 permits frequently sell out 2–3 months in advance.",
  },
  {
    id: "alcazar-seville",
    name: "Real Alcázar of Seville",
    patterns: ["alcazar seville", "real alcazar", "alcazar of seville"],
    leadDays: 30,
    officialUrl: "https://realalcazarsevilla.org/en/tickets/",
    note: "Official general-admission and Royal Apartments slots require ID.",
  },
  {
    id: "prado",
    name: "Prado Museum",
    patterns: ["prado museum", "museo del prado", "prado"],
    leadDays: 30,
    officialUrl: "https://www.museodelprado.es/en/visit-the-museum",
    note: "Timed online booking avoids the main entrance queue.",
  },
  {
    id: "warner-bros-studio",
    name: "Warner Bros. Studio Tour London",
    patterns: [
      "warner bros studio",
      "harry potter studio",
      "making of harry potter",
      "wb studio tour",
    ],
    leadDays: 90,
    officialUrl: "https://www.wbstudiotour.co.uk/tickets/",
    note: "Peak dates and weekends regularly sell out months ahead.",
  },
  {
    id: "universal-studios-japan",
    name: "Universal Studios Japan",
    patterns: ["universal studios japan", "usj", "super nintendo world"],
    leadDays: 60,
    officialUrl: "https://www.usjticketing.com/",
    note: "Express Passes open ~2 months ahead and sell out before studio tickets.",
  },
];

const URGENCY_RANK: Record<RadarUrgency, number> = {
  overdue: 0,
  urgent: 1,
  soon: 2,
  upcoming: 3,
  undated: 4,
};

function foldText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replaceAll("ı", "i")
    .replaceAll("ß", "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isValidIsoDate(value: string | undefined): value is string {
  if (!value) {
    return false;
  }
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isoToUtcMs(isoDate: string): number | null {
  const match = DATE_PATTERN.exec(isoDate);
  if (!match) {
    return null;
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function addDaysIso(isoDate: string, days: number): string {
  const ms = isoToUtcMs(isoDate);
  if (ms === null) {
    return isoDate;
  }
  const date = new Date(ms + days * MS_PER_DAY);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function subtractDaysIso(isoDate: string, days: number): string {
  return addDaysIso(isoDate, -days);
}

function diffDaysIso(fromIso: string, toIso: string): number | undefined {
  const fromMs = isoToUtcMs(fromIso);
  const toMs = isoToUtcMs(toIso);
  if (fromMs === null || toMs === null) {
    return undefined;
  }
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

function classifyUrgency(daysUntilDue: number | undefined): RadarUrgency {
  if (daysUntilDue === undefined) {
    return "undated";
  }
  if (daysUntilDue < 0) {
    return "overdue";
  }
  if (daysUntilDue <= URGENT_MAX_DAYS) {
    return "urgent";
  }
  if (daysUntilDue <= SOON_MAX_DAYS) {
    return "soon";
  }
  return "upcoming";
}

// Matches high-demand attractions or trains using diacritic-folded word-boundary matching.
export function matchLandmarkBookingRule(text: string): LandmarkBookingRule | undefined {
  const folded = foldText(text);
  if (folded.length === 0) {
    return undefined;
  }
  const haystack = ` ${folded} `;
  for (const rule of LANDMARK_BOOKING_RULES) {
    for (const pattern of rule.patterns) {
      const needle = ` ${foldText(pattern)} `;
      if (needle.length > 2 && haystack.includes(needle)) {
        return rule;
      }
    }
  }
  return undefined;
}

function resolveEntryDate(trip: Trip, entry: Entry): string | undefined {
  if (isValidIsoDate(entry.date)) {
    return entry.date;
  }
  if (entry.dayId !== undefined) {
    const derived = dayDate(trip, entry.dayId);
    if (isValidIsoDate(derived)) {
      return derived;
    }
  }
  return undefined;
}

function resolveTripStartDate(trip: Trip): string | undefined {
  if (isValidIsoDate(trip.startDate)) {
    return trip.startDate;
  }
  let earliest: string | undefined;
  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    const candidate = dayDate(trip, day.id);
    if (!isValidIsoDate(candidate)) {
      continue;
    }
    if (earliest === undefined || candidate < earliest) {
      earliest = candidate;
    }
  }
  return earliest;
}

function makeRadarItem(
  todayValid: string | undefined,
  fields: {
    id: string;
    entryId?: string;
    title: string;
    reason: string;
    dueDate?: string;
    kind: BookingRadarKind;
    officialUrl?: string;
  },
): BookingRadarItem {
  const daysUntilDue =
    todayValid !== undefined && fields.dueDate !== undefined
      ? diffDaysIso(todayValid, fields.dueDate)
      : undefined;
  const item: BookingRadarItem = {
    id: fields.id,
    title: fields.title,
    reason: fields.reason,
    urgency: classifyUrgency(daysUntilDue),
    kind: fields.kind,
  };
  if (fields.entryId !== undefined) {
    item.entryId = fields.entryId;
  }
  if (fields.dueDate !== undefined) {
    item.dueDate = fields.dueDate;
  }
  if (daysUntilDue !== undefined) {
    item.daysUntilDue = daysUntilDue;
  }
  if (fields.officialUrl !== undefined) {
    item.officialUrl = fields.officialUrl;
  }
  return item;
}

function entryLandmarkText(entry: Entry, placeById: ReadonlyMap<string, Place>): string {
  const parts: string[] = [entry.title];
  if (entry.placeId !== undefined) {
    const place = placeById.get(entry.placeId);
    if (place) {
      parts.push(place.name);
    }
  }
  if (entry.toPlaceId !== undefined) {
    const toPlace = placeById.get(entry.toPlaceId);
    if (toPlace) {
      parts.push(toPlace.name);
    }
  }
  return parts.join(" ");
}

// Scans active non-idea entries for booking deadlines, landmark release windows, and check-ins.
export function computeBookingRadar(
  trip: Trip,
  todayIso: string,
  entryDeadlines?: ReadonlyMap<string, EntryDeadlineOverride>,
): BookingRadarItem[] {
  const todayValid = isValidIsoDate(todayIso) ? todayIso : undefined;
  const dayById = new Map(trip.days.map((day) => [day.id, day]));
  const placeById = new Map(trip.places.map((place) => [place.id, place]));
  const items: BookingRadarItem[] = [];

  for (const rawEntry of trip.entries) {
    const entry = rawEntry as EntryWithOptionalDeadlines;
    if (!isActiveEntry(trip, entry) || entry.isIdea === true || entry.kind === "group") {
      continue;
    }
    if (entry.dayId === undefined) {
      continue;
    }
    const day = dayById.get(entry.dayId);
    if (day?.kind === "bucket") {
      continue;
    }

    const override = entryDeadlines?.get(entry.id);
    const rawBookBy = override?.bookBy ?? entry.bookBy;
    const rawCancelBy = override?.cancelBy ?? entry.cancelBy;
    const bookBy = isValidIsoDate(rawBookBy) ? rawBookBy : undefined;
    const cancelBy = isValidIsoDate(rawCancelBy) ? rawCancelBy : undefined;
    const entryDate = resolveEntryDate(trip, entry);
    const rule =
      entry.kind !== "note"
        ? matchLandmarkBookingRule(entryLandmarkText(entry, placeById))
        : undefined;

    if (entry.booked !== true && bookBy !== undefined) {
      items.push(
        makeRadarItem(todayValid, {
          id: `radar:book-by:${entry.id}`,
          entryId: entry.id,
          title: entry.title,
          reason: rule
            ? `Book by deadline — official ${rule.name} tickets`
            : "Book before departure",
          dueDate: bookBy,
          kind: "book-by",
          officialUrl: rule?.officialUrl,
        }),
      );
    }

    if (cancelBy !== undefined) {
      items.push(
        makeRadarItem(todayValid, {
          id: `radar:cancel-by:${entry.id}`,
          entryId: entry.id,
          title: entry.title,
          reason: "Free cancellation ends",
          dueDate: cancelBy,
          kind: "cancel-by",
          officialUrl: rule?.officialUrl,
        }),
      );
    }

    let emittedLandmark = false;
    if (entry.booked !== true && bookBy === undefined && rule !== undefined) {
      emittedLandmark = true;
      items.push(
        makeRadarItem(todayValid, {
          id: `radar:landmark:${entry.id}`,
          entryId: entry.id,
          title: entry.title,
          reason: `Opens ${rule.leadDays} days ahead — official ${rule.name} (${rule.note})`,
          dueDate: entryDate !== undefined ? subtractDaysIso(entryDate, rule.leadDays) : undefined,
          kind: "landmark-window",
          officialUrl: rule.officialUrl,
        }),
      );
    }

    if (entry.booked !== true && bookBy === undefined && !emittedLandmark) {
      const isFlight = entry.kind === "leg" && entry.mode === "flight";
      const isTrain = entry.kind === "leg" && entry.mode === "train";
      const isStay = entry.kind === "stay";
      if (isFlight || isTrain || isStay) {
        const leadDays = isTrain ? TRAIN_LEAD_DAYS : FLIGHT_STAY_LEAD_DAYS;
        const reason = isFlight
          ? "Book flight before departure"
          : isTrain
            ? "Book rail leg before departure"
            : "Book accommodation before departure";
        items.push(
          makeRadarItem(todayValid, {
            id: `radar:core:${entry.id}`,
            entryId: entry.id,
            title: entry.title,
            reason,
            dueDate: entryDate !== undefined ? subtractDaysIso(entryDate, leadDays) : undefined,
            kind: "unbooked-core",
          }),
        );
      }
    }

    if (
      entry.booked === true &&
      entry.kind === "leg" &&
      entry.mode === "flight" &&
      entryDate !== undefined
    ) {
      items.push(
        makeRadarItem(todayValid, {
          id: `radar:checkin:${entry.id}`,
          entryId: entry.id,
          title: entry.title,
          reason: "Online check-in opens 24h before",
          dueDate: subtractDaysIso(entryDate, CHECKIN_LEAD_DAYS),
          kind: "checkin",
        }),
      );
    }
  }

  items.sort((a, b) => {
    const rankDiff = URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (a.daysUntilDue !== undefined && b.daysUntilDue !== undefined) {
      const dayDiff = a.daysUntilDue - b.daysUntilDue;
      if (dayDiff !== 0) {
        return dayDiff;
      }
    }
    const titleDiff = a.title.localeCompare(b.title);
    if (titleDiff !== 0) {
      return titleDiff;
    }
    return a.id.localeCompare(b.id);
  });

  return items;
}

// Detects destination countries while excluding places used solely as outbound/return home leg airports.
function detectDestinationCountries(trip: Trip) {
  const activityPlaceIds = new Set<string>();
  const legArrivalPlaceIds = new Set<string>();
  const legOriginPlaceIds = new Set<string>();

  for (const entry of trip.entries) {
    if (entry.kind === "stay" || entry.kind === "visit" || entry.kind === "meal") {
      if (entry.placeId !== undefined) {
        activityPlaceIds.add(entry.placeId);
      }
      continue;
    }
    if (entry.kind === "leg") {
      if (entry.toPlaceId !== undefined) {
        legArrivalPlaceIds.add(entry.toPlaceId);
      }
      if (entry.placeId !== undefined) {
        if (entry.toPlaceId !== undefined && entry.toPlaceId !== entry.placeId) {
          legOriginPlaceIds.add(entry.placeId);
        } else {
          legArrivalPlaceIds.add(entry.placeId);
        }
      }
    }
  }

  // When the trip has destination activities (stays/visits/meals), any outbound
  // leg origin that has zero stays/visits/meals is treated as a home/origin hub
  // even if a return leg lands back there.
  const hasActivities = activityPlaceIds.size > 0;
  const originOnlyPlaceIds = new Set<string>();
  for (const placeId of legOriginPlaceIds) {
    if (activityPlaceIds.has(placeId)) {
      continue;
    }
    if (hasActivities || !legArrivalPlaceIds.has(placeId)) {
      originOnlyPlaceIds.add(placeId);
    }
  }

  if (originOnlyPlaceIds.size === 0) {
    return detectTripCountries(trip);
  }

  const originOnlyPlaces = trip.places.filter((place) => originOnlyPlaceIds.has(place.id));
  const originOnlyCodes = new Set(
    detectTripCountries({ ...trip, days: [], entries: [], places: originOnlyPlaces }).map(
      (country) => country.code,
    ),
  );

  const filteredPlaces = trip.places.filter((place) => !originOnlyPlaceIds.has(place.id));
  const filteredEntries = trip.entries.map((entry) => {
    if (entry.kind !== "leg") {
      return entry;
    }
    const dropOrigin = entry.placeId !== undefined && originOnlyPlaceIds.has(entry.placeId);
    const dropReturn = entry.toPlaceId !== undefined && originOnlyPlaceIds.has(entry.toPlaceId);
    if (!dropOrigin && !dropReturn) {
      return entry;
    }
    const next = { ...entry };
    if (dropOrigin) {
      delete next.placeId;
    }
    if (dropReturn) {
      delete next.toPlaceId;
    }
    return next;
  });
  const filteredTrip: Trip = {
    ...trip,
    places: filteredPlaces,
    entries: filteredEntries,
  };

  // Detect countries backed by destination places/entries (ignoring day titles that may echo origin cities).
  const destinationOnlyCodes = new Set(
    detectTripCountries({
      ...filteredTrip,
      days: filteredTrip.days.map((day) => ({ ...day, title: "" })),
    }).map((country) => country.code),
  );

  const detected = detectTripCountries(filteredTrip).filter(
    (country) => !originOnlyCodes.has(country.code) || destinationOnlyCodes.has(country.code),
  );
  return detected.length > 0 ? detected : detectTripCountries(trip);
}

// Generates a deterministic pre-trip readiness checklist scaled against trip start date.
export function generatePrepChecklist(trip: Trip, todayIso?: string): ChecklistItem[] {
  const startDate = resolveTripStartDate(trip);
  const todayValid = isValidIsoDate(todayIso) ? todayIso : undefined;
  const countries = detectDestinationCountries(trip);
  const countryNames = countries.map((country) => country.name);
  const countrySuffix = countryNames.length > 0 ? countryNames.join(", ") : undefined;

  const specs: Array<{ id: string; text: string; offsetDays: number; note?: string }> = [
    {
      id: "prep-passport",
      text: "Check passport validity (6-month rule)",
      offsetDays: 90,
      note: "Ensure at least 6 months validity beyond return date and blank pages.",
    },
    {
      id: "prep-visa",
      text: "Check visa & entry requirements",
      offsetDays: 60,
      note: countrySuffix !== undefined ? `Verify entry rules for: ${countrySuffix}.` : undefined,
    },
    {
      id: "prep-insurance",
      text: "Buy travel & medical insurance",
      offsetDays: 30,
      note: "Cover medical evacuation, cancellations, and transit delays.",
    },
    {
      id: "prep-esim",
      text: "Set up eSIM or roaming plan",
      offsetDays: 14,
      note: countrySuffix !== undefined ? `Confirm coverage across: ${countrySuffix}.` : undefined,
    },
    {
      id: "prep-bank",
      text: "Notify bank & card issuers of travel dates",
      offsetDays: 7,
      note: "Carry a backup debit/credit card with no foreign transaction fees.",
    },
    {
      id: "prep-maps",
      text: "Download offline city street maps",
      offsetDays: 3,
      note: "Cache routes and saved stops before leaving reliable Wi-Fi.",
    },
    {
      id: "prep-dossier",
      text: "Print or save offline PDF backup dossier",
      offsetDays: 2,
      note: "Keep booking references, addresses, and emergency numbers accessible offline.",
    },
  ];

  return specs.map((spec) => {
    const dueDate =
      startDate !== undefined ? subtractDaysIso(startDate, spec.offsetDays) : undefined;
    const item: {
      id: string;
      text: string;
      category: ChecklistItem["category"];
      done: boolean;
      dueDate?: string;
      note?: string;
    } = {
      id: spec.id,
      text: spec.text,
      category: "prep",
      done: false,
    };
    if (dueDate !== undefined) {
      item.dueDate = dueDate;
    }
    const notes: string[] = [];
    if (spec.note !== undefined) {
      notes.push(spec.note);
    }
    if (todayValid !== undefined && dueDate !== undefined && dueDate < todayValid) {
      notes.push("Target date has passed — complete ASAP.");
    }
    if (notes.length > 0) {
      item.note = notes.join(" ");
    }
    return item;
  });
}

function summarizePlugAdapters(plugSpecs: readonly string[]): string | undefined {
  const types = new Set<string>();
  const voltages = new Set<string>();
  for (const spec of plugSpecs) {
    const typeMatch = /Type\s+([^·]+)/i.exec(spec);
    if (typeMatch) {
      for (const token of typeMatch[1].split(/[/,]/)) {
        const clean = token.trim().toUpperCase();
        if (clean.length > 0) {
          types.add(clean);
        }
      }
    }
    const voltageMatch = /\d+(?:[–-]\d+)?V/i.exec(spec);
    if (voltageMatch) {
      voltages.add(voltageMatch[0].toUpperCase());
    }
  }
  if (types.size === 0) {
    return undefined;
  }
  const typeLabel = `Type ${[...types].sort().join(" / ")}`;
  if (voltages.size === 0) {
    return typeLabel;
  }
  return `${typeLabel} · ${[...voltages].sort().join(" / ")}`;
}

// Generates a night-scaled packing checklist tailored to detected route countries.
export function generatePackingChecklist(trip: Trip): ChecklistItem[] {
  const regularDayCount = trip.days.filter(
    (day) => day.kind !== "bucket" && !isTransitDay(trip, day),
  ).length;
  const nights = Math.min(Math.max(regularDayCount, MIN_PACKING_NIGHTS), MAX_PACKING_NIGHTS);
  const countries = detectDestinationCountries(trip);
  const laundryNote = nights > 7 ? "Plan a mid-trip laundry stop." : undefined;

  const items: ChecklistItem[] = [
    {
      id: "pack-tops",
      text: "Tops / shirts",
      category: "packing",
      done: false,
      quantity: Math.min(nights + 1, MAX_TOPS),
      ...(laundryNote !== undefined ? { note: laundryNote } : {}),
    },
    {
      id: "pack-bottoms",
      text: "Bottoms / trousers / shorts",
      category: "packing",
      done: false,
      quantity: Math.min(Math.ceil(nights / 3) + 1, MAX_BOTTOMS),
    },
    {
      id: "pack-underwear",
      text: "Underwear",
      category: "packing",
      done: false,
      quantity: Math.min(nights + 2, MAX_UNDERWEAR),
      ...(laundryNote !== undefined ? { note: laundryNote } : {}),
    },
    {
      id: "pack-socks",
      text: "Socks (pairs)",
      category: "packing",
      done: false,
      quantity: Math.min(nights + 1, MAX_SOCKS),
      ...(laundryNote !== undefined ? { note: laundryNote } : {}),
    },
    {
      id: "pack-sleepwear",
      text: "Sleepwear",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-layers",
      text: "Warm layer / sweater",
      category: "packing",
      done: false,
      quantity: nights >= 5 ? 2 : 1,
    },
  ];

  const plugSummary = summarizePlugAdapters(countries.map((country) => country.plugs));
  if (plugSummary !== undefined) {
    items.push({
      id: "pack-adapter",
      text: `Power adapter (${plugSummary})`,
      category: "packing",
      done: false,
      quantity: 1,
      note: countries.map((country) => country.name).join(", "),
    });
  }

  const waterRiskCountries = countries.filter((country) => country.tapWater !== "safe");
  if (waterRiskCountries.length > 0) {
    items.push({
      id: "pack-water-filter",
      text: "Water filter / bottled-water plan",
      category: "packing",
      done: false,
      note: `Tap water caution in: ${waterRiskCountries.map((country) => country.name).join(", ")}.`,
    });
  }

  items.push(
    {
      id: "pack-passport",
      text: "Passport & travel documents",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-charger",
      text: "Phone charger & power bank",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-shoes",
      text: "Comfortable walking shoes",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-rain-layer",
      text: "Compact rain layer",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-toiletries",
      text: "Toiletries & essential medications",
      category: "packing",
      done: false,
      quantity: 1,
    },
    {
      id: "pack-water-bottle",
      text: "Reusable water bottle",
      category: "packing",
      done: false,
      quantity: 1,
    },
  );

  return items;
}

function stripLineBreaks(value: string): string {
  return value.replaceAll("\r", "").replaceAll("\n", "").trim();
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll("\n", "\\n");
}

function foldIcsLine(line: string): string {
  if (TEXT_ENCODER.encode(line).length <= ICS_MAX_LINE_OCTETS) {
    return line;
  }
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = ICS_MAX_LINE_OCTETS;

  for (const ch of line) {
    const chBytes = TEXT_ENCODER.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = ICS_MAX_LINE_OCTETS - 1;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join(`${ICS_CRLF}${ICS_CONTINUATION_PREFIX}`);
}

function formatUtcCompact(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  const second = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hour}${minute}${second}Z`;
}

function resolveDtstamp(generatedAtIso?: string): string {
  if (generatedAtIso !== undefined) {
    const parsed = Date.parse(generatedAtIso);
    if (Number.isFinite(parsed)) {
      return formatUtcCompact(parsed);
    }
  }
  return formatUtcCompact(Date.now());
}

function summaryPrefix(kind: BookingRadarKind): string {
  switch (kind) {
    case "book-by":
      return "Book deadline";
    case "cancel-by":
      return "Cancel deadline";
    case "landmark-window":
      return "Ticket window";
    case "unbooked-core":
      return "Book";
    case "checkin":
      return "Check-in";
  }
}

// Exports dated booking radar milestones as an RFC 5545 VCALENDAR with 1-day-prior VALARMs.
export function exportBookingRadarToIcs(
  trip: Trip,
  items: readonly BookingRadarItem[],
  generatedAtIso?: string,
): string {
  const dtstamp = resolveDtstamp(generatedAtIso);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Waybook//Booking Radar//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeIcsText(`${trip.title} — Booking Radar`)}`,
  ];

  for (const item of items) {
    if (!isValidIsoDate(item.dueDate)) {
      continue;
    }
    const startCompact = item.dueDate.replaceAll("-", "");
    const endCompact = addDaysIso(item.dueDate, 1).replaceAll("-", "");
    const uidToken = stripLineBreaks(item.id).replace(/[^A-Za-z0-9_.:-]/g, "-");

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uidToken}@waybook`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART;VALUE=DATE:${startCompact}`);
    lines.push(`DTEND;VALUE=DATE:${endCompact}`);
    lines.push(`SUMMARY:${escapeIcsText(`${summaryPrefix(item.kind)}: ${item.title}`)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(item.reason)}`);
    if (item.officialUrl !== undefined) {
      const cleanUrl = stripLineBreaks(item.officialUrl);
      if (cleanUrl.length > 0) {
        lines.push(`URL:${cleanUrl}`);
      }
    }
    lines.push("BEGIN:VALARM");
    lines.push("ACTION:DISPLAY");
    lines.push("TRIGGER:-P1D");
    lines.push("DESCRIPTION:Waybook reminder");
    lines.push("END:VALARM");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join(ICS_CRLF)}${ICS_CRLF}`;
}
