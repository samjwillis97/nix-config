import type { FieldCardCategory } from "./countryGuide.ts";

export type Id = string;
export type Mode = "walk" | "cycle" | "drive" | "train" | "flight" | "ferry" | "bus" | "other";
export type Kind = "note" | "visit" | "stay" | "leg" | "meal" | "group";
export type DayKind = "day" | "bucket";

// 1 unit of the foreign currency equals `rate` units of trip.currency.
export interface FxRate {
  rate: number;
  source: "manual" | "live";
  updatedAt: string;
}

export interface Place {
  id: Id;
  name: string;
  address?: string;
  lat?: number;
  lon?: number;
}

export interface Day {
  id: Id;
  title: string;
  date?: string;
  note?: string;
  kind?: DayKind;
  flex?: string;
}

export interface Entry {
  id: Id;
  kind: Kind;
  title: string;
  note?: string;
  dayId?: Id;
  parentId?: Id;
  placeId?: Id;
  toPlaceId?: Id;
  mode?: Mode;
  date?: string;
  time?: string;
  zone?: string;
  endDate?: string;
  endTime?: string;
  endZone?: string;
  number?: string;
  booked?: boolean;
  done?: boolean;
  isIdea?: boolean;
  costMinor?: number;
  costCurrency?: string;
  fxRateFixed?: number;
  source?: string;
  activeOptionId?: Id;
  durationMin?: number;
  softTime?: string;
}

export interface TripProposal {
  id: Id;
  authorLabel: string;
  title: string;
  rationale?: string;
  targetDayId?: Id;
  createdAt: string;
  actions: Action[];
}

export interface TripFieldCard {
  category: FieldCardCategory;
  headline: string;
  detail?: string;
}

// Array order defines sibling order. An absent dayId means the notebook.
export interface Trip {
  id: Id;
  revision: number;
  title: string;
  currency: string;
  startDate?: string;
  source?: string;
  window?: string;
  fxRates?: Record<string, FxRate>;
  fieldCard?: TripFieldCard;
  proposals?: TripProposal[];
  days: Day[];
  entries: Entry[];
  places: Place[];
}

export type Action =
  | {
      op: "trip.edit";
      fields: Partial<
        Pick<
          Trip,
          "title" | "currency" | "startDate" | "source" | "window" | "fxRates" | "fieldCard"
        >
      >;
    }
  | { op: "day.add"; day: Day; beforeId?: Id }
  | { op: "day.edit"; id: Id; fields: Partial<Omit<Day, "id">> }
  | { op: "day.move"; id: Id; beforeId?: Id }
  | { op: "day.delete"; id: Id }
  | { op: "entry.add"; entry: Entry; beforeId?: Id }
  | {
      op: "entry.edit";
      id: Id;
      fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">>;
    }
  | { op: "entry.move"; id: Id; dayId?: Id; parentId?: Id; beforeId?: Id }
  | { op: "entry.delete"; id: Id }
  | { op: "place.add"; place: Place }
  | { op: "place.edit"; id: Id; fields: Partial<Omit<Place, "id">> }
  | { op: "place.delete"; id: Id }
  | { op: "proposal.add"; proposal: TripProposal }
  | { op: "proposal.dismiss"; id: Id };
export interface Batch {
  tripId: Id;
  revision: number;
  actions: Action[];
}
