import type { Entry, Kind, Mode } from "../types.ts";
import type { OutlineViewState } from "./types.ts";

type H = OutlineViewState["h"];

export interface IconPrimitive {
  readonly tag: "path" | "circle" | "rect";
  readonly attrs: Readonly<Record<string, string>>;
}

// Uniform 1.5px-stroke monochrome SVG geometry shared by outline, TravelDay, and DetailsDrawer.
const KIND_ICON_PRIMITIVES: Record<Kind, readonly IconPrimitive[]> = {
  // Map pin
  visit: [
    {
      tag: "path",
      attrs: {
        d: "M8 1.9a4.3 4.3 0 0 0-4.3 4.3c0 3.2 4.3 7.9 4.3 7.9s4.3-4.7 4.3-7.9A4.3 4.3 0 0 0 8 1.9z",
      },
    },
    { tag: "circle", attrs: { cx: "8", cy: "6.2", r: "1.6" } },
  ],
  // Bed
  stay: [
    { tag: "path", attrs: { d: "M2 12.6V4.4M2 9.4h12v3.2" } },
    { tag: "path", attrs: { d: "M2 7.2h3.4a1.6 1.6 0 0 1 1.6 1.6v.6" } },
    { tag: "path", attrs: { d: "M7 7.4h5a2 2 0 0 1 2 2" } },
    { tag: "path", attrs: { d: "M2 11h12" } },
  ],
  // Utensils (fork & knife)
  meal: [
    { tag: "path", attrs: { d: "M4.5 2.2v4.1a1.9 1.9 0 0 0 1.9 1.9v5.6" } },
    { tag: "path", attrs: { d: "M3 2.2v3.3M6 2.2v3.3" } },
    { tag: "path", attrs: { d: "M11.6 13.8V2.2c1.4.4 2.1 1.8 2.1 3.7v2.3h-2.1" } },
  ],
  // Transit arrow / route
  leg: [
    { tag: "path", attrs: { d: "M2.2 11.8h11.6" } },
    { tag: "path", attrs: { d: "M10.8 8.8l3 3-3 3" } },
    { tag: "circle", attrs: { cx: "4.1", cy: "6.2", r: "1.7" } },
    { tag: "path", attrs: { d: "M5.8 6.2h5.1a1.6 1.6 0 0 1 1.6 1.6v1.1" } },
  ],
  // Document lines
  note: [
    { tag: "rect", attrs: { x: "3", y: "2", width: "10", height: "12", rx: "1.8" } },
    { tag: "path", attrs: { d: "M5.5 5.6h5M5.5 8.2h5M5.5 10.8h3.2" } },
  ],
  // Split / compare arrows
  group: [
    { tag: "path", attrs: { d: "M2.5 4.5h2.2c1.2 0 1.9.7 2.8 2l1.4 2c.9 1.3 1.6 2 2.8 2h1.8" } },
    { tag: "path", attrs: { d: "M11.6 8.6l1.9 1.9-1.9 1.9" } },
    { tag: "path", attrs: { d: "M2.5 11.5h2.2c.8 0 1.4-.3 2-.9" } },
    { tag: "path", attrs: { d: "M9.3 5.4c.6-.6 1.2-.9 2.2-.9h2" } },
    { tag: "path", attrs: { d: "M11.6 2.6l1.9 1.9-1.9 1.9" } },
  ],
};

