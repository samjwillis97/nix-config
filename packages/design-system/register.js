import { topics } from "./foundations/catalog.js";
import { contrast, normalTextAA } from "./foundations/contrast.js";

const root = document.querySelector("#foundations");
const find = (selector) => root.querySelector(selector);
const links = find("#token-topics");
const list = find("#token-list");
const demo = find("#token-demo");
const search = find("#token-query");
const status = find("#token-status");
const density = find("#token-density");
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const defaultTopic = "colour";
let active;

// Keep a direct link for each group and retain the selected study in the URL.
for (const [key, topic] of Object.entries(topics)) {
  const link = document.createElement("a");
  link.href = `#foundations/${key}`;
  link.dataset.topic = key;
  link.textContent = topic.title;
  links.append(link);
}
for (const radio of density.querySelectorAll("input")) {
  if (radio.value === params.get("density")) {
    radio.checked = true;
  }
}
root.dataset.density = density.querySelector(":checked").value;
density.onchange = (event) => {
  root.dataset.density = event.target.value;
  params.set("density", root.dataset.density);
  remember();
  refresh();
};

// Show a working control in context, rather than hand-drawing its states.
function specimen() {
  demo.replaceChildren();
  if (active === "states" || active === "surfaces" || active === "spacing") {
    demo.innerHTML = `<div class="sh-panel sample-console">
      <label class="sh-switch"><input type="checkbox" role="switch" checked><span>Construction lines</span></label>
      <div class="sh-inset sh-data" role="status"></div>
      <button type="button" class="sh-button sh-primary" disabled>Reset</button>
    </div>`;
    const toggle = demo.querySelector("input");
    const reset = demo.querySelector("button");
    const update = () => {
      demo.querySelector("[role=status]").textContent = toggle.checked
        ? "Guides on"
        : "Guides off";
      reset.disabled = toggle.checked;
    };
    toggle.onchange = update;
    reset.onclick = () => {
      toggle.checked = true;
      toggle.focus();
      update();
    };
    update();
  }
  if (active === "layout") {
    demo.innerHTML = `<div class="sample-grid" aria-hidden="true">${"<i></i>".repeat(12)}</div>`;
  }
  if (active === "motion") {
    demo.innerHTML = `<div class="sample-travel">
      <label class="sh-switch"><input type="checkbox" role="switch"><span>Move carriage</span></label>
      <div aria-hidden="true"><i></i></div>
    </div>`;
  }
}

// Never cache the value in the catalogue. Nested scopes and user settings matter.
function refresh() {
  if (root.hidden || !active) {
    return;
  }
  const styles = getComputedStyle(root);
  const value = (name) => styles.getPropertyValue(`--sh-${name}`).trim();
  for (const row of list.children) {
    const ink = styles.getPropertyValue(row.dataset.token).trim();
    row.querySelector("code").textContent = ink;
    const ratio = row.querySelector("[data-against]");
    if (ratio) {
      const partner = ratio.dataset.against;
      const score = contrast(ink, value(partner));
      const pass = score >= normalTextAA;
      ratio.dataset.contrast = pass ? "pass" : "fail";
      ratio.textContent = `${score.toFixed(2)}:1 · ${pass ? "Pass" : "Fail"} / ${partner}`;
    }
  }
  filterRows();
}

function filterRows() {
  const term = search.value.trim().toLowerCase();
  let count = 0;
  for (const row of list.children) {
    row.hidden = !row.textContent.toLowerCase().includes(term);
    if (!row.hidden) {
      count++;
    }
  }
  status.textContent = count
    ? `${count} ${count === 1 ? "token" : "tokens"}`
    : "No matching tokens. Try a shorter term.";
}

function render() {
  if (root.hidden) {
    return;
  }
  const key = location.hash.split("/")[1];
  active = Object.hasOwn(topics, key) ? key : defaultTopic;
  const topic = topics[active];
  document.title = `${topic.title} / Foundations / Design System`;
  for (const link of links.children) {
    if (link.dataset.topic === active) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  search.value = "";
  find("#token-heading").textContent = topic.title;
  find("#token-rule").textContent = topic.rule;
  find("#token-related").href = `#${topic.related[0]}`;
  find("#token-related").textContent = `${topic.related[1]} →`;
  specimen();
  list.replaceChildren();

  // Names and samples come from the shipped catalogue, never from the query.
  for (const [name, usage, example] of topic.entries) {
    const token = `--sh-${name}`;
    const row = document.createElement("div");
    row.dataset.token = token;
    const type = name.startsWith("type-");
    const duration = active === "motion" && !name.startsWith("ease-");
    const colour =
      ["colour", "states", "surfaces"].includes(active) &&
      !/width|offset|radius|travel|shadow/.test(name);
    const depth = name.startsWith("shadow-");
    const length =
      active === "spacing" || /width$|radius$|offset$|travel$/.test(name);
    row.style.setProperty("--sample", `var(${token})`);
    const swatch = colour
      ? "ink"
      : depth
        ? "depth"
        : duration
          ? "duration"
          : length
            ? "length"
            : "";
    row.innerHTML = `<div class="token-name">
      <button type="button" aria-label="Copy var(${token})">${token}</button>
      <code></code></div>
      <div class="token-use">${usage}${example && !type ? `<small data-against="${example}"></small>` : ""}</div>
      <div class="token-sample ${swatch}" aria-hidden="true"></div>`;
    const sample = row.lastElementChild;
    if (type) {
      sample.classList.add(`sh-${name.slice("type-".length)}`);
      sample.textContent = example;
      row.classList.add("type-row");
    } else if (duration) {
      sample.innerHTML = "<i></i>";
    } else if (!swatch) {
      sample.remove();
    }
    list.append(row);
  }
  refresh();
}

list.onclick = async (event) => {
  const key = event.target.closest("button");
  if (!key) {
    return;
  }
  const css = `var(${key.textContent})`;
  try {
    await navigator.clipboard.writeText(css);
    status.textContent = `Copied ${css}`;
    key.dataset.copied = "";
    key.onblur = () => delete key.dataset.copied;
  } catch {
    status.textContent = css;
    const range = document.createRange();
    range.selectNodeContents(status);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    status.scrollIntoView({ block: "nearest" });
  }
};
search.oninput = filterRows;
window.addEventListener("hashchange", render);
reduce.addEventListener("change", refresh);
new MutationObserver(refresh).observe(document.body, {
  attributes: true,
  attributeFilter: ["data-finish", "style"],
});
render();
