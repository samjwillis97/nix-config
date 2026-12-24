import type { LatLon, MapStop, ProjectedLeg, ProjectedPin, ProjectedPinRole } from "../geo.ts";
import {
  distanceKm,
  estimateLegMinutes,
  formatDurationMin,
  legColor,
  modeLabel,
} from "../mapsLinks.ts";
import type { Mode, Trip } from "../types.ts";
import {
  alignLonToReference,
  arcLatLngs,
  directionsUrl,
  haversineMeters,
  validCoordinates,
  worldPointToLatLng,
} from "./camera.ts";
import { legVisualStyle } from "./style.ts";
import {
  DETOUR_FALLBACK_LABEL,
  DETOUR_FIRST_STOP_NUMBER,
  DETOUR_KEY_DECIMALS,
  DETOUR_LEGACY_MARKER_KEY,
  DETOUR_MAYBE_PREFIX,
  DETOUR_MIN_WAYPOINTS,
  DETOUR_NUMBER_LABEL_SEPARATOR,
  DETOUR_NUMBERED_MAYBE_PREFIX,
  DETOUR_STOP_MARKER_KEY_PREFIX,
  DETOUR_WAYPOINT_KIND_STOP,
  GHOST_OPACITY,
  INTERCITY_MODE_MATCH_KM,
  NEARBY_THRESHOLD_METERS,
  OUT_OF_SCOPE_OPACITY,
  STAY_COLOCATED_METERS,
  STAY_COLOCATED_OFFSET,
  STAY_COLOCATED_OFFSET_COMPACT,
  type GeoFeature,
  type GeoLineString,
  type GeoPoint,
  type LegEntryLinks,
  type PinProximity,
  type ProjectedPinGroup,
  type StopDetails,
  type StopGroup,
  type StreetDetour,
  type StreetDetourStopMarker,
  type StreetDetourWaypoint,
  type StreetLegCollection,
  type StreetLegCollections,
  type StreetLegLabelCollection,
  type StreetLegLabelProperties,
  type StreetLegProperties,
  type StreetProposalGhostPin,
} from "./types.ts";

export function legSelectionTargetId(leg: ProjectedLeg): string {
  const links = leg as ProjectedLeg & LegEntryLinks;
  return links.entryId ?? links.fromEntryId ?? links.toEntryId ?? "";
}

// Nearby is optional in the projection model; absent means not marked nearby.
export function pinIsNearby(pin: ProjectedPin): boolean {
  return (pin as ProjectedPin & PinProximity).nearby === true;
}

// Prefer the place label, then fall back to the entry title.
export function projectedPinLabel(pin: ProjectedPin): string {
  const label = pin.label.trim();
  if (label !== "") {
    return label;
  }
  return pin.title.trim();
}

export function groupMapStops(
  stops: readonly MapStop[],
  selectedId: string,
  nearbyMeters: number = NEARBY_THRESHOLD_METERS,
): StopGroup[] {
  const buckets: Array<{ anchor: MapStop; stops: MapStop[] }> = [];
  for (const stop of stops) {
    const bucket = buckets.find(
      (candidate) =>
        candidate.stops.some((existing) => existing.placeId === stop.placeId) ||
        haversineMeters(candidate.anchor, stop) <= nearbyMeters,
    );
    if (bucket !== undefined) {
      bucket.stops.push(stop);
    } else {
      buckets.push({ anchor: stop, stops: [stop] });
    }
  }
  return buckets.map((bucket, index) => {
    const selectedIndex = bucket.stops.findIndex((item) => item.id === selectedId);
    const selected = selectedIndex >= 0 ? bucket.stops[selectedIndex]! : null;
    const target =
      selectedIndex >= 0
        ? bucket.stops[(selectedIndex + 1) % bucket.stops.length]!
        : bucket.stops[0]!;
    const [lat, lon] = worldPointToLatLng({
      x: bucket.anchor.x,
      y: bucket.anchor.y,
    });
    return {
      number: index + 1,
      lat,
      lon,
      stops: bucket.stops,
      selected,
      targetId: target.id,
    };
  });
}