const MODE_ICON_PRIMITIVES: Record<Mode, readonly IconPrimitive[]> = {
  // Walking person
  walk: [
    { tag: "circle", attrs: { cx: "8.8", cy: "3", r: "1.2" } },
    { tag: "path", attrs: { d: "M6 7.4l2.1-1.5 1.8 1.9 2.1.6" } },
    { tag: "path", attrs: { d: "M8.1 5.9l-.8 3.6 2.4 2.1.6 2.5" } },
    { tag: "path", attrs: { d: "M7.3 9.5l-2.3 4.4" } },
  ],
  // Bicycle
  cycle: [
    { tag: "circle", attrs: { cx: "4.2", cy: "10.8", r: "2.3" } },
    { tag: "circle", attrs: { cx: "11.8", cy: "10.8", r: "2.3" } },
    { tag: "path", attrs: { d: "M4.2 10.8l2.5-4.3h3.2l1.9 4.3" } },
    { tag: "path", attrs: { d: "M6.7 6.5l1.5 4.3H4.2M9.9 6.5l-.6-1.8H11" } },
  ],
  // Car
  drive: [
    {
      tag: "path",
      attrs: { d: "M2.6 9.2l1.2-3.4A1.5 1.5 0 0 1 5.2 4.8h5.6a1.5 1.5 0 0 1 1.4 1l1.2 3.4" },
    },
    { tag: "rect", attrs: { x: "2", y: "8.8", width: "12", height: "3.4", rx: "1" } },
    { tag: "path", attrs: { d: "M3.8 12.2v1.3M12.2 12.2v1.3" } },
    { tag: "circle", attrs: { cx: "4.6", cy: "10.5", r: "0.6" } },
    { tag: "circle", attrs: { cx: "11.4", cy: "10.5", r: "0.6" } },
  ],
  // Train
  train: [
    { tag: "rect", attrs: { x: "3.4", y: "2.2", width: "9.2", height: "9.4", rx: "2" } },
    { tag: "path", attrs: { d: "M3.4 6.8h9.2" } },
    { tag: "circle", attrs: { cx: "5.7", cy: "9.4", r: "0.7" } },
    { tag: "circle", attrs: { cx: "10.3", cy: "9.4", r: "0.7" } },
    { tag: "path", attrs: { d: "M5 11.6l-1.3 2.2M11 11.6l1.3 2.2" } },
  ],
  // Airplane
  flight: [
    {
      tag: "path",
      attrs: {
        d: "M13.6 2.4c.5.5.2 1.6-.6 2.4l-2.1 2.1 1.5 5.4-1.3 1.3-2.5-4.4-2.4 2.4.4 2.1-1 .9-1.4-2.3-2.3-1.4.9-1 2.1.4 2.4-2.4-4.4-2.5 1.3-1.3 5.4 1.5 2.1-2.1c.8-.8 1.9-1.1 2.4-.6z",
      },
    },
  ],
  // Ferry / boat
  ferry: [
    {
      tag: "path",
      attrs: { d: "M4.2 8.2V4.6A1.1 1.1 0 0 1 5.3 3.5h5.4a1.1 1.1 0 0 1 1.1 1.1v3.6" },
    },
    { tag: "path", attrs: { d: "M6.5 3.5V2.2h3v1.3" } },
    {
      tag: "path",
      attrs: { d: "M2.3 9.2L8 6.8l5.7 2.4-1.1 3a1.2 1.2 0 0 1-1.1.8H4.5a1.2 1.2 0 0 1-1.1-.8z" },
    },
    { tag: "path", attrs: { d: "M2.5 14.1c1-.7 2-.7 3 0s2 .7 3 0 2-.7 3 0" } },
  ],
  // Bus
  bus: [
    { tag: "rect", attrs: { x: "3", y: "2.4", width: "10", height: "9.4", rx: "1.8" } },
    { tag: "path", attrs: { d: "M3 7.6h10M3 4.8h10" } },
    { tag: "circle", attrs: { cx: "5.5", cy: "9.8", r: "0.7" } },
    { tag: "circle", attrs: { cx: "10.5", cy: "9.8", r: "0.7" } },
    { tag: "path", attrs: { d: "M4.6 11.8v1.8M11.4 11.8v1.8" } },
  ],
  // Generic transit compass
  other: [
    { tag: "circle", attrs: { cx: "8", cy: "8", r: "5.8" } },
    { tag: "path", attrs: { d: "M10.4 5.6l-1.5 3.3-3.3 1.5 1.5-3.3z" } },
  ],
};

