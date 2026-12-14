import { index } from "./foundations/motion/index.js";
import { tide } from "./foundations/motion/tide.js";
import { orbit } from "./foundations/motion/orbit.js";

const chapter = document.querySelector("#motion");
const stage = chapter.querySelector("#motion-stage");
const timeline = chapter.querySelector("#timeline");
const time = chapter.querySelector("#motion-time");
const status = chapter.querySelector("#pass-state");
const play = chapter.querySelector("#run-pass");
const reverse = chapter.querySelector("#reverse");
const guides = chapter.querySelector("#press-guides");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const studies = { gears: index, wave: tide, terrain: orbit };
const selected = (name) =>
  chapter.querySelector(`[name="${name}"]:checked`).value;
const forward = 1;
const backward = -1;
let direction = forward;
let position = 0;
let frame;
let previous;
let study;
let draw;

function render() {
  draw(position / study.duration);
  timeline.value = Math.round(position);
  time.value = `${timeline.value} / ${study.duration} ms`;
  timeline.setAttribute(
    "aria-valuetext",
    `${timeline.value} of ${study.duration} milliseconds`,
  );
}

// Keep the live region quiet while the timeline advances.
function panel() {
  const start = position === 0;
  const end = position === study.duration;
  reverse.disabled = !frame && start;
  play.disabled = reduced.matches && end;
  reverse.textContent = reduced.matches ? "Start" : "Reverse";
  play.textContent = reduced.matches
    ? "End"
    : frame
      ? "Pause"
      : end
        ? "Replay"
        : start
          ? "Play"
          : "Resume";
  status.textContent = frame
    ? direction === forward
      ? "Playing"
      : "Reversing"
    : start
      ? "Ready"
      : end
        ? "Complete"
        : "Paused";
}

function pause() {
  cancelAnimationFrame(frame);
  frame = null;
  if (study) {
    panel();
  }
}

function seek(value) {
  position = value;
  direction = forward;
  pause();
  render();
}

function tick(now) {
  const elapsed = previous === null ? 0 : now - previous;
  previous = now;
  const next = position + direction * elapsed * Number(selected("speed"));
  if (
    (next >= study.duration && direction === forward) ||
    (next <= 0 && direction === backward)
  ) {
    seek(direction === forward ? study.duration : 0);
    return;
  }
  position = next;
  render();
  frame = requestAnimationFrame(tick);
}

function start() {
  previous = null;
  frame = requestAnimationFrame(tick);
  panel();
}

// Prepare the expensive halftone layers only when the artwork changes.
function prepare() {
  if (chapter.hidden) {
    pause();
    return;
  }
  const subject = selected("art");
  if (study !== studies[subject]) {
    pause();
    study = studies[subject];
    position = 0;
    direction = forward;
    timeline.max = study.duration;
    const letter = "abc"[Object.keys(studies).indexOf(subject)];
    chapter.querySelector("#motion-title").textContent =
      `Fig. 05${letter} / ${study.label}`;
    chapter.querySelector("#motion-name").textContent = `${study.name}.`;
    chapter.querySelector("#motion-description").textContent =
      study.description;
  }
  stage.innerHTML = study.markup;
  draw = study.setup(stage.firstElementChild, {
    dark: document.body.classList.contains("dark"),
    guides: guides.checked,
  });
  previous = null;
  render();
  panel();
}

play.onclick = () => {
  if (reduced.matches) {
    seek(study.duration);
    return;
  }
  if (frame) {
    pause();
    return;
  }
  if (position === study.duration) {
    seek(0);
  }
  start();
};
reverse.onclick = () => {
  if (reduced.matches) {
    seek(0);
    return;
  }
  direction = -direction;
  if (!frame) {
    start();
    return;
  }
  panel();
};
timeline.oninput = () => seek(timeline.valueAsNumber);

// Save the study settings, never the playback clock.
guides.checked = params.get("motionGuides") !== "off";
guides.onchange = () => {
  params.set("motionGuides", guides.checked ? "on" : "off");
  remember();
  prepare();
};
for (const radio of chapter.querySelectorAll("input[type=radio]")) {
  if (params.get(radio.name) === radio.value) {
    radio.checked = true;
  }
  radio.onchange = () => {
    params.set(radio.name, radio.value);
    remember();
    if (radio.name === "art") {
      prepare();
      // Arrow keys browse still frames; Play remains an explicit keyboard action.
      if (!reduced.matches && !radio.matches(":focus-visible")) {
        start();
      }
    }
  };
}

function preference() {
  chapter.querySelector("#press-speed").hidden = reduced.matches;
  chapter.querySelector("#motion-preference").hidden = !reduced.matches;
  pause();
}
reduced.onchange = preference;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    pause();
  }
});
window.addEventListener("hashchange", prepare);
new MutationObserver(prepare).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style"],
});
preference();
prepare();
