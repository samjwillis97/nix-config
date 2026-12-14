import { index } from "../../foundations/motion/index.js";
import { tide } from "../../foundations/motion/tide.js";
import { orbit } from "../../foundations/motion/orbit.js";

const find = (id) => document.getElementById(id);
const slider = find("position");
const play = find("play");
const slow = find("slow").querySelector("input");
const finish = find("finish");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const slowRate = 0.25;
let study;
let draw;
let frame;
let previous;
let progress = 0;
let dark = new URLSearchParams(location.search).get("finish") === "dark";

function paint() {
  draw(progress);
  slider.value = progress * slider.max;
  slider.setAttribute("aria-valuetext", `${Math.round(progress * 100)}%`);
  play.textContent = reduced.matches
    ? progress === 1
      ? "Start"
      : "End"
    : frame
      ? "Pause"
      : progress === 1
        ? "Replay"
        : "Play";
}

function stop() {
  cancelAnimationFrame(frame);
  frame = null;
}

function tick(now) {
  const elapsed = previous === null ? 0 : now - previous;
  previous = now;
  progress = Math.min(
    1,
    progress + (elapsed * (slow.checked ? slowRate : 1)) / study.duration,
  );
  frame = progress < 1 ? requestAnimationFrame(tick) : null;
  paint();
}

function start() {
  previous = null;
  frame = requestAnimationFrame(tick);
}

function prepare() {
  document.documentElement.dataset.finish = dark ? "dark" : "light";
  finish.textContent = dark ? "Light" : "Dark";
  draw = study.setup(find("stage").firstElementChild, { dark });
  paint();
}

// The picker inserts the returned markup before the setup microtask runs.
export const variants = [index, tide, orbit].map((item, i) => () => {
  stop();
  study = item;
  find("name").innerHTML = `${item.name}<span>.</span>`;
  find("description").textContent = item.description;
  find("figure").textContent = `Fig. 05${"abc"[i]} / ${item.label}`;
  find("duration").textContent = `${item.duration} ms`;
  progress = reduced.matches ? 1 : 0;
  queueMicrotask(() => {
    prepare();
    if (!reduced.matches) {
      start();
      play.textContent = "Pause";
    }
  });
  return item.markup;
});

play.onclick = () => {
  if (reduced.matches) {
    progress = progress === 1 ? 0 : 1;
  } else if (frame) {
    stop();
  } else {
    if (progress === 1) {
      progress = 0;
    }
    start();
  }
  paint();
};
slider.oninput = () => {
  stop();
  progress = slider.valueAsNumber / slider.max;
  paint();
};
finish.onclick = () => {
  dark = !dark;
  prepare();
  previous = null;
};
function preference() {
  find("slow").hidden = reduced.matches;
  if (draw) {
    stop();
    paint();
  }
}
reduced.onchange = preference;
preference();
document.onvisibilitychange = () => {
  if (document.hidden && frame) {
    stop();
    paint();
  }
};
