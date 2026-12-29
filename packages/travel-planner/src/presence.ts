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

export const DraftPingSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
});

export type DraftPingCoords = typeof DraftPingSchema.Type;

export interface AnchoredCardInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface AnchoredCardPlacement {
  readonly left: number;
  readonly top: number;
  readonly placement: "above" | "below";
  readonly arrowOffsetX: number;
  readonly offscreen: boolean;
}

const ANCHOR_PIN_GAP_PX = 18;
const ANCHOR_ARROW_MARGIN_PX = 20;

// Computes a viewport-safe position anchored directly above or below a projected
// map point, clearing top islands, bottom dock, right edge, and optional left sheet.
export function computeAnchoredCardPlacement(
  anchorX: number,
  anchorY: number,
  cardWidth: number,
  cardHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  insets: AnchoredCardInsets,
): AnchoredCardPlacement {
  const safeLeft = Math.max(8, insets.left);
  const safeTop = Math.max(8, insets.top);
  const safeRight = Math.max(8, insets.right);
  const safeBottom = Math.max(8, insets.bottom);

  const availW = Math.max(0, viewportWidth - safeLeft - safeRight);
  const availH = Math.max(0, viewportHeight - safeTop - safeBottom);
  const effectiveW = Math.min(cardWidth, availW > 0 ? availW : cardWidth);
  const effectiveH = Math.min(cardHeight, availH > 0 ? availH : cardHeight);

  const maxLeft = Math.max(safeLeft, viewportWidth - safeRight - effectiveW);
  const maxTop = Math.max(safeTop, viewportHeight - safeBottom - effectiveH);

  const offscreen =
    anchorX < safeLeft ||
    anchorX > viewportWidth - safeRight ||
    anchorY < safeTop ||
    anchorY > viewportHeight - safeBottom;

  const idealLeft = anchorX - effectiveW / 2;
  const left = Math.max(safeLeft, Math.min(maxLeft, idealLeft));

  const spaceAbove = anchorY - ANCHOR_PIN_GAP_PX - safeTop;
  const spaceBelow = viewportHeight - safeBottom - (anchorY + ANCHOR_PIN_GAP_PX);

  let placement: "above" | "below" = "above";
  let idealTop = anchorY - ANCHOR_PIN_GAP_PX - effectiveH;
  if (spaceAbove < effectiveH && spaceBelow >= spaceAbove) {
    placement = "below";
    idealTop = anchorY + ANCHOR_PIN_GAP_PX;
  }

  const top = Math.max(safeTop, Math.min(maxTop, idealTop));

  const rawArrowX = anchorX - left;
  const maxArrowX = Math.max(ANCHOR_ARROW_MARGIN_PX, effectiveW - ANCHOR_ARROW_MARGIN_PX);
  const arrowOffsetX = Math.max(ANCHOR_ARROW_MARGIN_PX, Math.min(maxArrowX, rawArrowX));

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
    arrowOffsetX: Math.round(arrowOffsetX),
    offscreen,
  };
}

export interface CursorChatPlacement {
  readonly left: number;
  readonly top: number;
}

const CURSOR_CHAT_OFFSET_X = 14;
const CURSOR_CHAT_OFFSET_Y = 14;
const CURSOR_CHAT_MARGIN_PX = 10;

// Positions the Figma-style live chat pill attached to the pointer tip and
// clamps it inside the map viewport so it never clips off the edge.
export function computeCursorChatPlacement(
  pointerX: number,
  pointerY: number,
  bubbleWidth: number,
  bubbleHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  insets?: Partial<AnchoredCardInsets>,
): CursorChatPlacement {
  const minLeft = Math.max(CURSOR_CHAT_MARGIN_PX, insets?.left ?? CURSOR_CHAT_MARGIN_PX);
  const minTop = Math.max(CURSOR_CHAT_MARGIN_PX, insets?.top ?? CURSOR_CHAT_MARGIN_PX);
  const rightPad = Math.max(CURSOR_CHAT_MARGIN_PX, insets?.right ?? CURSOR_CHAT_MARGIN_PX);
  const bottomPad = Math.max(CURSOR_CHAT_MARGIN_PX, insets?.bottom ?? CURSOR_CHAT_MARGIN_PX);

  const maxLeft = Math.max(minLeft, viewportWidth - rightPad - bubbleWidth);
  const maxTop = Math.max(minTop, viewportHeight - bottomPad - bubbleHeight);

  const left = Math.max(minLeft, Math.min(maxLeft, pointerX + CURSOR_CHAT_OFFSET_X));
  const top = Math.max(minTop, Math.min(maxTop, pointerY + CURSOR_CHAT_OFFSET_Y));

  return {
    left: Math.round(left),
    top: Math.round(top),
  };
}

export interface WhisperThrottlePayload {
  readonly lat: number;
  readonly lon: number;
  readonly text: string;
}

export interface WhisperThrottle {
  push(payload: WhisperThrottlePayload): void;
  flushImmediate(payload: WhisperThrottlePayload): void;
  cancel(): void;
}

// Leading + trailing edge throttle for live cursor-chat streaming so the first
// keystroke broadcasts right away and the final characters/position always land.
export function createWhisperThrottle(
  send: (payload: WhisperThrottlePayload) => void,
  intervalMs = 80,
): WhisperThrottle {
  let lastSentAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: WhisperThrottlePayload | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    push(payload) {
      const now = Date.now();
      const elapsed = now - lastSentAt;
      if (elapsed >= intervalMs) {
        clearTimer();
        pending = null;
        lastSentAt = now;
        send(payload);
        return;
      }
      pending = payload;
      if (timer === null) {
        timer = setTimeout(
          () => {
            timer = null;
            if (pending !== null) {
              const next = pending;
              pending = null;
              lastSentAt = Date.now();
              send(next);
            }
          },
          Math.max(0, intervalMs - elapsed),
        );
      }
    },
    flushImmediate(payload) {
      clearTimer();
      pending = null;
      lastSentAt = Date.now();
      send(payload);
    },
    cancel() {
      clearTimer();
      pending = null;
    },
  };
}

export const CURSOR_CHAT_TYPED_IDLE_MS = 3_500;
export const CURSOR_CHAT_EMPTY_IDLE_MS = 5_000;
export const CURSOR_CHAT_SUBMIT_IDLE_MS = 2_500;
export const CURSOR_CHAT_FADE_MS = 450;

export interface CursorChatFadeController {
  scheduleIdle(delayMs: number): void;
  cancel(): void;
  isFading(): boolean;
}

// Manages the idle auto-fade lifecycle for the local cursor-chat pill.
// Reset only on open, typing, or Enter — never on pointer movement.
export function createCursorChatFadeController(options: {
  readonly fadeMs?: number;
  readonly onStartFade: () => void;
  readonly onCancelFade?: () => void;
  readonly onClose: () => void;
}): CursorChatFadeController {
  const fadeMs = options.fadeMs ?? CURSOR_CHAT_FADE_MS;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let fading = false;

  const clearTimers = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  return {
    scheduleIdle(delayMs) {
      clearTimers();
      if (fading) {
        fading = false;
        options.onCancelFade?.();
      }
      idleTimer = setTimeout(() => {
        idleTimer = null;
        fading = true;
        options.onStartFade();
        closeTimer = setTimeout(() => {
          closeTimer = null;
          fading = false;
          options.onClose();
        }, fadeMs);
      }, delayMs);
    },
    cancel() {
      clearTimers();
      fading = false;
    },
    isFading() {
      return fading;
    },
  };
}
