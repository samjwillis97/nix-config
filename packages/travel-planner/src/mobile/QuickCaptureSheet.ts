import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { formatMoney } from "../fx.ts";
import { parsePastedItinerary } from "../pasteImport.ts";
import {
  detectAtQuery,
  inferCaptureKind,
  parseMapUrl,
  recognizeSuggestions,
} from "../recognize.ts";
import {
  formatDurationCompact,
  parseInlineCost,
  parseSmartInput,
  stripInlineCost,
} from "../smartTime.ts";
import type { Action, Entry, Kind, Mode, Place, Trip } from "../types.ts";
import { Actions, TripData } from "../ui.ts";

export type QuickCaptureMode = "add" | "paste";
export type QuickCaptureKindOverride = "" | "stay" | "leg";

export interface QuickCaptureBadge {
  readonly id: string;
  readonly label: string;
  readonly tone: "time" | "cost" | "kind" | "place" | "booked" | "idea";
}

export interface QuickCapturePreview {
  readonly title: string;
  readonly kind: Kind;
  readonly mode?: Mode;
  readonly date?: string;
  readonly time?: string;
  readonly endTime?: string;
  readonly durationMin?: number;
  readonly softTime?: string;
  readonly costMinor?: number;
  readonly costCurrency?: string;
  readonly booked?: boolean;
  readonly isIdea: boolean;
  readonly place?: Place;
  readonly badges: readonly QuickCaptureBadge[];
  readonly actions: Action[];
}

const CURRENCY_SYMBOL_BY_CODE: Readonly<Record<string, string>> = {
  EUR: "€",
  USD: "$",
  AUD: "$",
  CAD: "$",
  NZD: "$",
  SGD: "$",
  HKD: "$",
  GBP: "£",
  JPY: "¥",
};