// Groups projected pins that share role and scope visibility without mixing stays, ideas, or ghosts.
export function groupProjectedPins(
  pins: readonly ProjectedPin[],
  selectedId: string,
  nearbyMeters: number = NEARBY_THRESHOLD_METERS,
): ProjectedPinGroup[] {
  const buckets: Array<{ anchor: ProjectedPin; pins: ProjectedPin[] }> = [];
  for (const pin of pins) {
    const canMerge = pin.role === "stop";
    const bucket = canMerge
      ? buckets.find(
          (candidate) =>
            candidate.anchor.role === pin.role &&
            candidate.anchor.inScope === pin.inScope &&
            (candidate.pins.some((existing) => existing.placeId === pin.placeId) ||
              haversineMeters(candidate.anchor, pin) <= nearbyMeters),
        )
      : undefined;
    if (bucket !== undefined) {
      bucket.pins.push(pin);
    } else {
      buckets.push({ anchor: pin, pins: [pin] });
    }
  }

  return buckets.map((bucket) => {
    const visitIds: string[] = [];
    for (const pin of bucket.pins) {
      for (const id of pin.visitIds) {
        if (!visitIds.includes(id)) {
          visitIds.push(id);
        }
      }
    }
    const selectedVisitIndex = selectedId === "" ? -1 : visitIds.indexOf(selectedId);
    const activePin =
      selectedVisitIndex >= 0
        ? bucket.pins.find((pin) => pin.visitIds.includes(selectedId))
        : undefined;
    const primaryPin = activePin ?? bucket.anchor;
    const targetId =
      selectedVisitIndex >= 0
        ? visitIds[(selectedVisitIndex + 1) % visitIds.length]!
        : (visitIds[0] ?? bucket.anchor.entryId);
    const [lat, lon] = worldPointToLatLng({
      x: bucket.anchor.x,
      y: bucket.anchor.y,
    });
    const group: ProjectedPinGroup = {
      key: bucket.anchor.id,
      role: bucket.anchor.role,
      inScope: bucket.anchor.inScope,
      lat,
      lon,
      primaryPin,
      pins: bucket.pins,
      visitIds,
      selectedId: selectedVisitIndex >= 0 ? selectedId : null,
      targetId,
    };
    if (bucket.anchor.role === "stop" && bucket.anchor.number !== undefined) {
      return { ...group, number: bucket.anchor.number };
    }
    return group;
  });
}

function roleKickerLabel(
  role: ProjectedPinRole,
  number: number | undefined,
  visitCount: number,
): string {
  const visits = visitCount > 1 ? ` · ${visitCount} visits` : "";
  switch (role) {
    case "stop": {
      return `Stop ${number ?? 1}${visits}`;
    }
    case "stay": {
      return `Stay${visits}`;
    }
    case "idea": {
      return `Idea${visits}`;
    }
    case "option-inactive": {
      return `Option · inactive${visits}`;
    }
  }
}

export function describeProjectedPin(
  trip: Trip,
  pin: ProjectedPin,
  selectedId: string = "",
  visitCount: number = pin.visitIds.length,
): StopDetails {
  const entryId = selectedId !== "" && pin.visitIds.includes(selectedId) ? selectedId : pin.entryId;
  const entry = trip.entries.find((item) => item.id === entryId);
  const place = trip.places.find((item) => item.id === pin.placeId);
  const placeName = place?.name?.trim() ?? "";
  const entryTitle = entry?.title?.trim() ?? "";
  const title = placeName || entryTitle || pin.title.trim() || pin.label.trim() || "Place";
  const visit = entryTitle !== "" && entryTitle !== title ? entryTitle : "";
  const note = entry?.note?.trim() ?? "";
  const address = place?.address?.trim() ?? "";
  const metaParts: string[] = [];
  if (entry?.time?.trim()) {
    metaParts.push(entry.time.trim());
  }
  if (entry?.date?.trim()) {
    metaParts.push(entry.date.trim());
  } else if (entry?.dayId !== undefined) {
    const day = trip.days.find((candidate) => candidate.id === entry.dayId);
    const dayTitle = day?.title.trim() ?? "";
    if (dayTitle !== "") {
      metaParts.push(dayTitle);
    }
  }
  const coords = validCoordinates(pin.lat, pin.lon) ?? { lat: 0, lon: 0 };
  return {
    kicker: roleKickerLabel(pin.role, pin.number, visitCount),
    title,
    visit,
    note,
    address,
    meta: metaParts.join(" · "),
    directions: directionsUrl(coords.lat, coords.lon),
  };
}

