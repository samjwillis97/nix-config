import { computeArcFadeState, computeArcStepDelta } from "./dayArc.ts";

export interface DayArcDomController {
  readonly sync: () => void;
  readonly centerActive: (force?: boolean) => void;
  readonly focusJumpInput: () => void;
  readonly scrollJumpActiveIntoView: () => void;
  readonly dispose: () => void;
}

function prefersReducedMotion(win: Window): boolean {
  return win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function attachDayArcDomController(
  container: HTMLElement,
  getActiveDayId: () => string,
): DayArcDomController {
  const win = container.ownerDocument.defaultView;
  let observedTrack: HTMLElement | null = null;
  let observedIsland: HTMLElement | null = null;
  let trackAbort: AbortController | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let lastCenteredDayId = "";
  let lastTrackNode: HTMLElement | null = null;
  let disposed = false;

  const updateFadeState = () => {
    const island = container.querySelector<HTMLElement>(".wb-day-arc-island");
    const track = island?.querySelector<HTMLElement>(".wb-arc-track") ?? null;
    if (island === null || track === null) {
      return;
    }
    const { canLeft, canRight, isOverflowing } = computeArcFadeState(
      track.scrollLeft,
      track.scrollWidth,
      track.clientWidth,
    );
    island.dataset.fadeLeft = canLeft ? "true" : "false";
    island.dataset.fadeRight = canRight ? "true" : "false";
    island.dataset.overflow = isOverflowing ? "true" : "false";
    const prevBtn = island.querySelector<HTMLButtonElement>('[data-arc-step="prev"]');
    const nextBtn = island.querySelector<HTMLButtonElement>('[data-arc-step="next"]');
    if (prevBtn !== null) {
      prevBtn.disabled = !canLeft;
    }
    if (nextBtn !== null) {
      nextBtn.disabled = !canRight;
    }
  };

  const centerActive = (force = false) => {
    if (disposed || win === null) {
      return;
    }
    const track = container.querySelector<HTMLElement>(".wb-arc-track");
    if (track === null) {
      lastCenteredDayId = "";
      lastTrackNode = null;
      return;
    }
    const activeDayId = getActiveDayId();
    if (activeDayId === "") {
      lastCenteredDayId = "";
      lastTrackNode = track;
      return;
    }
    if (!force && activeDayId === lastCenteredDayId && track === lastTrackNode) {
      return;
    }
    const pill = track.querySelector<HTMLElement>(
      `[data-arc-drop-day="${escapeAttrValue(activeDayId)}"]`,
    );
    if (pill === null) {
      return;
    }
    const trackRect = track.getBoundingClientRect();
    if (trackRect.width <= 0) {
      return;
    }
    lastCenteredDayId = activeDayId;
    lastTrackNode = track;
    const pillRect = pill.getBoundingClientRect();
    const delta = pillRect.left + pillRect.width / 2 - (trackRect.left + trackRect.width / 2);
    if (Math.abs(delta) < 4) {
      return;
    }
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const targetLeft = Math.max(0, Math.min(maxScroll, track.scrollLeft + delta));
    const distance = Math.abs(targetLeft - track.scrollLeft);
    const useInstant = prefersReducedMotion(win) || distance > track.clientWidth * 1.5;
    track.scrollTo({
      left: targetLeft,
      behavior: useInstant ? "auto" : "smooth",
    });
  };

  const bindTrack = (island: HTMLElement | null, track: HTMLElement | null) => {
    if (island === observedIsland && track === observedTrack) {
      return;
    }
    trackAbort?.abort();
    trackAbort = null;
    resizeObserver?.disconnect();
    observedIsland = island;
    observedTrack = track;
    if (island === null || track === null || win === null) {
      return;
    }
    const abort = new AbortController();
    trackAbort = abort;

    track.addEventListener("scroll", updateFadeState, { passive: true, signal: abort.signal });
    track.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
          return;
        }
        const { isOverflowing } = computeArcFadeState(
          track.scrollLeft,
          track.scrollWidth,
          track.clientWidth,
        );
        if (!isOverflowing) {
          return;
        }
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
          event.preventDefault();
          track.scrollLeft += event.deltaY;
        }
      },
      { passive: false, signal: abort.signal },
    );

    const step = (direction: -1 | 1) => {
      track.scrollBy({
        left: computeArcStepDelta(track.clientWidth, direction),
        behavior: prefersReducedMotion(win) ? "auto" : "smooth",
      });
    };
    island.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) {
          return;
        }
        const btn = target.closest<HTMLButtonElement>("[data-arc-step]");
        if (btn === null || btn.disabled) {
          return;
        }
        const dir = btn.dataset.arcStep === "prev" ? -1 : 1;
        step(dir);
      },
      { signal: abort.signal },
    );

    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => {
        updateFadeState();
      });
      resizeObserver.observe(island);
      resizeObserver.observe(track);
    }
  };

  const updateJumpListFade = () => {
    const list = container.querySelector<HTMLElement>(".wb-arc-jump-list");
    if (list === null) {
      return;
    }
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    list.dataset.fadeBottom = maxScroll > 2 && list.scrollTop < maxScroll - 2 ? "true" : "false";
    list.dataset.fadeTop = maxScroll > 2 && list.scrollTop > 2 ? "true" : "false";
    if (list.dataset.wbFadeBound !== "true") {
      list.dataset.wbFadeBound = "true";
      list.addEventListener("scroll", updateJumpListFade, { passive: true });
    }
  };

  const sync = () => {
    if (disposed || win === null) {
      return;
    }
    const island = container.querySelector<HTMLElement>(".wb-day-arc-island");
    const track = island?.querySelector<HTMLElement>(".wb-arc-track") ?? null;
    bindTrack(island, track);
    updateFadeState();
    updateJumpListFade();
    centerActive(false);
  };

  const focusJumpInput = () => {
    if (disposed || win === null) {
      return;
    }
    win.requestAnimationFrame(() => {
      const input = container.querySelector<HTMLInputElement>(".wb-arc-jump-input");
      if (input !== null) {
        input.focus({ preventScroll: true });
      }
      scrollJumpActiveIntoView();
    });
  };

  const scrollJumpActiveIntoView = () => {
    if (disposed || win === null) {
      return;
    }
    const list = container.querySelector<HTMLElement>(".wb-arc-jump-list");
    if (list === null) {
      return;
    }
    const active = list.querySelector<HTMLElement>(
      ".wb-arc-jump-row.is-highlighted, .wb-arc-jump-row.is-active",
    );
    active?.scrollIntoView({ block: "nearest" });
  };

  const mutationObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          sync();
        })
      : null;
  mutationObserver?.observe(container, { childList: true, subtree: true });

  win?.addEventListener("resize", updateFadeState);
  sync();

  return {
    sync,
    centerActive,
    focusJumpInput,
    scrollJumpActiveIntoView,
    dispose: () => {
      disposed = true;
      trackAbort?.abort();
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      win?.removeEventListener("resize", updateFadeState);
    },
  };
}
