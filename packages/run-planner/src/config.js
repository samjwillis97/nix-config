// Remembered settings: the only owner of the `cfg` object. Every other module
// imports the same object and mutates it in place, so no import binding can go
// stale when the stored settings are merged in at start-up.

import { $ } from "./dom.js";

const STORAGE_KEY = "runplot";
const DISTANCE_MIN = 0.5;
const DISTANCE_MAX = 50;

export const defaults = { q: "", km: 3, terrain: "flat", shape: "loop", cross: "avoid" };

export const cfg = { ...defaults };

export function loadConfig() {
  try {
    Object.assign(cfg, JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"));
  } catch {
    // A corrupt or unavailable localStorage keeps the defaults.
  }
}

export function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Private-mode storage failures must not break plotting.
  }
}

// Wires one segmented control to a cfg key and marks the active button.
function seg(id, key) {
  const el = $(id);
  const set = (v) => {
    cfg[key] = v;
    el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  };

  el.addEventListener("click", (e) => {
    if (e.target.dataset.v) {
      set(e.target.dataset.v);
    }
  });
  set(cfg[key]);
}

// Merges the stored settings into cfg and fills the form. Runs once, after the
// DOM is parsed and before anything reads cfg.
export function initConfig() {
  loadConfig();
  $("#start").value = cfg.q;
  $("#km").value = cfg.km;
  seg("#terrain", "terrain");
  seg("#shape", "shape");
  seg("#cross", "cross");
}

export const distanceLimits = { min: DISTANCE_MIN, max: DISTANCE_MAX };