export function describeStop(trip: Trip, stop: MapStop): StopDetails {
  const entry = trip.entries.find((item) => item.id === stop.id);
  const place = trip.places.find((item) => item.id === stop.placeId);
  const placeName = place?.name?.trim() ?? "";
  const entryTitle = entry?.title?.trim() ?? "";
  const title = placeName || entryTitle || stop.title.trim() || stop.label.trim() || "Place";
  const visit = entryTitle !== "" && entryTitle !== title ? entryTitle : "";
  const note = entry?.note?.trim() ?? "";
  const address = place?.address?.trim() ?? "";
  const metaParts: string[] = [];
  if (entry?.time?.trim()) {
    metaParts.push(entry.time.trim());
  }
  if (entry?.date?.trim()) {
    metaParts.push(entry.date.trim());
  } else if (entry?.dayId !== undefined) {
    const day = trip.days.find((candidate) => candidate.id === entry.dayId);
    const dayTitle = day?.title.trim() ?? "";
    if (dayTitle !== "") {
      metaParts.push(dayTitle);
    }
  }
  const coords = validCoordinates(stop.lat, stop.lon) ?? { lat: 0, lon: 0 };
  return {
    kicker: `Stop ${stop.number}`,
    title,
    visit,
    note,
    address,
    meta: metaParts.join(" · "),
    directions: directionsUrl(coords.lat, coords.lon),
  };
}

export function legEndpoints(leg: ProjectedLeg): {
  from: LatLon;
  to: LatLon;
} {
  return {
    from: validCoordinates(leg.fromLat, leg.fromLon) ?? { lat: 0, lon: 0 },
    to: validCoordinates(leg.toLat, leg.toLon) ?? { lat: 0, lon: 0 },
  };
}

export function legLabel(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed === "" ? fallback : trimmed;
}

export function legPopupContentKeyFor(leg: ProjectedLeg): string {
  return JSON.stringify([
    leg.id,
    leg.mode,
    leg.fromLat.toFixed(5),
    leg.fromLon.toFixed(5),
    leg.toLat.toFixed(5),
    leg.toLon.toFixed(5),
    leg.fromLabel ?? "",
    leg.toLabel ?? "",
  ]);
}

function legTravelMinutes(leg: ProjectedLeg): number {
  if (leg.estimatedMin !== undefined && Number.isFinite(leg.estimatedMin)) {
    return leg.estimatedMin;
  }
  const { from, to } = legEndpoints(leg);
  const km = leg.distanceKm ?? distanceKm(from, to);
  return estimateLegMinutes(km, leg.mode);
}

export function emptyLegCollection(): StreetLegCollection {
  return { type: "FeatureCollection", features: [] };
}

export function emptyLegLabelCollection(): StreetLegLabelCollection {
  return { type: "FeatureCollection", features: [] };
}

// Keeps only finite, in-range waypoints while preserving their route order.
function validDetourWaypoints(detour: StreetDetour): StreetDetourWaypoint[] {
  const waypoints = detour.waypoints;
  if (waypoints === undefined) {
    return [];
  }
  const valid: StreetDetourWaypoint[] = [];
  for (const waypoint of waypoints) {
    const coordinates = validCoordinates(waypoint.lat, waypoint.lon);
    if (coordinates === null) {
      continue;
    }
    valid.push({
      lat: coordinates.lat,
      lon: coordinates.lon,
      label: waypoint.label,
      kind: waypoint.kind,
    });
  }
  return valid;
}

