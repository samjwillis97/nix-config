import { drawPlate } from "./foundations/graphics.js?v=5";

const byId = (id) => document.getElementById(id);
const subjects = { gears: "Gears", terrain: "Terrain", wave: "Wave" };
const methods = { line: "Line", dots: "Dots", solid: "Solid" };
const preferred = { gears: "dots", terrain: "dots", wave: "line" };
const modes = { auto: "auto", step: "step", fault: "fault" };
const phases = {
  idle: "idle",
  working: "working",
  paused: "paused",
  error: "error",
  ready: "ready",
  cancelled: "cancelled",
};
const labels = {
  idle: "Ready to build",
  working: "Verifying",
  paused: "Waiting for key",
  error: "File rejected",
  ready: "Verified",
  cancelled: "Cancelled",
};
const hints = {
  auto: "Build the proofs to check each SVG and enable downloads.",
  step: "Advance one file at a time. Cancel keeps the verified files.",
  fault:
    "The second file will be damaged once. Retry rebuilds it from the original drawing.",
};
const number = new Intl.NumberFormat("en");
const sheet = byId("proof-sheet");
const meter = byId("run-state").querySelector(".sh-meter");
const modeKeys = byId("trial");
const start = byId("start-run");
const cancel = byId("stop-run");
const form = byId("proof-settings");
const inspector = byId("inspect-proof");
const confirmClear = byId("confirm-clear");
const mode = () => modeKeys.querySelector(":checked").value;
const isActive = () =>
  [phases.working, phases.paused, phases.error].includes(phase);
let phase = phases.idle;
let settings;
let queue = [];
let files = [];
let damaged = false;
let generation = 0;

// Freeze the finish and print settings for an entire run, including retries.
function options() {
  const { prefix, pixels, set, marks } = form.elements;
  const width = pixels.valueAsNumber;
  return {
    prefix: prefix.value.trim(),
    width,
    height: (width * 9) / 16,
    set: set.value,
    marks: marks.checked,
  };
}
function plan(config) {
  const palette = getComputedStyle(document.body);
  const inks = new Map(
    ["--paper", "--ink", "--sun"].map((key) => [
      key,
      palette.getPropertyValue(key).trim(),
    ]),
  );
  const dark = document.body.classList.contains("dark");
  return Object.keys(subjects).flatMap((subject) => {
    const list =
      config.set === "all" ? Object.keys(methods) : [preferred[subject]];
    return list.map((method) => ({
      ...config,
      subject,
      method,
      inks,
      dark,
      name: `${config.prefix}-${subject}-${method}.svg`,
    }));
  });
}

function artwork(job) {
  return drawPlate(job.subject, job.method, 0, job.marks, { dark: job.dark });
}

