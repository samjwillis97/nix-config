// Pure multiplayer presence schemas and viewport edge-indicator geometry shared
// by StreetMap, JourneyMap, App, and main.

import { Schema } from "effect";

export const PeerCursorSchema = Schema.Struct({
  clientId: Schema.String,
  name: Schema.String,
  color: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  whisperText: Schema.optional(Schema.String),
  updatedAt: Schema.Number,
});

export type PeerCursor = typeof PeerCursorSchema.Type;

export interface EdgeIndicatorPlacement {
  readonly x: number;
  readonly y: number;
  readonly arrow: string;
}

const EDGE_MARGIN_PX = 28;
const EDGE_TOP_MARGIN_PX = 76;
const EDGE_BOTTOM_MARGIN_PX = 72;

// Returns a clamped edge badge position and directional arrow when a projected
// screen point lies outside the visible map viewport, or null when on screen.
export function computeEdgeIndicator(
  screenX: number,
  screenY: number,
  viewportWidth: number,
  viewportHeight: number,
): EdgeIndicatorPlacement | null {
  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return null;
  }
  const inside =
    screenX >= EDGE_MARGIN_PX &&
    screenX <= viewportWidth - EDGE_MARGIN_PX &&
    screenY >= EDGE_TOP_MARGIN_PX &&
    screenY <= viewportHeight - EDGE_BOTTOM_MARGIN_PX;
  if (inside) {
    return null;
  }

  const cx = viewportWidth / 2;
  const cy = viewportHeight / 2;
  const dx = screenX - cx;
  const dy = screenY - cy;
  const angle = Math.atan2(dy, dx);

  const minX = EDGE_MARGIN_PX + 28;
  const maxX = Math.max(minX, viewportWidth - EDGE_MARGIN_PX - 28);
  const minY = EDGE_TOP_MARGIN_PX + 12;
  const maxY = Math.max(minY, viewportHeight - EDGE_BOTTOM_MARGIN_PX - 12);

  const x = Math.max(minX, Math.min(maxX, screenX));
  const y = Math.max(minY, Math.min(maxY, screenY));

  const deg = (angle * 180) / Math.PI;
  let arrow = "→";
  if (deg >= -22.5 && deg < 22.5) {
    arrow = "→";
  } else if (deg >= 22.5 && deg < 67.5) {
    arrow = "↘";
  } else if (deg >= 67.5 && deg < 112.5) {
    arrow = "↓";
  } else if (deg >= 112.5 && deg < 157.5) {
    arrow = "↙";
  } else if (deg >= -67.5 && deg < -22.5) {
    arrow = "↗";
  } else if (deg >= -112.5 && deg < -67.5) {
    arrow = "↑";
  } else if (deg >= -157.5 && deg < -112.5) {
    arrow = "↖";
  } else {
    arrow = "←";
  }

  return { x, y, arrow };
}

export const PEER_POINTER_SVG_PATH = "M3 2l7.2 17.6 2.5-7.1 7.1-2.5L3 2z";