// Aligns waypoint or legacy detour vertices into one continuous longitude frame.
export function detourLinePoints(detour: StreetDetour, referenceLon: number): LatLon[] | null {
  const waypoints = validDetourWaypoints(detour);
  if (waypoints.length >= DETOUR_MIN_WAYPOINTS) {
    const aligned: LatLon[] = [];
    let previousLon = referenceLon;
    for (const waypoint of waypoints) {
      const alignedLon = alignLonToReference(waypoint.lon, previousLon);
      aligned.push({ lat: waypoint.lat, lon: alignedLon });
      previousLon = alignedLon;
    }
    return aligned;
  }
  const from = validCoordinates(detour.fromLat, detour.fromLon);
  const candidate = validCoordinates(detour.lat, detour.lon);
  const to = validCoordinates(detour.toLat, detour.toLon);
  if (from === null || candidate === null || to === null) {
    return null;
  }
  const fromLon = alignLonToReference(from.lon, referenceLon);
  const candidateLon = alignLonToReference(candidate.lon, fromLon);
  const toLon = alignLonToReference(to.lon, candidateLon);
  return [
    { lat: from.lat, lon: fromLon },
    { lat: candidate.lat, lon: candidateLon },
    { lat: to.lat, lon: toLon },
  ];
}

export function detourCandidateKeyFor(detour: StreetDetour | null): string {
  if (detour === null) {
    return "";
  }
  const parts = [
    detour.fromLat.toFixed(DETOUR_KEY_DECIMALS),
    detour.fromLon.toFixed(DETOUR_KEY_DECIMALS),
    detour.toLat.toFixed(DETOUR_KEY_DECIMALS),
    detour.toLon.toFixed(DETOUR_KEY_DECIMALS),
    detour.lat.toFixed(DETOUR_KEY_DECIMALS),
    detour.lon.toFixed(DETOUR_KEY_DECIMALS),
    detour.label,
  ];
  if (detour.waypoints === undefined) {
    return parts.join(":");
  }
  for (const waypoint of detour.waypoints) {
    parts.push(
      waypoint.lat.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.lon.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.kind,
      waypoint.label,
    );
  }
  return parts.join(":");
}

function maybeMarkerLabel(text: string): string {
  const label = text.trim();
  if (label === "") {
    return DETOUR_FALLBACK_LABEL;
  }
  return `${DETOUR_MAYBE_PREFIX}${label}`;
}

function numberedMaybeMarkerLabel(stopNumber: number, text: string): string {
  const label = text.trim();
  const prefix = `${DETOUR_NUMBERED_MAYBE_PREFIX}${stopNumber}`;
  if (label === "") {
    return prefix;
  }
  return `${prefix}${DETOUR_NUMBER_LABEL_SEPARATOR}${label}`;
}

function detourMarkerLabel(detour: StreetDetour): string {
  return maybeMarkerLabel(detour.label);
}

// Builds one stop marker per route stop, carrying the delta only on the first stop.
export function detourStopMarkers(detour: StreetDetour): StreetDetourStopMarker[] {
  const waypoints = validDetourWaypoints(detour);
  if (waypoints.length >= DETOUR_MIN_WAYPOINTS) {
    const stops = waypoints.filter((waypoint) => waypoint.kind === DETOUR_WAYPOINT_KIND_STOP);
    const delta = detour.delta.trim();
    return stops.map((stop, index) => ({
      key: `${DETOUR_STOP_MARKER_KEY_PREFIX}${index}`,
      lat: stop.lat,
      lon: stop.lon,
      label:
        stops.length > DETOUR_FIRST_STOP_NUMBER
          ? numberedMaybeMarkerLabel(index + DETOUR_FIRST_STOP_NUMBER, stop.label)
          : maybeMarkerLabel(stop.label),
      delta: index === 0 ? delta : "",
    }));
  }
  const candidate = validCoordinates(detour.lat, detour.lon);
  if (candidate === null) {
    return [];
  }
  return [
    {
      key: DETOUR_LEGACY_MARKER_KEY,
      lat: candidate.lat,
      lon: candidate.lon,
      label: detourMarkerLabel(detour),
      delta: detour.delta.trim(),
    },
  ];
}

