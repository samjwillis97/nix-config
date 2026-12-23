import type { OutlineViewState } from "./types.ts";

type H = OutlineViewState["h"];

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

export const renderCalendarIcon = (h: H, size = "13", className = "wb-out__icon--date") =>
  iconSvg(
    h,
    size,
    className,
    h.rect.attrs({ x: "2", y: "3", width: "12", height: "11", rx: "2" }),
    h.path.attrs({ d: "M5 1.8v2.4M11 1.8v2.4M2 6.5h12" }),
  );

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
  iconSvg(
    h,
    size,
    className,
    h.path.attrs({
      d: "M8 2a4 4 0 0 0-2.2 7.34c.46.31.7.82.7 1.38V11h3v-.28c0-.56.24-1.07.7-1.38A4 4 0 0 0 8 2z",
    }),
    h.path.attrs({ d: "M6.5 13h3M7 14.5h2" }),
  );

export const renderAlertIcon = (h: H, size = "12", className = "wb-out__icon--warn") =>
  iconSvg(
    h,
    size,
    className,
    h.path.attrs({
      d: "M7.14 2.6a1 1 0 0 1 1.72 0l5.1 8.85A1 1 0 0 1 13.1 13H2.9a1 1 0 0 1-.86-1.55z",
    }),
    h.path.attrs({ d: "M8 6.2v3.1M8 11.1h.01" }),
  );

export const renderSplitIcon = (h: H, size = "12", className = "wb-out__icon--split") =>
  iconSvg(
    h,
    size,
    className,
    h.path.attrs({ d: "M2.5 4.5h2.2c1.2 0 1.9.7 2.8 2l1.4 2c.9 1.3 1.6 2 2.8 2h1.8" }),
    h.path.attrs({ d: "M11.6 8.6l1.9 1.9-1.9 1.9" }),
    h.path.attrs({ d: "M2.5 11.5h2.2c.8 0 1.4-.3 2-.9" }),
    h.path.attrs({ d: "M9.3 5.4c.6-.6 1.2-.9 2.2-.9h2" }),
    h.path.attrs({ d: "M11.6 2.6l1.9 1.9-1.9 1.9" }),
  );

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