const CALENDAR_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  { tag: "rect", attrs: { x: "2", y: "3", width: "12", height: "11", rx: "2" } },
  { tag: "path", attrs: { d: "M5 1.8v2.4M11 1.8v2.4M2 6.5h12" } },
];

const IDEA_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  {
    tag: "path",
    attrs: {
      d: "M8 2a4 4 0 0 0-2.2 7.34c.46.31.7.82.7 1.38V11h3v-.28c0-.56.24-1.07.7-1.38A4 4 0 0 0 8 2z",
    },
  },
  { tag: "path", attrs: { d: "M6.5 13h3M7 14.5h2" } },
];

const ALERT_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  {
    tag: "path",
    attrs: { d: "M7.14 2.6a1 1 0 0 1 1.72 0l5.1 8.85A1 1 0 0 1 13.1 13H2.9a1 1 0 0 1-.86-1.55z" },
  },
  { tag: "path", attrs: { d: "M8 6.2v3.1M8 11.1h.01" } },
];

const CLOCK_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  { tag: "circle", attrs: { cx: "8", cy: "8", r: "5.8" } },
  { tag: "path", attrs: { d: "M8 4.8V8l2.2 1.6" } },
];

const LOCK_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  { tag: "rect", attrs: { x: "3.2", y: "7", width: "9.6", height: "6.8", rx: "1.6" } },
  { tag: "path", attrs: { d: "M5.3 7V5.1a2.7 2.7 0 0 1 5.4 0V7" } },
];

const SPARK_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  {
    tag: "path",
    attrs: {
      d: "M8 1.5l1.45 4.2L13.5 7.2l-4.05 1.5L8 12.9l-1.45-4.2L2.5 7.2l4.05-1.5L8 1.5z",
    },
  },
  { tag: "path", attrs: { d: "M12.7 2.2v1.8M11.8 3.1h1.8" } },
];

const SUN_ICON_PRIMITIVES: readonly IconPrimitive[] = [
  { tag: "circle", attrs: { cx: "8", cy: "8", r: "2.8" } },
  {
    tag: "path",
    attrs: {
      d: "M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1",
    },
  },
];

export function kindIconPrimitives(kind: Kind): readonly IconPrimitive[] {
  return KIND_ICON_PRIMITIVES[kind];
}

export function modeIconPrimitives(mode: Mode): readonly IconPrimitive[] {
  return MODE_ICON_PRIMITIVES[mode];
}

export function entryIconPrimitives(entry: Pick<Entry, "kind" | "mode">): readonly IconPrimitive[] {
  if (entry.kind === "leg" && entry.mode !== undefined) {
    return MODE_ICON_PRIMITIVES[entry.mode];
  }
  return KIND_ICON_PRIMITIVES[entry.kind];
}

export const calendarIconPrimitives = CALENDAR_ICON_PRIMITIVES;
export const alertIconPrimitives = ALERT_ICON_PRIMITIVES;
export const sunIconPrimitives = SUN_ICON_PRIMITIVES;

function renderPrimitives(h: H, primitives: readonly IconPrimitive[]) {
  return primitives.map((item) => {
    if (item.tag === "circle") {
      return h.circle.attrs(item.attrs);
    }
    if (item.tag === "rect") {
      return h.rect.attrs(item.attrs);
    }
    return h.path.attrs(item.attrs);
  });
}