// Replaces generic "other" mode on derived link: legs using a matching explicit transit leg in the trip.
export function resolveDerivedLegModes(legs: readonly ProjectedLeg[], trip: Trip): ProjectedLeg[] {
  const placeById = new Map<string, { lat: number; lon: number }>();
  for (const place of trip.places) {
    if (
      typeof place.lat === "number" &&
      typeof place.lon === "number" &&
      Number.isFinite(place.lat) &&
      Number.isFinite(place.lon)
    ) {
      placeById.set(place.id, { lat: place.lat, lon: place.lon });
    }
  }
  const explicitLegs = trip.entries
    .filter(
      (entry) =>
        entry.kind === "leg" &&
        entry.isIdea !== true &&
        entry.mode !== undefined &&
        entry.mode !== "other" &&
        entry.placeId !== undefined &&
        entry.toPlaceId !== undefined,
    )
    .map((entry) => ({
      mode: entry.mode as Mode,
      from: placeById.get(entry.placeId!),
      to: placeById.get(entry.toPlaceId!),
      fromPlaceId: entry.placeId!,
      toPlaceId: entry.toPlaceId!,
    }))
    .filter(
      (
        item,
      ): item is {
        mode: Mode;
        from: { lat: number; lon: number };
        to: { lat: number; lon: number };
        fromPlaceId: string;
        toPlaceId: string;
      } => item.from !== undefined && item.to !== undefined,
    );

  if (explicitLegs.length === 0) {
    return [...legs];
  }

  return legs.map((leg) => {
    if (leg.mode !== "other" || !leg.id.startsWith("link:")) {
      return leg;
    }
    const fromPt = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
    const toPt = worldPointToLatLng({ x: leg.toX, y: leg.toY });
    const legFrom = { lat: fromPt[0], lon: fromPt[1] };
    const legTo = { lat: toPt[0], lon: toPt[1] };
    const match = explicitLegs.find(
      (candidate) =>
        (candidate.fromPlaceId === leg.fromPlaceId && candidate.toPlaceId === leg.toPlaceId) ||
        (distanceKm(candidate.from, legFrom) <= INTERCITY_MODE_MATCH_KM &&
          distanceKm(candidate.to, legTo) <= INTERCITY_MODE_MATCH_KM),
    );
    if (match === undefined) {
      return leg;
    }
    const km = leg.distanceKm ?? distanceKm(legFrom, legTo);
    return {
      ...leg,
      mode: match.mode,
      color: legColor(match.mode),
      estimatedMin: estimateLegMinutes(km, match.mode),
    };
  });
}

// Offsets a stay marker diagonally when a stop shares the same coordinates so both stay visible and clickable.
export function stayMarkerOffset(
  group: ProjectedPinGroup,
  groups: readonly ProjectedPinGroup[],
  compact: boolean = false,
): readonly [number, number] {
  if (group.role !== "stay") {
    return [0, 0];
  }
  const stayPlaceId = group.primaryPin.placeId;
  const stayPoint = { lat: group.lat, lon: group.lon };
  const coLocated = groups.some(
    (other) =>
      other.role === "stop" &&
      (other.primaryPin.placeId === stayPlaceId ||
        haversineMeters(stayPoint, { lat: other.lat, lon: other.lon }) <= STAY_COLOCATED_METERS),
  );
  if (!coLocated) {
    return [0, 0];
  }
  return compact ? STAY_COLOCATED_OFFSET_COMPACT : STAY_COLOCATED_OFFSET;
}

