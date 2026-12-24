import type { ProjectedLeg, ProjectedPin } from "../geo.ts";
import {
  appleLegUrl,
  applePlaceUrl,
  distanceKm,
  estimateLegMinutes,
  formatDistance,
  formatDurationMin,
  googleLegUrl,
  modeLabel,
} from "../mapsLinks.ts";
import type { Trip } from "../types.ts";
import { validCoordinates } from "./camera.ts";
import { describeProjectedPin, legEndpoints, legLabel } from "./geometry.ts";
import { createEntryIcon, createKindIcon, createModeIcon, createPopupIcon } from "./markers.ts";
import {
  LEG_ACTION_APPLE,
  LEG_ACTION_GOOGLE,
  LEG_ACTION_ZOOM,
  LEG_DESTINATION_FALLBACK,
  LEG_DISTANCE_SEPARATOR,
  LEG_ESTIMATE_PREFIX,
  LEG_ESTIMATE_SUFFIX,
  LEG_ORIGIN_FALLBACK,
  LEG_POPUP_CLASS,
  LEG_ROUTE_ARROW,
  PLACE_ACTION_APPLE,
  PLACE_ACTION_GOOGLE,
  type ProjectedPinGroup,
} from "./types.ts";

export function buildLegPopupContent(
  doc: Document,
  leg: ProjectedLeg,
  onClose: () => void,
  onZoom: (leg: ProjectedLeg) => void,
): HTMLElement {
  const { from, to } = legEndpoints(leg);
  const fromLabel = legLabel(leg.fromLabel, LEG_ORIGIN_FALLBACK);
  const toLabel = legLabel(leg.toLabel, LEG_DESTINATION_FALLBACK);
  const distance = leg.distanceKm ?? distanceKm(from, to);
  const minutes = leg.estimatedMin ?? estimateLegMinutes(distance, leg.mode);
  const root = doc.createElement("article");
  root.className = LEG_POPUP_CLASS;
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Route leg from ${fromLabel} to ${toLabel}`);

  const header = doc.createElement("header");
  header.className = "street-popup__head";
  const kicker = doc.createElement("span");
  kicker.className = "street-popup__kicker";
  const kickerText = doc.createElement("span");
  kickerText.textContent = modeLabel(leg.mode);
  kicker.append(createModeIcon(doc, leg.mode, 13, "street-popup__kicker-icon"), kickerText);
  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "street-popup__close";
  closeButton.setAttribute("aria-label", "Close route leg");
  closeButton.appendChild(createPopupIcon(doc, "close"));
  closeButton.addEventListener("click", onClose);
  header.append(kicker, closeButton);

  const title = doc.createElement("h3");
  title.className = "street-popup__title";
  title.textContent = `${fromLabel}${LEG_ROUTE_ARROW}${toLabel}`;

  const meta = doc.createElement("p");
  meta.className = "street-popup__meta";
  meta.textContent = `${formatDistance(distance)}${LEG_DISTANCE_SEPARATOR}${LEG_ESTIMATE_PREFIX}${formatDurationMin(minutes)}${LEG_ESTIMATE_SUFFIX}`;

  const actions = doc.createElement("div");
  actions.className = "street-popup__actions";
  const googleLink = doc.createElement("a");
  googleLink.className = "street-popup__action street-popup__action--primary";
  googleLink.href = googleLegUrl(from, to, leg.mode);
  googleLink.target = "_blank";
  googleLink.rel = "noopener noreferrer";
  googleLink.setAttribute(
    "aria-label",
    `Directions from ${fromLabel} to ${toLabel} in Google Maps`,
  );
  googleLink.appendChild(createPopupIcon(doc, "external"));
  const googleText = doc.createElement("span");
  googleText.textContent = LEG_ACTION_GOOGLE;
  googleLink.appendChild(googleText);

  const appleLink = doc.createElement("a");
  appleLink.className = "street-popup__action";
  appleLink.href = appleLegUrl(from, to, leg.mode);
  appleLink.target = "_blank";
  appleLink.rel = "noopener noreferrer";
  appleLink.setAttribute("aria-label", `Directions from ${fromLabel} to ${toLabel} in Apple Maps`);
  appleLink.appendChild(createPopupIcon(doc, "external"));
  const appleText = doc.createElement("span");
  appleText.textContent = LEG_ACTION_APPLE;
  appleLink.appendChild(appleText);

  const zoomButton = doc.createElement("button");
  zoomButton.type = "button";
  zoomButton.className = "street-popup__action";
  zoomButton.setAttribute("aria-label", "Zoom to leg");
  zoomButton.appendChild(createPopupIcon(doc, "street"));
  const zoomText = doc.createElement("span");
  zoomText.textContent = LEG_ACTION_ZOOM;
  zoomButton.appendChild(zoomText);
  zoomButton.addEventListener("click", () => onZoom(leg));

  actions.append(googleLink, appleLink, zoomButton);
  root.append(header, title, meta, actions);
  return root;
}

export function buildPlacePopupContent(
  doc: Document,
  trip: Trip,
  pin: ProjectedPin,
  group: ProjectedPinGroup | undefined,
  selectedId: string,
  onClose: () => void,
  onZoomToStreet: (pin: ProjectedPin) => void,
): HTMLElement {
  const visitCount = group?.visitIds.length ?? pin.visitIds.length;
  const details = describeProjectedPin(trip, pin, selectedId, visitCount);
  const root = doc.createElement("article");
  root.className = `street-popup street-popup--${pin.role}`;
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Place details for ${details.title}`);

  const header = doc.createElement("header");
  header.className = "street-popup__head";
  const kicker = doc.createElement("span");
  kicker.className = "street-popup__kicker";
  const entryId = selectedId !== "" && pin.visitIds.includes(selectedId) ? selectedId : pin.entryId;
  const entry = trip.entries.find((item) => item.id === entryId);
  if (pin.role === "stay") {
    kicker.appendChild(createKindIcon(doc, "stay", 13, "street-popup__kicker-icon"));
  } else if (pin.role === "idea") {
    kicker.appendChild(
      createEntryIcon(doc, pin.kind ?? "note", entry?.mode, 13, "street-popup__kicker-icon"),
    );
  } else if (pin.role === "option-inactive") {
    kicker.appendChild(createKindIcon(doc, "group", 13, "street-popup__kicker-icon"));
  }
  const kickerText = doc.createElement("span");
  kickerText.textContent = details.kicker;
  kicker.appendChild(kickerText);
  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "street-popup__close";
  closeButton.setAttribute("aria-label", "Close place details");
  closeButton.appendChild(createPopupIcon(doc, "close"));
  closeButton.addEventListener("click", onClose);
  header.append(kicker, closeButton);

  const title = doc.createElement("h3");
  title.className = "street-popup__title";
  title.textContent = details.title;
  root.append(header, title);

  if (details.visit !== "") {
    const visit = doc.createElement("p");
    visit.className = "street-popup__visit";
    visit.textContent = details.visit;
    root.append(visit);
  }
  if (details.meta !== "") {
    const meta = doc.createElement("p");
    meta.className = "street-popup__meta";
    meta.textContent = details.meta;
    root.append(meta);
  }
  if (details.note !== "") {
    const note = doc.createElement("p");
    note.className = "street-popup__note";
    note.textContent = details.note;
    root.append(note);
  }
  if (details.address !== "") {
    const address = doc.createElement("p");
    address.className = "street-popup__address";
    address.textContent = details.address;
    root.append(address);
  }

  const actions = doc.createElement("div");
  actions.className = "street-popup__actions";
  const zoomButton = doc.createElement("button");
  zoomButton.type = "button";
  zoomButton.className = "street-popup__action";
  zoomButton.setAttribute("aria-label", "Zoom to street");
  zoomButton.appendChild(createPopupIcon(doc, "street"));
  const zoomText = doc.createElement("span");
  zoomText.textContent = "Zoom";
  zoomButton.appendChild(zoomText);
  zoomButton.addEventListener("click", () => onZoomToStreet(pin));

  const directions = doc.createElement("a");
  directions.className = "street-popup__action street-popup__action--primary";
  directions.href = details.directions;
  directions.target = "_blank";
  directions.rel = "noopener noreferrer";
  directions.setAttribute("aria-label", `Directions to ${details.title} in Google Maps`);
  directions.appendChild(createPopupIcon(doc, "external"));
  const directionsText = doc.createElement("span");
  directionsText.textContent = PLACE_ACTION_GOOGLE;
  directions.appendChild(directionsText);

  const placeCoords = validCoordinates(pin.lat, pin.lon) ?? {
    lat: 0,
    lon: 0,
  };
  const apple = doc.createElement("a");
  apple.className = "street-popup__action";
  apple.href = applePlaceUrl(placeCoords.lat, placeCoords.lon, details.title);
  apple.target = "_blank";
  apple.rel = "noopener noreferrer";
  apple.setAttribute("aria-label", `Open ${details.title} in Apple Maps`);
  apple.appendChild(createPopupIcon(doc, "external"));
  const appleText = doc.createElement("span");
  appleText.textContent = PLACE_ACTION_APPLE;
  apple.appendChild(appleText);
  actions.append(zoomButton, directions, apple);
  root.append(actions);
  return root;
}

export function placePopupKeyFor(
  trip: Trip,
  pin: ProjectedPin,
  group: ProjectedPinGroup | undefined,
  selectedId: string,
): string {
  const details = describeProjectedPin(
    trip,
    pin,
    selectedId,
    group?.visitIds.length ?? pin.visitIds.length,
  );
  return JSON.stringify([
    pin.id,
    selectedId,
    pin.role,
    details.kicker,
    details.title,
    details.visit,
    details.note,
    details.address,
    details.meta,
    details.directions,
  ]);
}
