export const POINTER_DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_MAX_SPEED_PX = 14;

export function shouldIgnorePointerDrag(event: { readonly pointerType?: string }): boolean {
  return event.pointerType === "touch";
}

type PointerDropZone = "row" | "day" | "dayIdeas" | "loose" | "group";
type PointerDropPosition = "before" | "after" | "on";

export interface PointerDropCandidate {
  readonly zone: PointerDropZone;
  readonly targetId: string;
  readonly top: number;
  readonly bottom: number;
  readonly left?: number;
  readonly right?: number;
  readonly isArcPill?: boolean;
}

export interface PointerDropTarget {
  readonly zone: PointerDropZone;
  readonly targetId: string;
  readonly position: PointerDropPosition;
  readonly isArcPill?: boolean;
}

// Pure hit-testing helper for pointer drag-to-reorder.
// Expects candidates already filtered to exclude the dragged entry and its descendants.
export function resolvePointerDropTarget(
  pointerY: number,
  candidates: ReadonlyArray<PointerDropCandidate>,
  pointerX?: number,
): PointerDropTarget | null {
  let arcPillMatch: PointerDropTarget | null = null;
  let rowMatch: PointerDropTarget | null = null;
  let groupMatch: PointerDropTarget | null = null;
  let dayIdeasMatch: PointerDropTarget | null = null;
  let dayMatch: PointerDropTarget | null = null;
  let looseMatch: PointerDropTarget | null = null;

  for (const candidate of candidates) {
    if (pointerY < candidate.top || pointerY > candidate.bottom) {
      continue;
    }
    if (
      pointerX !== undefined &&
      candidate.left !== undefined &&
      candidate.right !== undefined &&
      (pointerX < candidate.left || pointerX > candidate.right)
    ) {
      continue;
    }
    if (candidate.isArcPill === true) {
      arcPillMatch = {
        zone: candidate.zone,
        targetId: candidate.targetId,
        position: "on",
        isArcPill: true,
      };
      continue;
    }
    const height = candidate.bottom - candidate.top;
    switch (candidate.zone) {
      case "row": {
        const position: PointerDropPosition =
          height > 0 && pointerY - candidate.top >= height / 2 ? "after" : "before";
        rowMatch = { zone: "row", targetId: candidate.targetId, position };
        break;
      }
      case "group":
        groupMatch = { zone: "group", targetId: candidate.targetId, position: "on" };
        break;
      case "dayIdeas":
        dayIdeasMatch = { zone: "dayIdeas", targetId: candidate.targetId, position: "on" };
        break;
      case "day":
        dayMatch = { zone: "day", targetId: candidate.targetId, position: "on" };
        break;
      case "loose":
        looseMatch = { zone: "loose", targetId: candidate.targetId || "loose", position: "on" };
        break;
    }
  }

  return arcPillMatch ?? rowMatch ?? groupMatch ?? dayIdeasMatch ?? dayMatch ?? looseMatch;
}

// Pure auto-scroll step calculation near top/bottom edges of a scrollable container.
export function computeAutoScrollDelta(
  pointerY: number,
  containerTop: number,
  containerBottom: number,
  edgePx = AUTO_SCROLL_EDGE_PX,
  maxSpeedPx = AUTO_SCROLL_MAX_SPEED_PX,
): number {
  if (edgePx <= 0 || containerBottom <= containerTop) {
    return 0;
  }
  const distTop = pointerY - containerTop;
  if (distTop < edgePx) {
    const ratio = Math.min(1, Math.max(0, (edgePx - distTop) / edgePx));
    return -Math.ceil(ratio * maxSpeedPx);
  }
  const distBottom = containerBottom - pointerY;
  if (distBottom < edgePx) {
    const ratio = Math.min(1, Math.max(0, (edgePx - distBottom) / edgePx));
    return Math.ceil(ratio * maxSpeedPx);
  }
  return 0;
}

export function sameDropTarget(
  left: PointerDropTarget | null,
  right: PointerDropTarget | null,
): boolean {
  if (left === right) {
    return true;
  }
  if (left === null || right === null) {
    return false;
  }
  return (
    left.zone === right.zone &&
    left.targetId === right.targetId &&
    left.position === right.position &&
    left.isArcPill === right.isArcPill
  );
}

export function collectArcPillDropCandidates(doc: Document): PointerDropCandidate[] {
  const candidates: PointerDropCandidate[] = [];
  for (const el of doc.querySelectorAll<HTMLElement>("[data-arc-drop-day]")) {
    const targetId = el.getAttribute("data-arc-drop-day");
    if (targetId === null || targetId === "") {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    candidates.push({
      zone: "day",
      targetId,
      top: rect.top - 6,
      bottom: rect.bottom + 6,
      left: rect.left,
      right: rect.right,
      isArcPill: true,
    });
  }
  return candidates;
}

export function collectPointerDropCandidates(
  root: HTMLElement,
  draggedId: string,
): PointerDropCandidate[] {
  let draggedTree: HTMLElement | null = null;
  for (const el of root.querySelectorAll<HTMLElement>("[data-entry-tree-id]")) {
    if (el.getAttribute("data-entry-tree-id") === draggedId) {
      draggedTree = el;
      break;
    }
  }
  const candidates: PointerDropCandidate[] = [];

  const pushFromSelector = (selector: string, zone: PointerDropZone, attr: string) => {
    const elements = root.querySelectorAll<HTMLElement>(selector);
    for (const el of elements) {
      const targetId = el.getAttribute(attr);
      if (targetId === null || targetId === "") {
        continue;
      }
      if (zone === "row" || zone === "group") {
        if (targetId === draggedId) {
          continue;
        }
        if (draggedTree !== null && draggedTree.contains(el)) {
          continue;
        }
      }
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) {
        continue;
      }
      candidates.push({ zone, targetId, top: rect.top, bottom: rect.bottom });
    }
  };

  pushFromSelector("[data-drop-row]", "row", "data-drop-row");
  pushFromSelector("[data-drop-group]", "group", "data-drop-group");
  pushFromSelector("[data-drop-day-ideas]", "dayIdeas", "data-drop-day-ideas");
  pushFromSelector("[data-drop-day]", "day", "data-drop-day");
  pushFromSelector("[data-drop-loose]", "loose", "data-drop-loose");

  return candidates;
}