const DOLLAR_CURRENCIES = new Set(["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "MXN"]);
const MODE_LABEL_MAP: Record<Mode, string> = {
  walk: "Walk",
  cycle: "Cycle",
  drive: "Drive",
  train: "Train",
  flight: "Flight",
  ferry: "Ferry",
  bus: "Bus",
  other: "Transit",
};
const MEAL_HINT_PATTERN =
  /\b(?:breakfast|brunch|lunch|dinner|supper|coffee|café|cafe|bakery|bistro|ramen|sushi|pizza|restaurant|drinks?|cocktails?|bar|pub)\b/i;

const ModeSchema = Schema.Literals(["add", "paste"]);
const KindOverrideSchema = Schema.Literals(["", "stay", "leg"]);

export const QuickCaptureSheetProps = Schema.Struct({
  trip: TripData,
  initialMode: Schema.optional(ModeSchema),
  initialDayId: Schema.optional(Schema.String),
  busy: Schema.Boolean,
});

export const QuickCaptureSheetEvents = UiSchema.TaggedEnum({
  AddActions: { actions: Actions, dayId: Schema.String },
  SubmitPaste: { text: Schema.String, targetDayId: Schema.String },
  Close: {},
});

const QuickCaptureSheetMessage = UiSchema.TaggedEnum({
  SetMode: { mode: ModeSchema },
  SetDay: { dayId: Schema.String },
  SetText: { value: Schema.String },
  SetPasteText: { value: Schema.String },
  PickPlace: { placeId: Schema.String, placeName: Schema.String },
  InsertToken: { token: Schema.Literals(["place", "time", "cost"]) },
  ToggleStay: {},
  ToggleTransit: {},
  ToggleIdea: {},
  SubmitAdd: {},
  SubmitPaste: {},
  KeyDown: { key: Schema.String, composing: Schema.Boolean },
  Close: {},
});

const QuickCaptureSheetModel = Schema.Struct({
  mode: ModeSchema,
  dayId: Schema.String,
  text: Schema.String,
  pasteText: Schema.String,
  kindOverride: KindOverrideSchema,
  isIdea: Schema.Boolean,
  selectedPlaceId: Schema.String,
  selectedPlaceName: Schema.String,
  error: Schema.String,
});
type Model = typeof QuickCaptureSheetModel.Type;

function resolveInitialDayId(trip: Trip, initialDayId?: string): string {
  if (initialDayId !== undefined && initialDayId !== "") {
    if (trip.days.some((day) => day.id === initialDayId)) {
      return initialDayId;
    }
  }
  const firstRealDay = trip.days.find((day) => day.kind !== "bucket");
  return firstRealDay?.id ?? "";
}

function currencySymbolFor(currency: string): string {
  const code = currency.trim().toUpperCase();
  return CURRENCY_SYMBOL_BY_CODE[code] ?? `${code} `;
}

function makeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `m-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function resolveMatchedPlace(
  trip: Trip,
  rawText: string,
  selectedPlaceId: string,
): Place | undefined {
  if (selectedPlaceId !== "") {
    const selected = trip.places.find((place) => place.id === selectedPlaceId);
    if (selected !== undefined) {
      return selected;
    }
  }
  const lower = rawText.toLowerCase();
  for (const place of trip.places) {
    const name = place.name.trim();
    if (name !== "" && lower.includes(`@${name.toLowerCase()}`)) {
      return place;
    }
  }
  return undefined;
}

function stripAtMarker(text: string, place?: Place): string {
  if (place === undefined) {
    return text.replace(/@(?=\S)/g, "").trim();
  }
  const escaped = place.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = text.replace(new RegExp(`@${escaped}\\b`, "i"), place.name).trim();
  return stripped.replace(/@(?=\S)/g, "").trim();
}

/**
 * Parses a quick-capture line into live preview badges and validated actions
 * ready for `App.Commit`.
 */
export function buildQuickCapturePreview(
  trip: Trip,
  input: {
    text: string;
    dayId: string;
    kindOverride: QuickCaptureKindOverride;
    isIdea: boolean;
    selectedPlaceId?: string;
  },
  options?: { refDate?: Date; makeId?: () => string },
): QuickCapturePreview {
  const raw = input.text.trim();
  const makeId = options?.makeId ?? makeUuid;
  const smart = parseSmartInput(raw, options?.refDate);
  const inlineCost = parseInlineCost(raw);
  const suggestions = recognizeSuggestions(raw, trip.currency);
  const inferred = inferCaptureKind(raw);
  const mapParsed = parseMapUrl(raw);
  const existingPlace = resolveMatchedPlace(trip, raw, input.selectedPlaceId ?? "");

  let costCurrency: string | undefined;
  let costMinor: number | undefined;
  if (inlineCost !== null) {
    costMinor = inlineCost.costMinor;
    const upperTripCurrency = trip.currency.trim().toUpperCase();
    costCurrency =
      inlineCost.raw.trim().startsWith("$") && DOLLAR_CURRENCIES.has(upperTripCurrency)
        ? upperTripCurrency
        : inlineCost.costCurrency;
  }

  const softTimeSuggestion = suggestions.find((item) => item.kind === "softTime");
  const bookedSuggestion = suggestions.find((item) => item.kind === "booked");

  let kind: Kind = "visit";
  let mode: Mode | undefined;
  if (input.kindOverride === "stay") {
    kind = "stay";
  } else if (input.kindOverride === "leg") {
    kind = "leg";
    mode = inferred?.kind === "leg" ? inferred.mode : "other";
  } else if (inferred !== null) {
    kind = inferred.kind;
    if (inferred.kind === "leg") {
      mode = inferred.mode;
    }
  } else if (MEAL_HINT_PATTERN.test(raw)) {
    kind = "meal";
  }

  // Clean title by removing parsed inline cost while preserving natural phrasing for place/time.
  let cleanTitle = smart.cleanTitle.trim();
  if (inlineCost !== null) {
    const withoutCost = stripInlineCost(cleanTitle, inlineCost);
    if (withoutCost !== "") {
      cleanTitle = withoutCost;
    }
  }
  cleanTitle = stripAtMarker(cleanTitle, existingPlace);
  if (mapParsed !== null && cleanTitle.startsWith("http")) {
    cleanTitle = mapParsed.label?.trim() || existingPlace?.name || "Mapped place";
  }
  if (cleanTitle === "") {
    cleanTitle = existingPlace?.name || mapParsed?.label?.trim() || raw;
  }

  const badges: QuickCaptureBadge[] = [];
  if (smart.time !== undefined) {
    badges.push({ id: "time", label: smart.time, tone: "time" });
  } else if (softTimeSuggestion !== undefined && softTimeSuggestion.kind === "softTime") {
    badges.push({ id: "softTime", label: softTimeSuggestion.value, tone: "time" });
  }
  if (smart.durationMin !== undefined) {
    badges.push({
      id: "duration",
      label: formatDurationCompact(smart.durationMin),
      tone: "time",
    });
  }
  if (smart.date !== undefined) {
    badges.push({ id: "date", label: smart.date, tone: "time" });
  }
  if (costMinor !== undefined && costCurrency !== undefined) {
    badges.push({
      id: "cost",
      label: formatMoney(costMinor, costCurrency),
      tone: "cost",
    });
  }
  if (kind === "stay") {
    badges.push({ id: "kind", label: "Stay", tone: "kind" });
  } else if (kind === "leg") {
    badges.push({
      id: "kind",
      label: mode !== undefined ? MODE_LABEL_MAP[mode] : "Transit",
      tone: "kind",
    });
  } else if (kind === "meal") {
    badges.push({ id: "kind", label: "Meal", tone: "kind" });
  }
  if (existingPlace !== undefined) {
    badges.push({ id: "place", label: existingPlace.name, tone: "place" });
  } else if (mapParsed !== null) {
    badges.push({ id: "place", label: mapParsed.label ?? "Map pin", tone: "place" });
  }
  if (bookedSuggestion !== undefined) {
    badges.push({ id: "booked", label: "Booked", tone: "booked" });
  }
  if (input.isIdea) {
    badges.push({ id: "idea", label: "Idea", tone: "idea" });
  }

  const actions: Action[] = [];
  let placeId = existingPlace?.id;
  if (raw !== "" && placeId === undefined && mapParsed !== null) {
    const newPlaceId = makeId();
    actions.push({
      op: "place.add",
      place: {
        id: newPlaceId,
        name: mapParsed.label?.trim() || cleanTitle || "Pinned place",
        lat: mapParsed.lat,
        lon: mapParsed.lon,
      },
    });
    placeId = newPlaceId;
  }

  if (raw !== "") {
    const entry: Entry = {
      id: makeId(),
      kind,
      title: cleanTitle,
    };
    if (input.dayId !== "") {
      entry.dayId = input.dayId;
    }
    if (placeId !== undefined) {
      entry.placeId = placeId;
    }
    if (mode !== undefined) {
      entry.mode = mode;
    }
    if (smart.date !== undefined) {
      entry.date = smart.date;
    }
    if (smart.time !== undefined) {
      entry.time = smart.time;
    }
    if (smart.endTime !== undefined) {
      entry.endTime = smart.endTime;
    }
    if (smart.durationMin !== undefined) {
      entry.durationMin = smart.durationMin;
    }
    if (
      smart.time === undefined &&
      softTimeSuggestion !== undefined &&
      softTimeSuggestion.kind === "softTime"
    ) {
      entry.softTime = softTimeSuggestion.value;
    }
    if (costMinor !== undefined && costCurrency !== undefined) {
      entry.costMinor = costMinor;
      entry.costCurrency = costCurrency;
    }
    if (bookedSuggestion !== undefined) {
      entry.booked = true;
    }
    if (input.isIdea) {
      entry.isIdea = true;
    }
    actions.push({ op: "entry.add", entry });
  }

  return {
    title: cleanTitle,
    kind,
    isIdea: input.isIdea,
    badges,
    actions,
    ...(mode !== undefined ? { mode } : {}),
    ...(smart.date !== undefined ? { date: smart.date } : {}),
    ...(smart.time !== undefined ? { time: smart.time } : {}),
    ...(smart.endTime !== undefined ? { endTime: smart.endTime } : {}),
    ...(smart.durationMin !== undefined ? { durationMin: smart.durationMin } : {}),
    ...(softTimeSuggestion !== undefined && softTimeSuggestion.kind === "softTime"
      ? { softTime: softTimeSuggestion.value }
      : {}),
    ...(costMinor !== undefined && costCurrency !== undefined ? { costMinor, costCurrency } : {}),
    ...(bookedSuggestion !== undefined ? { booked: true } : {}),
    ...(existingPlace !== undefined ? { place: existingPlace } : {}),
  };
}

function appendToken(current: string, snippet: string): string {
  if (current === "") {
    return snippet;
  }
  if (current.endsWith(" ")) {
    return `${current}${snippet}`;
  }
  return `${current} ${snippet}`;
}

function svgIcon<Msg, Props>(
  h: import("effect/ui").View.WithTags<Msg, Props, Html.Elements>,
  size: number,
  className: string,
  ...paths: ReadonlyArray<string>
) {
  return h.svg
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class(className)
    .children(...paths.map((d) => h.path.attr("d", d)));
}

export const QuickCaptureSheet = Html.component({
  name: "QuickCaptureSheet",
  props: QuickCaptureSheetProps,
  model: QuickCaptureSheetModel,
  message: QuickCaptureSheetMessage,
  events: QuickCaptureSheetEvents,
}).make({
  init: ($): Model => ({
    mode: $.props.initialMode ?? "add",
    dayId: resolveInitialDayId($.props.trip, $.props.initialDayId),
    text: "",
    pasteText: "",
    kindOverride: "",
    isIdea: false,
    selectedPlaceId: "",
    selectedPlaceName: "",
    error: "",
  }),
  update: ($, message) => {
    switch (message._tag) {
      case "SetMode": {
        return $.set({ ...$.model, mode: message.mode, error: "" });
      }
      case "SetDay": {
        return $.set({ ...$.model, dayId: message.dayId });
      }
      case "SetText": {
        const keepPlace =
          $.model.selectedPlaceName !== "" &&
          message.value.toLowerCase().includes($.model.selectedPlaceName.toLowerCase());
        return $.set({
          ...$.model,
          text: message.value,
          selectedPlaceId: keepPlace ? $.model.selectedPlaceId : "",
          selectedPlaceName: keepPlace ? $.model.selectedPlaceName : "",
          error: "",
        });
      }
      case "SetPasteText": {
        return $.set({ ...$.model, pasteText: message.value, error: "" });
      }
      case "PickPlace": {
        const at = detectAtQuery($.model.text, $.model.text.length);
        const nextText =
          at !== null
            ? `${$.model.text.slice(0, at.start)}@${message.placeName} `
            : appendToken($.model.text, `@${message.placeName} `);
        return $.set({
          ...$.model,
          text: nextText,
          selectedPlaceId: message.placeId,
          selectedPlaceName: message.placeName,
          error: "",
        });
      }
      case "InsertToken": {
        if (message.token === "place") {
          const nextText = $.model.text.endsWith("@")
            ? $.model.text
            : appendToken($.model.text, "@");
          return $.set({ ...$.model, text: nextText, error: "" });
        }
        if (message.token === "time") {
          return $.set({
            ...$.model,
            text: appendToken($.model.text, "19:00 "),
            error: "",
          });
        }
        const symbol = currencySymbolFor($.props.trip.currency);
        return $.set({
          ...$.model,
          text: appendToken($.model.text, symbol),
          error: "",
        });
      }
      case "ToggleStay": {
        return $.set({
          ...$.model,
          kindOverride: $.model.kindOverride === "stay" ? "" : "stay",
        });
      }
      case "ToggleTransit": {
        return $.set({
          ...$.model,
          kindOverride: $.model.kindOverride === "leg" ? "" : "leg",
        });
      }
      case "ToggleIdea": {
        return $.set({ ...$.model, isIdea: !$.model.isIdea });
      }
      case "SubmitAdd": {
        if ($.model.text.trim() === "") {
          return $.set({ ...$.model, error: "Type a stop or activity first." });
        }
        const preview = buildQuickCapturePreview($.props.trip, {
          text: $.model.text,
          dayId: $.model.dayId,
          kindOverride: $.model.kindOverride,
          isIdea: $.model.isIdea,
          selectedPlaceId: $.model.selectedPlaceId,
        });
        if (preview.actions.length === 0) {
          return $.set({ ...$.model, error: "Nothing to add yet." });
        }
        return $.set({
          ...$.model,
          text: "",
          kindOverride: "",
          isIdea: false,
          selectedPlaceId: "",
          selectedPlaceName: "",
          error: "",
        }).emit(
          QuickCaptureSheetEvents.AddActions({
            actions: preview.actions,
            dayId: $.model.dayId,
          }),
        );
      }
      case "SubmitPaste": {
        const trimmed = $.model.pasteText.trim();
        if (trimmed === "") {
          return $.set({ ...$.model, error: "Paste a link or itinerary text first." });
        }
        const parsed = parsePastedItinerary(trimmed, $.props.trip, {
          ...($.model.dayId !== "" ? { targetDayId: $.model.dayId } : {}),
          mode: "auto",
        });
        if (parsed.actions.length === 0) {
          return $.set({
            ...$.model,
            error: parsed.warnings[0] ?? "Could not recognize any stops in that text.",
          });
        }
        return $.set({ ...$.model, pasteText: "", error: "" }).emit(
          QuickCaptureSheetEvents.SubmitPaste({
            text: trimmed,
            targetDayId: $.model.dayId,
          }),
        );
      }
      case "KeyDown": {
        if (message.composing) {
          return $.model;
        }
        if (message.key === "Escape") {
          return $.emit(QuickCaptureSheetEvents.Close());
        }
        return $.model;
      }
      case "Close": {
        return $.emit(QuickCaptureSheetEvents.Close());
      }
    }
  },
  view: (h, m) => {
    const { trip, busy } = h.props;
    const addPreview =
      m.mode === "add" && m.text.trim() !== ""
        ? buildQuickCapturePreview(trip, {
            text: m.text,
            dayId: m.dayId,
            kindOverride: m.kindOverride,
            isIdea: m.isIdea,
            selectedPlaceId: m.selectedPlaceId,
          })
        : null;
    const atQuery = m.mode === "add" ? detectAtQuery(m.text, m.text.length) : null;
    const placeMatches =
      atQuery !== null
        ? trip.places
            .filter((place) => {
              const q = atQuery.query.toLowerCase();
              if (q === "") {
                return true;
              }
              return (
                place.name.toLowerCase().includes(q) ||
                (place.address?.toLowerCase().includes(q) ?? false)
              );
            })
            .slice(0, 5)
        : [];
    const pastePreview =
      m.mode === "paste" && m.pasteText.trim() !== ""
        ? parsePastedItinerary(m.pasteText, trip, {
            ...(m.dayId !== "" ? { targetDayId: m.dayId } : {}),
            mode: "auto",
          })
        : null;
    const costLabel = `${currencySymbolFor(trip.currency).trim()} Cost`;

    const chip = (
      key: string,
      label: string,
      active: boolean,
      message: typeof QuickCaptureSheetMessage.Type,
      paths: ReadonlyArray<string>,
    ) =>
      h.button
        .key(key)
        .attr("type", "button")
        .class("wb-m-chip", active && "is-active")
        .attr("aria-pressed", active ? "true" : undefined)
        .on("click", message)
        .children(svgIcon(h, 14, "wb-m-svg", ...paths), h.span(label));

    return h.div
      .class("wb-m-sheet-backdrop wb-mobile-only")
      .attr("role", "dialog")
      .attr("aria-modal", "true")
      .attr("aria-label", "Quick capture")
      .on("keydown", (payload) =>
        QuickCaptureSheetMessage.KeyDown({
          key: payload.key,
          composing: payload.composing,
        }),
      )
      .children(
        h.button
          .attr("type", "button")
          .class("wb-m-sheet-scrim")
          .attr("aria-label", "Close quick capture")
          .on("click", QuickCaptureSheetMessage.Close()),
        h.div.class("wb-m-sheet wb-m-sheet--capture").children(
          h.div.class("wb-m-sheet__grabber").attr("aria-hidden", "true"),
          h.header.class("wb-m-sheet__head").children(
            h.div
              .class("wb-m-mode-pills")
              .attr("role", "tablist")
              .attr("aria-label", "Capture mode")
              .children(
                h.button
                  .attr("type", "button")
                  .class("wb-m-mode-pill", m.mode === "add" && "is-active")
                  .attr("role", "tab")
                  .attr("aria-selected", m.mode === "add" ? "true" : "false")
                  .on("click", QuickCaptureSheetMessage.SetMode({ mode: "add" }))
                  .children("Add stop"),
                h.button
                  .attr("type", "button")
                  .class("wb-m-mode-pill", m.mode === "paste" && "is-active")
                  .attr("role", "tab")
                  .attr("aria-selected", m.mode === "paste" ? "true" : "false")
                  .on("click", QuickCaptureSheetMessage.SetMode({ mode: "paste" }))
                  .children("Paste / Import"),
              ),
            h.button
              .attr("type", "button")
              .class("wb-m-icon-btn")
              .attr("aria-label", "Close")
              .on("click", QuickCaptureSheetMessage.Close())
              .children(svgIcon(h, 18, "wb-m-svg", "M6 6l12 12M18 6 6 18")),
          ),
          h.label.class("wb-m-field").children(
            h.span.class("wb-m-field__label").children("Day"),
            h.select
              .class("wb-m-select")
              .value(m.dayId)
              .on("change", ({ value }) => QuickCaptureSheetMessage.SetDay({ dayId: value }))
              .children(
                trip.days.map((day) =>
                  h.option
                    .key(`cap-day:${day.id}`)
                    .attr("value", day.id)
                    .children(day.kind === "bucket" ? `${day.title} (ideas)` : day.title),
                ),
                h.option.key("cap-day:loose").attr("value", "").children("Loose thoughts"),
              ),
          ),
          m.mode === "add"
            ? h.form
                .class("wb-m-capture-form")
                .on("submit", QuickCaptureSheetMessage.SubmitAdd())
                .children(
                  h.input
                    .class("wb-m-input")
                    .attr("type", "text")
                    .attr("autocomplete", "off")
                    .attr("enterkeyhint", "done")
                    .attr("aria-label", "New stop or activity")
                    .attr("placeholder", "19:30 Dinner @Bouillon Chartier €32")
                    .value(m.text)
                    .on("input", ({ value }) => QuickCaptureSheetMessage.SetText({ value })),
                  placeMatches.length > 0 &&
                    h.ul
                      .class("wb-m-place-suggestions")
                      .attr("role", "listbox")
                      .attr("aria-label", "Saved places")
                      .children(
                        placeMatches.map((place) =>
                          h.li.key(`cap-place:${place.id}`).children(
                            h.button
                              .attr("type", "button")
                              .class("wb-m-place-option")
                              .on(
                                "click",
                                QuickCaptureSheetMessage.PickPlace({
                                  placeId: place.id,
                                  placeName: place.name,
                                }),
                              )
                              .children(
                                h.strong.children(place.name),
                                place.address !== undefined && place.address !== ""
                                  ? h.span.children(place.address)
                                  : null,
                              ),
                          ),
                        ),
                      ),
                  addPreview !== null &&
                    addPreview.badges.length > 0 &&
                    h.div
                      .class("wb-m-preview-badges")
                      .attr("aria-live", "polite")
                      .children(
                        addPreview.badges.map((badge) =>
                          h.span
                            .key(`b:${badge.id}`)
                            .class("wb-m-badge", `is-${badge.tone}`)
                            .children(badge.label),
                        ),
                      ),
                  h.div
                    .class("wb-m-chips")
                    .attr("aria-label", "Quick insert tokens")
                    .children(
                      chip(
                        "tok-place",
                        "@ Place",
                        false,
                        QuickCaptureSheetMessage.InsertToken({ token: "place" }),
                        [
                          "M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10Z",
                          "M12 11a2 2 0 1 0 0-.01",
                        ],
                      ),
                      chip(
                        "tok-time",
                        "Time",
                        false,
                        QuickCaptureSheetMessage.InsertToken({ token: "time" }),
                        ["M12 7v5l3 2", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z"],
                      ),
                      chip(
                        "tok-stay",
                        "Stay",
                        m.kindOverride === "stay",
                        QuickCaptureSheetMessage.ToggleStay(),
                        ["M3 18V8M3 14h18v4", "M7 14v-3h4v3", "M11 11h7a3 3 0 0 1 3 3"],
                      ),
                      chip(
                        "tok-transit",
                        "Transit",
                        m.kindOverride === "leg",
                        QuickCaptureSheetMessage.ToggleTransit(),
                        ["M4 17h16M16 13l4 4-4 4", "M5 7h8a3 3 0 0 1 3 3v3"],
                      ),
                      chip(
                        "tok-cost",
                        costLabel,
                        false,
                        QuickCaptureSheetMessage.InsertToken({ token: "cost" }),
                        [
                          "M12 3v18",
                          "M16 7.5c0-1.9-1.8-3-4-3s-4 1.1-4 3 1.8 2.8 4 3.5 4 1.6 4 3.5-1.8 3-4 3-4-1.1-4-3",
                        ],
                      ),
                      chip("tok-idea", "Idea", m.isIdea, QuickCaptureSheetMessage.ToggleIdea(), [
                        "M9 18h6M10 21h4",
                        "M12 3a6 6 0 0 0-3.5 10.9c.7.5 1.1 1.3 1.1 2.1h4.8c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3Z",
                      ]),
                    ),
                  m.error !== ""
                    ? h.p.class("wb-m-error-text").attr("role", "alert").children(m.error)
                    : null,
                  h.footer.class("wb-m-sheet__foot").children(
                    h.button
                      .attr("type", "submit")
                      .class("wb-m-btn wb-m-btn--primary wb-m-btn--block")
                      .disabled(busy || m.text.trim() === "")
                      .children("Add"),
                  ),
                )
            : h.form
                .class("wb-m-capture-form")
                .on("submit", QuickCaptureSheetMessage.SubmitPaste())
                .children(
                  h.textarea
                    .class("wb-m-textarea")
                    .attr("rows", "6")
                    .attr("aria-label", "Paste itinerary, booking confirmation, or map links")
                    .attr(
                      "placeholder",
                      "Paste Booking.com, Airbnb, Google Maps links, or rough itinerary notes…",
                    )
                    .value(m.pasteText)
                    .on("input", ({ value }) => QuickCaptureSheetMessage.SetPasteText({ value })),
                  pastePreview !== null && pastePreview.actions.length > 0
                    ? h.div
                        .class("wb-m-paste-preview")
                        .attr("aria-live", "polite")
                        .children(
                          h.strong.children(pastePreview.title),
                          pastePreview.summaryLines.length > 0
                            ? h.ul.children(
                                pastePreview.summaryLines
                                  .slice(0, 4)
                                  .map((line, index) => h.li.key(`mp:${index}`).children(line)),
                              )
                            : null,
                        )
                    : null,
                  m.error !== ""
                    ? h.p.class("wb-m-error-text").attr("role", "alert").children(m.error)
                    : null,
                  h.footer.class("wb-m-sheet__foot").children(
                    h.button
                      .attr("type", "submit")
                      .class("wb-m-btn wb-m-btn--primary wb-m-btn--block")
                      .disabled(busy || m.pasteText.trim() === "")
                      .children("Create suggestion card"),
                  ),
                ),
        ),
      );
  },
});