function iconSvg(h: H, size: string, className: string, ...children: ReadonlyArray<unknown>) {
  return h.svg
    .attrs({
      width: size,
      height: size,
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class("wb-out__icon", className)
    .children(...(children as Parameters<ReturnType<typeof h.svg.class>["children"]>));
}

function kindIconSvg(
  h: H,
  primitives: readonly IconPrimitive[],
  size: string,
  extraClass?: string,
) {
  return h.svg
    .attrs({
      width: size,
      height: size,
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class("wb-kind-icon", extraClass)
    .children(
      ...(renderPrimitives(h, primitives) as Parameters<
        ReturnType<typeof h.svg.class>["children"]
      >),
    );
}

export const renderKindIcon = (h: H, kind: Kind, size = "14", extraClass?: string) =>
  kindIconSvg(h, KIND_ICON_PRIMITIVES[kind], size, extraClass);

export const renderModeIcon = (h: H, mode: Mode, size = "13", extraClass?: string) =>
  kindIconSvg(h, MODE_ICON_PRIMITIVES[mode], size, extraClass);

export const renderEntryIcon = (
  h: H,
  entry: Pick<Entry, "kind" | "mode">,
  size = "14",
  extraClass?: string,
) => kindIconSvg(h, entryIconPrimitives(entry), size, extraClass);

export const renderCalendarIcon = (h: H, size = "13", className = "wb-out__icon--date") =>
  iconSvg(h, size, className, ...renderPrimitives(h, CALENDAR_ICON_PRIMITIVES));

export const renderInboxIcon = (h: H, size = "14", className = "wb-out__icon--inbox") =>
  iconSvg(
    h,
    size,
    className,
    h.path.attrs({ d: "M2.5 9.2L4.2 3.4A1 1 0 0 1 5.16 2.7h5.68a1 1 0 0 1 .96.7l1.7 5.8" }),
    h.path.attrs({
      d: "M2.5 9.2h3.1l1 1.8h2.8l1-1.8h3.1v3.1a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z",
    }),
  );

export const renderIdeaIcon = (h: H, size = "13", className = "wb-out__icon--idea") =>
  kindIconSvg(h, IDEA_ICON_PRIMITIVES, size, `wb-out__icon ${className}`);

export const renderAlertIcon = (h: H, size = "12", className = "wb-out__icon--warn") =>
  iconSvg(h, size, className, ...renderPrimitives(h, ALERT_ICON_PRIMITIVES));

export const renderClockIcon = (h: H, size = "12", className = "wb-out__icon--clock") =>
  iconSvg(h, size, className, ...renderPrimitives(h, CLOCK_ICON_PRIMITIVES));

export const renderLockIcon = (h: H, size = "11", className = "wb-out__icon--lock") =>
  iconSvg(h, size, className, ...renderPrimitives(h, LOCK_ICON_PRIMITIVES));

export const renderSparkIcon = (h: H, size = "13", className = "wb-out__icon--spark") =>
  iconSvg(h, size, className, ...renderPrimitives(h, SPARK_ICON_PRIMITIVES));

export const renderSunIcon = (h: H, size = "11", className = "wb-out__icon--sun") =>
  iconSvg(h, size, className, ...renderPrimitives(h, SUN_ICON_PRIMITIVES));

export const renderSplitIcon = (h: H, size = "12", className = "wb-out__icon--split") =>
  kindIconSvg(h, KIND_ICON_PRIMITIVES.group, size, `wb-out__icon ${className}`);

export const renderFocusIcon = (h: H, size = "12", className = "wb-out__icon--focus") =>
  iconSvg(
    h,
    size,
    className,
    h.circle.attrs({ cx: "8", cy: "8", r: "3" }),
    h.path.attrs({ d: "M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" }),
  );

export const renderChevronLeftIcon = (h: H, size = "14") =>
  iconSvg(h, size, "wb-out__icon--nudge", h.path.attrs({ d: "M9.8 3.5L5.2 8l4.6 4.5" }));

export const renderChevronRightIcon = (h: H, size = "14") =>
  iconSvg(h, size, "wb-out__icon--nudge", h.path.attrs({ d: "M6.2 3.5L10.8 8l-4.6 4.5" }));

export const renderExternalLinkIcon = (h: H, size = "10", className = "wb-out__icon--ext") =>
  iconSvg(
    h,
    size,
    className,
    h.path.attrs({
      d: "M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5",
    }),
    h.path.attrs({ d: "M9.5 2.5h4v4" }),
    h.path.attrs({ d: "M13.5 2.5L7 9" }),
  );