// An SVG is counted only after the browser has decoded the standalone blob.
async function verify(job, corrupt) {
  const { width, height, inks, subject, method } = job;
  const drawing = artwork(job).replace(
    /var\((--(?:ink|paper|sun))\)/g,
    (_, key) => inks.get(key),
  );
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 800 450">
    <title>${subjects[subject]} / ${methods[method]}</title>${drawing}</svg>`;
  const blob = new Blob([corrupt ? source.slice(0, -1) : source], {
    type: "image/svg+xml",
  });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== width || image.naturalHeight !== height) {
      throw new Error("Unexpected proof dimensions");
    }
    return { ...job, url, size: blob.size };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function release() {
  for (const file of files) {
    URL.revokeObjectURL(file.url);
  }
  files = [];
}

function prepareSheet() {
  queue = plan(settings);
  sheet.innerHTML = queue
    .map(
      (job, index) => `
    <div class="waiting">
      <svg viewBox="0 0 800 450" aria-hidden="true">${drawPlate(job.subject, job.method, 0, false, { light: "flat" }).replaceAll("sh-", `pending-${index}-`)}</svg>
      <span>${subjects[job.subject]} / ${methods[job.method]}</span>
    </div>`,
    )
    .join("");
  meter.innerHTML = "<i></i>".repeat(queue.length);
  meter.setAttribute("aria-valuemax", queue.length);
}

function update(next, message) {
  phase = next;
  const working = phase === phases.working;
  const count = files.length;
  const total = queue.length;
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  byId("run-state").dataset.state = phase;
  byId("run-label").textContent = labels[phase];
  byId("run-message").textContent = message;
  byId("proof-total").textContent = `${number.format(bytes)} bytes`;
  byId("run-count").textContent = `${count} / ${total} files`;
  byId("run-percent").textContent = `${Math.round((count / total) * 100)}%`;
  meter.setAttribute("aria-valuenow", count);
  for (const [index, segment] of [...meter.children].entries()) {
    segment.classList.toggle("filled", index < count);
  }
  modeKeys.disabled = isActive();
  cancel.disabled = !isActive();
  start.textContent = working
    ? "Building…"
    : phase === phases.error
      ? "Retry file"
      : phase === phases.paused
        ? "Next file"
        : count
          ? "Rebuild"
          : "Build proofs";
  start.setAttribute("aria-disabled", String(working));
  byId("clear-sheet").disabled = isActive() || !count;
  renderResults();
}

async function build() {
  if (phase === phases.working) {
    return;
  }
  if (!isActive()) {
    byId("library-note").textContent = "";
    release();
    prepareSheet();
    damaged = false;
  }
  const run = ++generation;
  const faultIndex = 1;
  while (files.length < queue.length) {
    const index = files.length;
    const job = queue[index];
    const cell = sheet.children[index];
    cell.classList.remove("broken");
    update(phases.working, `Checking ${job.name}`);
    const corrupt = mode() === modes.fault && index === faultIndex && !damaged;
    try {
      const file = await verify(job, corrupt);
      if (generation !== run) {
        URL.revokeObjectURL(file.url);
        return;
      }
      files.push(file);
      const key = document.createElement("button");
      key.setAttribute("aria-label", `Inspect ${job.name}`);
      key.innerHTML = `<img alt="" src="${file.url}"><span>${subjects[job.subject]} / ${methods[job.method]}</span>`;
      key.onclick = () => inspect(file);
      cell.replaceWith(key);
    } catch {
      if (generation !== run) {
        return;
      }
      damaged = true;
      cell.classList.add("broken");
      update(
        phases.error,
        `${job.name} could not be opened. Retry this file or cancel. Verified files will stay on the sheet.`,
      );
      return;
    }
    if (files.length === queue.length) {
      break;
    }
    if (mode() === modes.step) {
      update(
        phases.paused,
        `${job.name} verified. Continue or cancel the run.`,
      );
      return;
    }
    // Yield to input between drawings; no artificial delay on the normal path.
    await new Promise(requestAnimationFrame);
    if (generation !== run) {
      return;
    }
  }
  update(
    phases.ready,
    `${files.length} files verified. Choose a proof to download its SVG.`,
  );
}

start.onclick = build;
cancel.onclick = () => {
  generation++;
  sheet.querySelector(".broken")?.classList.remove("broken");
  update(
    phases.cancelled,
    `Stopped. ${files.length} verified files kept on the sheet.`,
  );
  start.focus();
};
modeKeys.onchange = () => {
  params.set("trial", mode());
  remember();
  byId("run-message").textContent = hints[mode()];
};
for (const radio of modeKeys.querySelectorAll("input")) {
  if (radio.value === params.get("trial")) {
    radio.checked = true;
  }
}

// Keep chart, table and CSV in the same order and use one shared maximum.
function ordered() {
  if (byId("order").querySelector(":checked").value === "size") {
    return [...files].sort((a, b) => b.size - a.size);
  }
  return files;
}
function renderResults() {
  const table = byId("file-sizes");
  const empty = !files.length;
  const library = byId("proof-library");
  byId("data-empty").hidden = !empty;
  byId("measure").disabled = isActive();
  byId("save-csv").disabled = empty;
  table.hidden = empty;
  const rows = ordered();
  const maximum = Math.max(0, ...rows.map((file) => file.size));
  table.caption.textContent = `SVG / ${files.length} verified · ${files[0]?.width ?? settings.width} px wide`;
  table.tBodies[0].replaceChildren();
  library.innerHTML = empty
    ? '<div class="empty-state"><a href="#feedback">Build a sheet to inspect files →</a></div>'
    : "";
  for (const file of rows) {
    const row = table.tBodies[0].insertRow();
    row.toggleAttribute("data-max", file.size === maximum);
    row.innerHTML = `<th scope="row"><button class="file-key" aria-label="Inspect ${file.name}">${subjects[file.subject]}</button></th>
      <td>${methods[file.method]}</td><td><span class="sh-bar" style="width:${(file.size / maximum) * 100}%"></span></td>
      <td>${number.format(file.size)}</td>`;
    row.querySelector("button").onclick = () => inspect(file);
    const entry = document.createElement("div");
    entry.innerHTML = `<button class="file-key">${file.name}</button><span>${number.format(file.size)} B</span>`;
    entry.querySelector("button").onclick = () => inspect(file);
    library.append(entry);
  }
  byId("data-summary").textContent = isActive()
    ? `${labels[phase]} · ${files.length} / ${queue.length}. Continue in Feedback.`
    : empty
      ? ""
      : `Total: ${byId("proof-total").textContent}`;
}
byId("order").onchange = renderResults;
byId("measure").onclick = async () => {
  modeKeys.querySelector("[value=auto]").checked = true;
  params.set("trial", mode());
  remember();
  await build();
  // The launch key disappears once measurements replace the empty state.
  if (location.hash === "#data" && document.activeElement === document.body) {
    byId(files.length ? "file-sizes" : "measure").focus();
  }
};
byId("save-csv").onclick = () => {
  const rows = ordered().map((file) =>
    [file.name, file.method, file.width, file.height, file.size].join(","),
  );
  const csv = new Blob(
    [["filename,method,width,height,bytes", ...rows].join("\r\n")],
    { type: "text/csv" },
  );
  const link = document.createElement("a");
  link.download = "proof-sizes.csv";
  link.href = URL.createObjectURL(csv);
  link.click();
  requestAnimationFrame(() => URL.revokeObjectURL(link.href));
};

// Use native dialogs for focus containment, Escape and return to the invoking key.
function inspect(file) {
  byId("inspect-name").textContent =
    `${subjects[file.subject]} / ${methods[file.method]}`;
  const image = new Image();
  image.alt = `${subjects[file.subject]} in ${methods[file.method].toLowerCase()} print`;
  image.src = file.url;
  byId("inspected-art").replaceChildren(image);
  byId("inspect-info").textContent =
    `${file.name} · ${file.width} × ${file.height} px · ${number.format(file.size)} bytes`;
  const download = byId("download-proof");
  download.download = file.name;
  download.href = file.url;
  inspector.showModal();
}
for (const button of document.querySelectorAll("[data-close]")) {
  button.onclick = () => button.closest("dialog").close();
}
byId("clear-sheet").onclick = () => {
  byId("clear-copy").textContent =
    `Remove ${files.length} ${files.length === 1 ? "file" : "files"} from this session. Downloads on your device are unaffected.`;
  confirmClear.showModal();
};
byId("confirm-remove").onclick = () => {
  confirmClear.close();
  release();
  prepareSheet();
  update(phases.idle, hints[mode()]);
  byId("library-note").textContent = "Sheet cleared.";
  byId("proof-library").querySelector("a").focus();
};
const trigger = byId("size-trigger");
function help(open) {
  trigger.setAttribute("aria-expanded", String(open));
  byId("size-help").hidden = !open;
}
trigger.onclick = () => help(byId("size-help").hidden);
document.addEventListener("click", (event) => {
  if (!event.target.closest(".help-anchor")) {
    help(false);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !byId("size-help").hidden) {
    help(false);
    trigger.focus();
  }
});

// Use the same constraints for live preview, field feedback and commit.
const fields = [form.elements.prefix, form.elements.pixels];
function problem(field) {
  if (field.name === "prefix") {
    return /^[a-z][a-z0-9-]{0,31}$/i.test(field.value.trim())
      ? ""
      : "Use a name such as ridge-01, without spaces or punctuation other than hyphens.";
  }
  return field.validity.valid
    ? ""
    : "Enter a multiple of 16 between 320 and 3840, such as 800.";
}
function validate(field) {
  const error = byId(`${field.name}-error`);
  error.textContent = problem(field);
  error.hidden = !error.textContent;
  field.setAttribute("aria-invalid", String(!error.hidden));
}
let previewKey;
function preview() {
  const valid = fields.every((field) => !problem(field));
  const jobs = plan(options());
  const first = jobs[0];
  const key = `${first.method}:${first.marks}:${first.dark}`;
  if (previewKey !== key) {
    byId("settings-art").innerHTML = artwork(first);
    previewKey = key;
  }
  byId("settings-file").textContent = valid
    ? first.name
    : "Preview waiting for valid settings";
  byId("settings-count").textContent = valid
    ? `${jobs.length} files · ${first.width} × ${first.height} px`
    : "";
}
for (const field of fields) {
  field.onblur = () => validate(field);
}
form.oninput = (event) => {
  if (event.target.getAttribute("aria-invalid") === "true") {
    validate(event.target);
  }
  byId("settings-note").textContent = "Not applied yet.";
  preview();
};
form.onreset = () =>
  queueMicrotask(() => {
    fields.forEach(validate);
    preview();
    byId("settings-note").textContent = "Defaults restored. Apply to use them.";
  });
form.onsubmit = (event) => {
  event.preventDefault();
  fields.forEach(validate);
  const invalid = fields.find(problem);
  if (invalid) {
    invalid.focus();
    return;
  }
  settings = options();
  if (!isActive() && !files.length) {
    prepareSheet();
    update(phases.idle, hints[mode()]);
  }
  byId("settings-note").textContent = "Applied to the next build.";
};

function showStudy() {
  if (location.hash === "#feedback" && !queue.length) {
    prepareSheet();
    update(phases.idle, hints[mode()]);
  }
  if (location.hash !== "#surfaces") {
    help(false);
    confirmClear.close();
  }
  inspector.close();
  if (location.hash === "#forms") {
    preview();
  }
  if (location.hash === "#data" && !files.length) {
    byId("data-empty").querySelector("svg").innerHTML = drawPlate(
      "gears",
      "dots",
      0,
      true,
      { dark: document.body.classList.contains("dark") },
    );
  }
}
settings = options();
renderResults();
byId("clear-sheet").disabled = true;
window.addEventListener("hashchange", showStudy);
new MutationObserver(() => {
  if (
    location.hash === "#forms" ||
    (location.hash === "#data" && !files.length)
  ) {
    showStudy();
  }
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });
showStudy();