export function legVisualFeatures(
  legs: readonly ProjectedLeg[],
  activeLegId: string,
  hoveredLegId: string,
  finish: "light" | "dark" = "light",
  scrollDayId: string = "",
): StreetLegCollections {
  const legFeatures: Array<GeoFeature<GeoLineString, StreetLegProperties>> = [];
  const labelFeatures: Array<GeoFeature<GeoPoint, StreetLegLabelProperties>> = [];
  for (const leg of legs) {
    const scrollDimmed =
      scrollDayId !== "" && leg.inScope && leg.dayId !== undefined && leg.dayId !== scrollDayId;
    const style = legVisualStyle(leg, finish);
    const legOpacity = scrollDimmed ? Math.min(style.opacity, 0.34) : style.opacity;
    const fromLatLng = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
    const toLatLng = worldPointToLatLng({ x: leg.toX, y: leg.toY });
    const points = style.curved ? arcLatLngs(fromLatLng, toLatLng) : [fromLatLng, toLatLng];
    const coordinates = points.map(([lat, lon]): [number, number] => [lon, lat]);
    const dashKey = style.ghost ? "ghost" : leg.mode === "drive" ? "solid" : leg.mode;
    const active = leg.id === activeLegId ? 1 : 0;
    const hovered = leg.id === hoveredLegId ? 1 : 0;
    legFeatures.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: {
        legId: leg.id,
        mode: leg.mode,
        color: style.color,
        opacity: legOpacity,
        weight: style.weight,
        dashKey,
        showCasing: style.showCasing && !scrollDimmed ? 1 : 0,
        active,
        hovered,
      },
    });

    const midPoint = style.curved
      ? (points[Math.floor(points.length / 2)] ?? fromLatLng)
      : ([(fromLatLng[0] + toLatLng[0]) / 2, (fromLatLng[1] + toLatLng[1]) / 2] as [
          number,
          number,
        ]);
    const labelOpacity = !leg.inScope
      ? OUT_OF_SCOPE_OPACITY
      : scrollDimmed
        ? 0.32
        : leg.ghost
          ? GHOST_OPACITY
          : 1;
    const labelPriority =
      active === 1
        ? 60
        : hovered === 1
          ? 50
          : !leg.inScope
            ? 0
            : leg.ghost
              ? 10
              : leg.mode === "other" && leg.id.startsWith("link:")
                ? 20
                : 30;
    const minutesLabel = formatDurationMin(legTravelMinutes(leg));
    const isUnresolvedLink = leg.mode === "other" && leg.id.startsWith("link:");
    if (!isUnresolvedLink || active === 1 || hovered === 1) {
      labelFeatures.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [midPoint[1], midPoint[0]],
        },
        properties: {
          legId: leg.id,
          // OpenFreeMap SDF glyphs omit color emoji; keep text crisp with zero 404s.
          label: isUnresolvedLink ? minutesLabel : `${modeLabel(leg.mode)} ${minutesLabel}`,
          opacity: labelOpacity,
          sortKey: labelPriority,
        },
      });
    }
  }
  return {
    legs: { type: "FeatureCollection", features: legFeatures },
    labels: { type: "FeatureCollection", features: labelFeatures },
  };
}

// Extracts geotagged places proposed via op: "place.add" for rendering as ghost "+" pins.
export function extractProposalGhostPins(
  trip: Trip,
  scopeId: string = "",
): StreetProposalGhostPin[] {
  const proposals = trip.proposals;
  if (proposals === undefined || proposals.length === 0) {
    return [];
  }

  let activeDayId: string | undefined;
  if (scopeId !== "") {
    if (trip.days.some((day) => day.id === scopeId)) {
      activeDayId = scopeId;
    } else {
      activeDayId = trip.entries.find((entry) => entry.id === scopeId)?.dayId;
    }
  }

  const seen = new Set<string>();
  const pins: StreetProposalGhostPin[] = [];

  for (const proposal of proposals) {
    if (
      activeDayId !== undefined &&
      proposal.targetDayId !== undefined &&
      proposal.targetDayId !== activeDayId
    ) {
      continue;
    }

    const entryDaysByPlace = new Map<string, Set<string>>();
    for (const action of proposal.actions) {
      if (action.op === "entry.add" && action.entry.placeId !== undefined) {
        const set = entryDaysByPlace.get(action.entry.placeId) ?? new Set<string>();
        if (action.entry.dayId !== undefined) {
          set.add(action.entry.dayId);
        }
        entryDaysByPlace.set(action.entry.placeId, set);
      }
    }

    for (const action of proposal.actions) {
      if (action.op !== "place.add") {
        continue;
      }
      const place = action.place;
      const coords = validCoordinates(place.lat, place.lon);
      if (coords === null) {
        continue;
      }
      if (activeDayId !== undefined && proposal.targetDayId === undefined) {
        const linkedDays = entryDaysByPlace.get(place.id);
        if (linkedDays !== undefined && linkedDays.size > 0 && !linkedDays.has(activeDayId)) {
          continue;
        }
      }
      const key = `${proposal.id}:${place.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const author = proposal.authorLabel.trim() || "Agent";
      const name = place.name.trim() || "Suggested place";
      pins.push({
        key,
        proposalId: proposal.id,
        placeId: place.id,
        authorLabel: author,
        name,
        lat: coords.lat,
        lon: coords.lon,
        label: `Suggested by ${author}: ${name}`,
      });
    }
  }

  return pins;
}
