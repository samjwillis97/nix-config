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
  hoursNote?: string;
  officialUrl?: string;
  verifiedAt?: string;
  closedDays?: readonly number[];
}

export interface Day {
  id: Id;
  title: string;
  date?: string;
  note?: string;
  kind?: DayKind;
  flex?: string;
}

export type ChoiceVote = "up" | "veto";
export type SplitMode = "equal" | "exact" | "percent";

export interface Traveler {
  readonly id: Id;
  readonly name: string;
}

export interface ExpenseSplit {
  readonly travelerId: Id;
  readonly amountMinor?: number;
  readonly percent?: number;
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
  actualCostMinor?: number;
  paidBy?: Id;
  splitMode?: SplitMode;
  splitAmong?: readonly ExpenseSplit[];
  votes?: Record<string, ChoiceVote>;
  source?: string;
  activeOptionId?: Id;
  durationMin?: number;
  softTime?: string;
  bookBy?: string;
  cancelBy?: string;
}

export interface ProposalSource {
  readonly label: string;
  readonly url: string;
}

export interface TripProposal {
  id: Id;
  authorLabel: string;
  title: string;
  rationale?: string;
  targetDayId?: Id;
  createdAt: string;
  verifiedAt?: string;
  sources?: readonly ProposalSource[];
  actions: Action[];
}

export type ChecklistCategory = "booking" | "prep" | "packing";

export interface ChecklistItem {
  readonly id: Id;
  readonly text: string;
  readonly category: ChecklistCategory;
  readonly done: boolean;
  readonly dueDate?: string;
  readonly entryId?: Id;
  readonly url?: string;
  readonly quantity?: number;
  readonly note?: string;
}

export interface TripAttachment {
  readonly id: Id;
  readonly entryId: Id;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly addedAt: string;
  readonly addedBy?: string;
}

export interface TripFieldCard {
  category: FieldCardCategory;
  headline: string;
  detail?: string;
}

export interface MapPingComment {
  id: Id;
  author?: string;
  text: string;
  createdAt: string;
}

export interface MapPing {
  id: Id;
  title: string;
  desc?: string;
  lat: number;
  lon: number;
  author?: string;
  createdAt: string;
  elevatedEntryId?: Id;
  comments: MapPingComment[];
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
  checklist?: readonly ChecklistItem[];
  attachments?: readonly TripAttachment[];
  travelers?: readonly Traveler[];
  pings?: MapPing[];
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
          | "title"
          | "currency"
          | "startDate"
          | "source"
          | "window"
          | "fxRates"
          | "fieldCard"
          | "travelers"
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
  | { op: "proposal.dismiss"; id: Id }
  | { op: "checklist.add"; item: ChecklistItem }
  | { op: "checklist.edit"; id: Id; fields: Partial<Omit<ChecklistItem, "id">> }
  | { op: "checklist.delete"; id: Id }
  | { op: "attachment.add"; attachment: TripAttachment }
  | { op: "attachment.delete"; id: Id }
  | { op: "ping.add"; ping: MapPing }
  | {
      op: "ping.edit";
      id: Id;
      patch: Partial<
        Pick<MapPing, "title" | "desc" | "lat" | "lon" | "author" | "elevatedEntryId">
      >;
    }
  | { op: "ping.comment"; id: Id; comment: MapPingComment }
  | { op: "ping.delete"; id: Id };
export interface Batch {
  tripId: Id;
  revision: number;
  actions: Action[];
}
