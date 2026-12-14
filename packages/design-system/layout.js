import { drawPlate } from "./foundations/graphics.js?v=5";
import { samples } from "./register-data.js";
import { content } from "./site-content.js";

const chapter = document.querySelector("#layout");
const find = (selector) => chapter.querySelector(selector);
const page = find(".sh-page");
page.prepend(content.content.cloneNode(true));
const bed = find(".layout-bed");
const width = find("#page-width");
const grid = find("#columns");
const light = find("#relight");
const compositions = chapter.querySelectorAll("[name=composition]");
const directions = chapter.querySelectorAll("[name=direction]");
const preferred = { home: "quiet", article: "quiet", app: "panel" };
const comparisons = new Map();
const artwork = find("#artwork");
const rules = {
  quiet: [
    "Quiet engineering.",
    "Use space to group related material. Follow a single reading column and let fine rules separate individual entries.",
  ],
  manual: [
    "Technical manual.",
    "Use the margin for numbered references and captions. On narrow pages, the references move above their sections.",
  ],
  panel: [
    "Instrument panel.",
    "Separate the working surface from its controls. On a wide screen, the two sit side by side. On a phone, the controls move above the display.",
  ],
};
let targetWidth = Number(params.get("pageWidth")) || Infinity;
let side = "right";
let drawing;

// Cap the preview at the actual space available, preserving the requested size.
function resize() {
  const available =
    bed.clientWidth - 2 * parseFloat(getComputedStyle(bed).paddingLeft);
  if (available <= 0) {
    return;
  }
  width.max = Math.floor(available);
  width.min = Math.min(320, Number(width.max));
  width.disabled = width.min === width.max;
  width.value = Math.min(targetWidth, Number(width.max));
  page.style.width = `${width.value}px`;
  find("#page-size").value = `${width.value} px`;
}

function render() {
  if (chapter.hidden) {
    return;
  }
  const selected = find("[name=composition]:checked").value;
  for (const article of page.children) {
    article.hidden = article.dataset.page !== selected;
  }
  page.dataset.direction = find("[name=direction]:checked").value;
  artwork.disabled = selected === "app";
  page.classList.toggle("without-art", !artwork.checked);
  const [rule, detail] = rules[page.dataset.direction];
  find("#layout-rule").textContent = rule;
  find("#layout-detail").textContent = detail;
  page.classList.toggle("show-grid", grid.checked);
  resize();

  // The preview resizes the vector drawing without resampling individual dots.
  const dark = document.body.classList.contains("dark");
  const direction = selected === "home" ? "right" : side;
  const key = `${selected}:${dark}:${direction}`;
  if (key !== drawing && selected !== "app" && artwork.checked) {
    find(`[data-page="${selected}"] svg`).innerHTML = drawPlate(
      "terrain",
      "dots",
      0,
      true,
      { dark, light: direction },
    );
    drawing = key;
  }
}

function save() {
  params.set("composition", find("[name=composition]:checked").value);
  params.set("direction", page.dataset.direction);
  params.set("artwork", artwork.checked ? "on" : "off");
  params.set("grid", grid.checked ? "on" : "off");
  if (Number.isFinite(targetWidth)) {
    params.set("pageWidth", targetWidth);
  } else {
    params.delete("pageWidth");
  }
  remember();
}

// A shared link overrides only the opening composition's preferred direction.
function selectDirection(composition) {
  const value = comparisons.get(composition) ?? preferred[composition];
  find(`[name=direction][value="${value}"]`).checked = true;
}
for (const radio of compositions) {
  if (radio.value === params.get("composition")) {
    radio.checked = true;
  }
  radio.onchange = () => {
    selectDirection(radio.value);
    render();
    save();
  };
}
const initial = find("[name=composition]:checked").value;
for (const radio of directions) {
  if (radio.value === params.get("direction")) {
    comparisons.set(initial, radio.value);
  }
  radio.onchange = () => {
    comparisons.set(find("[name=composition]:checked").value, radio.value);
    render();
    save();
  };
}
selectDirection(initial);
artwork.checked = params.get("artwork") !== "off";
artwork.onchange = () => {
  render();
  save();
};
grid.checked = params.get("grid") === "on";
grid.onchange = () => {
  page.classList.toggle("show-grid", grid.checked);
  save();
};
width.oninput = () => {
  targetWidth = width.value === width.max ? Infinity : width.valueAsNumber;
  resize();
};
width.onchange = save;
light.onclick = () => {
  side = side === "right" ? "left" : "right";
  light.textContent = side === "right" ? "Light from left" : "Light from right";
  render();
};

// Sample tasks live in the document so switching compositions retains edits.
const search = find("#task-query");
const filter = find("#task-filter");
const list = find("#task-list");
for (const [id, project, task, state] of samples) {
  const row = document.createElement("div");
  row.className = "sh-task";
  row.innerHTML = `<small>${id}</small><span>${project}</span><b>${task}</b>`;
  const control = document.createElement("select");
  control.setAttribute("aria-label", `Status: ${task}`);
  for (const option of [...filter.options].slice(1)) {
    control.add(new Option(option.text, option.value));
  }
  control.value = state;
  row.append(control);
  list.append(row);
}
function filterTasks() {
  const query = search.value.trim().toLowerCase();
  let count = 0;
  for (const row of list.children) {
    const status = row.querySelector("select").value;
    const text = [...row.children]
      .slice(0, -1)
      .map((cell) => cell.textContent)
      .join(" ");
    row.hidden =
      !text.toLowerCase().includes(query) ||
      Boolean(filter.value && status !== filter.value);
    if (!row.hidden) {
      count++;
    }
  }
  find("#task-count").value = `${count} / ${samples.length} tasks`;
  // One indicator per sample, in the same order as the register.
  find("#task-meter").innerHTML = [...list.children]
    .map((row) => `<i class="${row.hidden ? "" : "lit"}"></i>`)
    .join("");
  find("#no-tasks").hidden = count !== 0;
  list.hidden = count === 0;
}
search.oninput = filterTasks;
filter.onchange = filterTasks;
list.onchange = (event) => {
  filterTasks();
  if (event.target.parentElement.hidden) {
    filter.focus();
  }
};
find("#no-tasks button").onclick = () => {
  search.value = "";
  filter.value = "";
  filterTasks();
  search.focus();
};
filterTasks();
new ResizeObserver(resize).observe(bed);
new MutationObserver(render).observe(document.body, {
  attributes: true,
  attributeFilter: ["class"],
});
window.addEventListener("hashchange", render);
render();
