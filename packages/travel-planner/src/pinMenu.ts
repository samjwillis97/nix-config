import type { ScreenPoint } from "./geo.ts";

const HOLD_MS = 550;
const MOVE_TOLERANCE = 8;
const EDGE = 8;
const INTERACTIVE =
  "a,button:not(.journey-map__pin),input,select,textarea,label,.leaflet-control,.leaflet-popup,.maplibregl-marker,.maplibregl-popup,.maplibregl-ctrl";

// A native popover gives outside-click and Escape dismissal. Capture catches
// right-clicks before map handlers can consume them.
export function bindPinMenu(
  node: HTMLElement,
  signal: AbortSignal,
  drop: (point: ScreenPoint) => void,
  dropPing?: (point: ScreenPoint) => void,
) {
  const doc = node.ownerDocument;
  const menu = doc.createElement("div");
  // Manual popover prevents browser light-dismiss from closing on the same
  // right-click pointerup/move gesture that opened the menu.
  menu.setAttribute("popover", "manual");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Map menu");
  menu.className = "pin-menu";
  const item = doc.createElement("button");
  item.type = "button";
  item.setAttribute("role", "menuitem");
  item.className = "pin-menu__item";
  item.textContent = "Drop a pin here";
  menu.append(item);
  let pingItem: HTMLButtonElement | null = null;
  if (dropPing !== undefined) {
    pingItem = doc.createElement("button");
    pingItem.type = "button";
    pingItem.setAttribute("role", "menuitem");
    pingItem.className = "pin-menu__item pin-menu__item--ping";
    pingItem.textContent = "Drop a map ping";
    menu.append(pingItem);
  }
  doc.body.append(menu);

  const surface =
    node.querySelector<HTMLElement>('[role="region"][tabindex]') ??
    (node.matches('[role="region"][tabindex]') ? node : null) ??
    node.querySelector<HTMLElement>("canvas[tabindex]") ??
    node;
  surface.setAttribute("aria-keyshortcuts", "Shift+F10");
  surface.setAttribute(
    "aria-description",
    "Right-click, long-press or press Shift+F10 for map actions.",
  );

  let point = { x: 0, y: 0 };
  let openedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelHold = () => clearTimeout(timer);
  const close = () => {
    cancelHold();
    if (menu.matches(":popover-open")) {
      menu.hidePopover();
    }
  };
  const background = (event: Event) =>
    event.target instanceof Element && !event.target.closest(INTERACTIVE);
  const show = (clientX: number, clientY: number) => {
    cancelHold();
    close();
    const rect = node.getBoundingClientRect();
    point = { x: clientX - rect.left, y: clientY - rect.top };
    openedAt = Date.now();
    menu.showPopover();
    // Clamp the menu to the viewport without moving its geographic target.
    const viewport = doc.documentElement;
    menu.style.left = `${Math.max(EDGE, Math.min(clientX, viewport.clientWidth - menu.offsetWidth - EDGE))}px`;
    menu.style.top = `${Math.max(EDGE, Math.min(clientY, viewport.clientHeight - menu.offsetHeight - EDGE))}px`;
    item.focus({ preventScroll: true });
  };
  // Close manually on Escape or left/touch click outside the menu (not on the opening right-click).
  doc.addEventListener(
    "pointerdown",
    (event) => {
      if (!menu.matches(":popover-open")) {
        return;
      }
      if (event.target instanceof Node && menu.contains(event.target)) {
        return;
      }
      if (event.button === 2 && Date.now() - openedAt < 400) {
        return;
      }
      close();
    },
    { capture: true, signal },
  );
  doc.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && menu.matches(":popover-open")) {
        event.preventDefault();
        close();
        surface.focus({ preventScroll: true });
      }
    },
    { signal },
  );
  item.addEventListener(
    "click",
    () => {
      close();
      drop(point);
    },
    { signal },
  );
  if (pingItem !== null && dropPing !== undefined) {
    pingItem.addEventListener(
      "click",
      () => {
        close();
        dropPing(point);
      },
      { signal },
    );
  }
  node.addEventListener(
    "contextmenu",
    (event) => {
      if (!background(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      show(event.clientX, event.clientY);
    },
    { capture: true, signal },
  );
  node.addEventListener(
    "keydown",
    (event) => {
      if (
        event.target !== surface ||
        !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
      ) {
        return;
      }
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      show(rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    { signal },
  );

  // Supply long press on touch browsers that don't fire contextmenu.
  let origin = { x: 0, y: 0 };
  node.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch" || !event.isPrimary || !background(event)) {
        return;
      }
      origin = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => show(origin.x, origin.y), HOLD_MS);
    },
    { signal },
  );
  node.addEventListener(
    "pointermove",
    (event) => {
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > MOVE_TOLERANCE) {
        cancelHold();
      }
    },
    { signal },
  );
  node.addEventListener("pointerup", cancelHold, { signal });
  node.addEventListener("pointercancel", cancelHold, { signal });
  node.addEventListener("wheel", close, { signal });
  doc.defaultView?.addEventListener("resize", close, { signal });
  signal.addEventListener(
    "abort",
    () => {
      cancelHold();
      menu.remove();
    },
    { once: true },
  );
}
