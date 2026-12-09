// DOM helpers shared by every module. This module imports nothing, so modules
// that report progress (status) never create an import cycle.

export const $ = (s) => document.querySelector(s);

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

// Writes the single status line. A function declaration keeps the name hoisted
// inside this module, which is what the original inline script relied on.
export function status(t, err) {
  const s = $("#status");
  s.textContent = t;
  s.className = err ? "err" : "";
}
