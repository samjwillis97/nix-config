// Remembered settings: the only owner of the `cfg` object. Every other module
// imports the same object and mutates it in place, so no import binding can go
// stale when the stored settings are merged in at start-up.

import { $ } from "./dom.js";

const STORAGE_KEY = "runplot";
const DISTANCE_MIN = 0.5;
const DISTANCE_MAX = 50;
const SEGMENT_KEYS = ["terrain", "shape", "cross"];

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

// Wires one native radio fieldset to a cfg key and restores the checked radio.
function segment(key) {
  const inputs = $(`#${key}`).querySelectorAll('input[type="radio"]');

  for (const input of inputs) {
    input.checked = input.value === cfg[key];
    input.addEventListener("change", () => {
      if (input.checked) {
        cfg[key] = input.value;
      }
    });
  }
}

// Merges the stored settings into cfg and fills the form. Runs once, after the
// DOM is parsed and before anything reads cfg.
export function initConfig() {
  loadConfig();
  $("#start").value = cfg.q;
  $("#km").value = cfg.km;

  for (const key of SEGMENT_KEYS) {
    segment(key);
  }
}

export const distanceLimits = { min: DISTANCE_MIN, max: DISTANCE_MAX };
