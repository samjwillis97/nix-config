import { entryEmoji } from "../mapsLinks.ts";
import {
  MARKER_GHOST_Z,
  MARKER_IDEA_Z,
  MARKER_SELECTED_Z,
  MARKER_STAY_Z,
  MARKER_STOP_Z,
  POPUP_ICON_PATHS,
  STAY_ICON_PATHS,
  SVG_NAMESPACE,
  type PopupIcon,
  type ProjectedPinGroup,
} from "./types.ts";

function createSvgIcon(
  doc: Document,
  paths: readonly string[],
  size: number,
  strokeWidth: string,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", strokeWidth);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function createPopupIcon(doc: Document, icon: PopupIcon): SVGSVGElement {
  return createSvgIcon(doc, POPUP_ICON_PATHS[icon], 14, "1.5");
}

export function fillPinDisc(doc: Document, disc: HTMLElement, group: ProjectedPinGroup): void {
  const pin = group.primaryPin;
  disc.textContent = "";
  disc.className = `street-pin street-pin--${group.role}`;
  if (pin.color !== undefined && pin.color !== "") {
    disc.style.setProperty("--pin-color", pin.color);
  } else {
    disc.style.removeProperty("--pin-color");
  }
  if (group.role === "stop") {
    disc.textContent = String(group.number ?? pin.number ?? 1);
    return;
  }
  if (group.role === "stay") {
    disc.appendChild(createSvgIcon(doc, STAY_ICON_PATHS, 14, "1.7"));
    return;
  }
  if (group.role === "idea") {
    const emoji = doc.createElement("span");
    emoji.className = "street-pin__emoji";
    emoji.textContent = pin.emoji ?? entryEmoji(pin.kind ?? "note");
    disc.appendChild(emoji);
    return;
  }
  if (group.role === "option-inactive") {
    const dot = doc.createElement("span");
    dot.className = "street-pin__dot";
    disc.appendChild(dot);
  }
}

export function pinGroupLabel(group: ProjectedPinGroup): string {
  const pin = group.primaryPin;
  const place = pin.label.trim() || pin.title.trim() || "Place";
  const count = group.visitIds.length > 1 ? `, ${group.visitIds.length} visits` : "";
  const dimmed = group.inScope ? "" : " (out of focus)";
  switch (group.role) {
    case "stop": {
      return `Stop ${group.number ?? pin.number ?? 1}: ${place}${count}${dimmed}`;
    }
    case "stay": {
      return `Stay: ${place}${count}${dimmed}`;
    }
    case "idea": {
      return `Idea: ${place}${count}${dimmed}`;
    }
    case "option-inactive": {
      return `Inactive option: ${place}${count}${dimmed}`;
    }
  }
}

export function markerZOffset(group: ProjectedPinGroup, coLocatedStay: boolean = false): number {
  if (group.selectedId !== null) {
    return MARKER_SELECTED_Z;
  }
  const base = !group.inScope ? 0 : 250;
  switch (group.role) {
    case "stop": {
      const stopNumber = group.number ?? group.primaryPin.number ?? 1;
      // Earlier stops sit above later stops so Stop 1 stays visible atop tight overview clusters.
      const orderBonus = Math.max(0, 100 - stopNumber);
      return base + MARKER_STOP_Z + orderBonus;
    }
    case "stay": {
      // Keep co-located offset stay badges cleanly clickable atop their stop shoulder.
      return base + (coLocatedStay ? MARKER_STOP_Z + 105 : MARKER_STAY_Z);
    }
    case "idea": {
      return base + MARKER_IDEA_Z;
    }
    case "option-inactive": {
      return base + MARKER_GHOST_Z;
    }
  }
}
