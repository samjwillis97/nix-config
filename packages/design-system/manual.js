const form = document.querySelector("#settings");
const frame = document.querySelector("iframe");
const compare = document.querySelector("#compare");
const finish = document.querySelector("#finish");
const download = document.querySelector("#export");
const surfaces = document.querySelectorAll("[data-surface]");
const roles = document.querySelectorAll("[data-proof]");
const samples = document.querySelector("#samples");
const proof = document.querySelector("#face-proof");
const chapters = document.querySelectorAll("section");
const params = new URLSearchParams(location.search);
const original = "original";
let specimen;
let observing;

// Each stock has its own light and dark inks. Keep drawing pigment separate from text.
const stocks = {
  paper: {
    light: {
      paper: "#f3efdf",
      ink: "#22221f",
      signal: "#ae390e",
      muted: "#57554d",
      line: "#b9b4a6",
      rail: "#e6e2d4",
      field: "#cfcec6",
      dot: "#aaa99f",
      sun: "#e34d13",
    },
    dark: {
      paper: "#242423",
      ink: "#f3f0e6",
      signal: "#ff713f",
      muted: "#c5c0b6",
      line: "#52504a",
      rail: "#1a1a19",
      field: "#121214",
      dot: "#303034",
      sun: "#ff602b",
    },
  },
  alloy: {
    light: {
      paper: "#eeefec",
      ink: "#1d2326",
      signal: "#ac3110",
      muted: "#4a5357",
      line: "#a6adae",
      rail: "#dce0df",
      field: "#c0c6c6",
      dot: "#929a9c",
      sun: "#f04a0b",
    },
    dark: {
      paper: "#21262a",
      ink: "#f5f5ee",
      signal: "#ff8356",
      muted: "#b9c5c9",
      line: "#50595d",
      rail: "#181c1f",
      field: "#0d1012",
      dot: "#344047",
      sun: "#ff6526",
    },
  },
  draft: {
    light: {
      paper: "#eff5fa",
      ink: "#112f4e",
      signal: "#134bbb",
      muted: "#405d78",
      line: "#99b1c9",
      rail: "#dce8f1",
      field: "#bdcfdd",
      dot: "#8ea9bf",
      sun: "#f56123",
    },
    dark: {
      paper: "#102c47",
      ink: "#f0f8ff",
      signal: "#74e7f5",
      muted: "#b2ccde",
      line: "#476782",
      rail: "#0a2138",
      field: "#061728",
      dot: "#27405b",
      sun: "#ff8853",
    },
  },
  sage: {
    light: {
      paper: "#eef0df",
      ink: "#19362d",
      signal: "#953414",
      muted: "#48594c",
      line: "#a4af98",
      rail: "#dfe4d0",
      field: "#c2cab5",
      dot: "#929f85",
      sun: "#d95420",
    },
    dark: {
      paper: "#192d27",
      ink: "#eff2df",
      signal: "#ffa16e",
      muted: "#b9cbbb",
      line: "#465e52",
      rail: "#11211d",
      field: "#0b1815",
      dot: "#2a4539",
      sun: "#ff844c",
    },
  },
};
// Plotter keeps the drafting inks for text. Only the illustration and indicator change.
const pigments = {
  citron: { light: "#697e04", dark: "#ddfa58" },
  cyan: { light: "#00788d", dark: "#54e7ff" },
  coral: { light: "#ce2449", dark: "#ff6c89" },
  orange: { light: stocks.draft.light.sun, dark: stocks.draft.dark.sun },
};
const highlight = document.querySelector("#highlight");
function stockFor(palette, mode) {
  const stock = stocks[palette][mode];
  if (palette !== "draft") {
    return stock;
  }
  return { ...stock, sun: pigments[form.elements.highlight.value][mode] };
}

const studies = {
  baseline: {
    name: "Baseline",
    palette: "paper",
    display: "reading",
    editorial: "Newsreader",
    interface: "IBM Plex Sans",
    technical: "IBM Plex Mono",
    coverage: "all",
    weight: 650,
    size: 20,
    leading: 1.55,
  },
  toolroom: {
    name: "Toolroom",
    palette: "alloy",
    display: "Barlow Semi Condensed",
    editorial: "Public Sans",
    interface: "Public Sans",
    technical: "Spline Sans Mono",
    coverage: "data",
    weight: 700,
    size: 18,
    leading: 1.5,
  },
  plotter: {
    name: "Plotter",
    palette: "draft",
    highlight: "coral",
    display: "Archivo",
    editorial: "IBM Plex Sans",
    interface: "IBM Plex Sans",
    technical: "Inconsolata",
    coverage: "all",
    weight: 750,
    size: 18,
    leading: 1.55,
  },
  field: {
    name: "Field notes",
    palette: "sage",
    display: "Literata",
    editorial: "Source Serif 4",
    interface: "Public Sans",
    technical: "Inconsolata",
    coverage: "data",
    weight: 600,
    size: 19,
    leading: 1.55,
  },
};
const serifFaces = new Set([
  "Literata",
  "Source Serif 4",
  "Newsreader",
  "Fraunces",
  "Georgia",
]);
const studyBar = document.querySelector("#studies");
const tune = document.querySelector("#tune");
const controls = document.querySelector("#type-controls");
const compact = matchMedia("(max-width:940px)");
const undo = document.querySelector("#undo");
const notice = document.querySelector("#notice");
const fallback = document.querySelector("#link-fallback");
const invalid = new Set();
let previous;

function setControls(expanded) {
  controls.hidden = !expanded;
  tune.setAttribute("aria-expanded", String(expanded));
}
tune.onclick = () => setControls(controls.hidden);
compact.onchange = () => setControls(!compact.matches);
setControls(!compact.matches);

function face(name) {
  return `'${name}', ${serifFaces.has(name) ? "serif" : "sans-serif"}`;
}

function applyStudy(study) {
  for (const [name, value] of Object.entries(study)) {
    if (name !== "name") {
      form.elements.namedItem(name).value = value;
    }
  }
}

// Use each preset's real heading face and inks as the selector itself.
for (const [key, study] of Object.entries(studies)) {
  const button = document.createElement("button");
  button.dataset.study = key;
  button.style.fontFamily = face(
    study.display === "reading" ? study.editorial : study.display,
  );
  button.style.fontWeight = study.weight;
  button.textContent = study.name;
  const swatch = document.createElement("span");
  swatch.setAttribute("aria-hidden", "true");
  button.append(swatch);
  button.onclick = () => {
    switchStudy(key);
  };
  studyBar.append(button);
}
const requestedStudy = params.get("study") ?? params.get("from") ?? "plotter";
let source = Object.hasOwn(studies, requestedStudy)
  ? requestedStudy
  : "plotter";
if (source !== requestedStudy) {
  invalid.add("study");
}
applyStudy(studies[source]);

// Keep the last custom mix available even after auditioning several presets.
function switchStudy(key) {
  if (!params.has("study")) {
    previous = { source, settings: Object.fromEntries(new FormData(form)) };
    undo.hidden = false;
  }
  source = key;
  applyStudy(studies[key]);
  notice.textContent = "";
  setComparison(false);
  updateType();
}
undo.onclick = () => {
  source = previous.source;
  applyStudy(previous.settings);
  undo.hidden = true;
  setComparison(false);
  updateType();
};
const share = document.querySelector("#share");
share.onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    notice.textContent = "Study link copied.";
  } catch {
    fallback.hidden = false;
    fallback.value = location.href;
    fallback.select();
    notice.textContent = "Copy the selected link.";
  }
};

function applyStock() {
  const finishName = document.body.classList.contains("dark")
    ? "dark"
    : "light";
  const stock = stockFor(form.elements.palette.value, finishName);
  highlight.hidden = form.elements.palette.value !== "draft";
  for (const radio of highlight.querySelectorAll("input")) {
    radio.style.setProperty("--pigment", pigments[radio.value][finishName]);
  }
  for (const [key, value] of Object.entries(stock)) {
    document.body.style.setProperty(`--${key}`, value);
    document.body.style.setProperty(`--sh-${key}`, value);
    specimen?.documentElement.style.setProperty(`--sh-${key}`, value);
  }
  for (const button of studyBar.children) {
    const palette = stockFor(studies[button.dataset.study].palette, finishName);
    for (const key of ["paper", "ink", "signal", "sun"]) {
      button.style.setProperty(`--sample-${key}`, palette[key]);
    }
  }
  // Keep the hand-drawn canvas in sync without restarting its animation.
  frame.contentWindow?.setStudyInk?.(
    specimen.body.hasAttribute("data-type") ? stock : null,
  );
}

// Store choices in the URL so a saved study can be reopened without a backend.
function remember() {
  const address = new URL(location.href);
  address.search = params.toString();
  if (address.href !== location.href) {
    fallback.hidden = true;
    notice.textContent = "";
  }
  history.replaceState(null, "", address);
}

// In narrow windows keep the current chapter visible above the closed index.
const chapterToggle = document.querySelector("#chapter-toggle");
const chapterLinks = document.querySelector("#chapters");
function closeIndex() {
  chapterToggle.setAttribute("aria-expanded", "false");
}
chapterToggle.onclick = () => {
  const expanded = chapterToggle.getAttribute("aria-expanded") === "true";
  chapterToggle.setAttribute("aria-expanded", String(!expanded));
};
chapterLinks.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (
    !link ||
    !chapterToggle.offsetWidth ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return;
  }
  closeIndex();
  chapterToggle.focus({ preventScroll: true });
});
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    chapterToggle.offsetWidth &&
    chapterToggle.getAttribute("aria-expanded") === "true"
  ) {
    closeIndex();
    chapterToggle.focus();
  }
});

const skipIndex = document.querySelector(".skip-index");
let chapterTitle;
skipIndex.onclick = (event) => {
  event.preventDefault();
  chapterTitle.focus();
  chapterTitle.scrollIntoView({ block: "start" });
};

function chapter(event) {
  const requested = location.hash.slice(1).split("/")[0];
  const active = [...chapters].some((item) => item.id === requested)
    ? requested
    : "typography";
  // Let the navigation study handle focus and scrolling between its own pages.
  if (
    ["navigation", "foundations"].includes(active) &&
    !document.getElementById(active).hidden
  ) {
    return;
  }
  for (const section of chapters) {
    section.hidden = section.id !== active;
  }
  closeIndex();
  // Announce chapter changes and leave the next Tab inside the selected chapter.
  chapterTitle?.removeAttribute("id");
  chapterTitle = document.querySelector(`#${active} h1`);
  chapterTitle.id = "chapter-title";
  chapterTitle.tabIndex = -1;
  const name =
    active === "philosophy"
      ? "Philosophy"
      : chapterTitle.textContent.replace(/\.$/, "");
  document.title = `${name} / Design System`;
  if (event) {
    chapterTitle.focus({ preventScroll: true });
  }
  if (active === "typography" && !frame.hasAttribute("src")) {
    frame.src = "experiments/design-system.html?v=2";
  }
  const foundations = active === "foundations";
  const reference = document.querySelector("#foundation-link");
  if (foundations) {
    reference.setAttribute("aria-current", "page");
  } else {
    reference.removeAttribute("aria-current");
  }
  document.querySelector("#chapter-current").textContent = foundations
    ? "Foundations"
    : "Experiments";
  for (const link of chapterLinks.querySelectorAll("a")) {
    if (link.hash === `#${active}`) {
      document.querySelector("#chapter-current").textContent = link.textContent;
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  window.scrollTo(0, 0);
}

// Use native option lists and range limits to validate shared settings.
const choices = {
  highlight: Object.keys(pigments),
  finish: ["light", "dark"],
  type: [original, "study"],
  surface: [...surfaces].map((button) => button.dataset.surface),
  role: [...roles].map((button) => button.dataset.proof),
};
for (const [key, options] of Object.entries(choices)) {
  if (params.has(key) && !options.includes(params.get(key))) {
    invalid.add(key);
    params.delete(key);
  }
}
for (const control of form.querySelectorAll("select,input")) {
  const value = params.get(control.name);
  if (value === null) {
    continue;
  }
  if (control.type === "radio") {
    if (control.value === value) {
      control.checked = true;
    }
    continue;
  }
  if (
    control instanceof HTMLSelectElement &&
    ![...control.options].some((option) => option.value === value)
  ) {
    invalid.add(control.name);
    continue;
  }
  const initial = control.value;
  control.value = value;
  if (control.type === "range" && Number(control.value) !== Number(value)) {
    invalid.add(control.name);
    control.value = initial;
  }
}

function updateType() {
  const values = new FormData(form);
  const heading = values.get("display");
  const coverage = values.get("coverage");
  const tokens = {
    display: heading === "reading" ? "var(--sh-editorial)" : face(heading),
    editorial: face(values.get("editorial")),
    interface: `'${values.get("interface")}', sans-serif`,
    technical: `'${values.get("technical")}', monospace`,
    label: coverage === "all" ? "var(--sh-technical)" : "var(--sh-interface)",
    data: coverage === "none" ? "var(--sh-interface)" : "var(--sh-technical)",
    "reading-size": `${values.get("size")}px`,
    leading: values.get("leading"),
    "display-weight": values.get("weight"),
    "display-tracking":
      heading === "Barlow Semi Condensed" ? "-.02em" : "-.035em",
  };
  const rules = [];
  for (const [role, value] of Object.entries(tokens)) {
    const property = `--sh-${role}`;
    document.documentElement.style.setProperty(property, value);
    specimen?.documentElement.style.setProperty(property, value);
    rules.push(`  ${property}: ${value};`);
  }
  for (const [name, value] of values) {
    params.set(name, value);
    const output = form.querySelector(`output[for="${name}"]`);
    if (output) {
      output.value = name === "size" ? tokens["reading-size"] : value;
    }
  }

  params.delete("study");
  params.delete("from");
  for (const button of studyBar.children) {
    const key = button.dataset.study;
    const active = [...values].every(
      ([name, value]) =>
        !Object.hasOwn(studies[key], name) ||
        String(studies[key][name]) === value,
    );
    button.setAttribute("aria-pressed", String(active));
    if (active) {
      params.set("study", key);
      source = key;
    }
  }
  if (!params.has("study")) {
    params.set("from", source);
  }
  document.querySelector("#variant").textContent = params.has("study")
    ? studies[source].name
    : `Custom · from ${studies[source].name}`;
  if (!proof.hidden && samples.dataset.role === "display") {
    samples.firstChild.style.setProperty("--face", tokens.editorial);
  }
  for (const sample of samples.children) {
    sample.setAttribute(
      "aria-pressed",
      String(sample.value === values.get(samples.dataset.role)),
    );
  }

  // Export both finishes so the selection is reusable outside the workshop.
  applyStock();
  const palette = values.get("palette");
  const colours = (stock) =>
    Object.entries(stock)
      .map(([key, value]) => `  --sh-${key}: ${value};`)
      .join("\n");
  const css = `/* Load after foundations/typography.css */\n:root {\n${rules.join("\n")}\n${colours(stockFor(palette, "light"))}\n}\n\n[data-finish="dark"] {\n${colours(stockFor(palette, "dark"))}\n}\n`;
  URL.revokeObjectURL(download.href);
  download.href = URL.createObjectURL(new Blob([css], { type: "text/css" }));
  remember();
}

// Vary only the face within a proof. All candidates share the same copy and size.
const copy = {
  display: {
    title: "How to print a mountain.",
    text: "",
  },
  editorial: {
    text: "Imagine a square of sixteen spaces. Fill four with ink and leave the other twelve blank. From a distance, your eye blends the dots and gaps into a single tone.",
  },
  interface: {
    title: "Index nested worktrees",
    text: "Show the parent repository once. Indent each worktree beneath it and keep the current branch visible.",
  },
  technical: {
    text: "FIG. 01 / GEAR PAIR   24:16\nØ 24.00 mm     +0.05 / −0.02\nO0  Il1|  B8  S5  rn m",
  },
};
function selectRole(name) {
  const role =
    [...roles].find((button) => button.dataset.proof === name) ?? roles[0];
  const key = role.dataset.proof;
  const field = form.elements.namedItem(key);
  const sample = copy[key];
  params.set("role", key);
  samples.dataset.role = key;
  samples.replaceChildren();
  for (const button of roles) {
    button.setAttribute("aria-pressed", String(button === role));
  }
  for (const option of field.options) {
    const button = document.createElement("button");
    button.className = "sample";
    button.value = option.value;
    const family =
      option.value === "reading"
        ? face(form.elements.editorial.value)
        : face(option.value);
    button.style.setProperty(
      "--face",
      key === "technical" ? `'${option.value}', monospace` : family,
    );
    button.setAttribute("aria-pressed", String(field.value === option.value));
    const label = document.createElement("small");
    label.textContent = option.text;
    button.append(label);
    if (sample.title) {
      const title = document.createElement("strong");
      title.textContent = sample.title;
      button.append(title);
    }
    const text = document.createElement("span");
    text.textContent = sample.text;
    button.append(text);
    button.onclick = () => {
      field.value = button.value;
      updateType();
    };
    samples.append(button);
  }
  remember();
}

function selectSurface(name) {
  const selected =
    [...surfaces].find((button) => button.dataset.surface === name) ??
    document.querySelector('[data-surface="site"]');
  for (const button of surfaces) {
    button.setAttribute("aria-pressed", String(button === selected));
  }
  const surface = selected.dataset.surface;
  const comparing = surface === "proof";
  params.set("surface", surface);
  proof.hidden = !comparing;
  frame.parentElement.hidden = comparing;
  compare.hidden = comparing;
  if (comparing) {
    selectRole(params.get("role"));
    setComparison(false);
  } else {
    specimen?.querySelector(`[data-view="${surface}"]`).click();
  }
  remember();
}

function setFinish(dark) {
  document.body.classList.toggle("dark", dark);
  finish.textContent = dark ? "Light finish" : "Dark finish";
  const mode = dark ? "dark" : "light";
  document.body.dataset.finish = mode;
  params.set("finish", mode);
  specimen?.querySelector(`[data-finish="${mode}"]`).click();
  applyStock();
  remember();
}

function setComparison(bypass) {
  compare.setAttribute("aria-pressed", String(bypass));
  compare.textContent = bypass
    ? "Return to study"
    : "Show unmodified prototype";
  specimen?.body.toggleAttribute("data-type", !bypass);
  applyStock();
  params.set("type", bypass ? original : "study");
  remember();
}

// Apply the study to a live copy, leaving the standalone experiments unchanged.
frame.addEventListener("load", () => {
  specimen = frame.contentDocument;
  for (const path of ["foundations/typography.css", "specimen.css"]) {
    const link = specimen.createElement("link");
    link.rel = "stylesheet";
    link.href = new URL(`${path}?v=6`, location.href).href;
    specimen.head.append(link);
  }
  updateType();
  setComparison(params.get("type") === original);
  selectSurface(params.get("surface"));
  setFinish(params.get("finish") === "dark");
  if (invalid.size) {
    notice.textContent = `Unknown settings: ${[...invalid].join(", ")}. Used defaults instead. Choose Reset to Plotter in Fine tuning to start over.`;
  }

  // Reflow the frame after font changes, opening a résumé entry or filtering rows.
  observing?.disconnect();
  observing = new ResizeObserver(([entry]) => {
    if (entry.contentRect.height > 0) {
      frame.style.height = `${Math.ceil(entry.contentRect.height)}px`;
    }
  });
  observing.observe(specimen.body);
});

for (const button of surfaces) {
  button.onclick = () => selectSurface(button.dataset.surface);
}
for (const button of roles) {
  button.onclick = () => selectRole(button.dataset.proof);
}
compare.onclick = () =>
  setComparison(compare.getAttribute("aria-pressed") !== "true");
finish.onclick = () => setFinish(!document.body.classList.contains("dark"));
form.oninput = (event) => {
  if (!proof.hidden && Object.hasOwn(copy, event.target.name)) {
    selectRole(event.target.name);
  }
  if (compare.getAttribute("aria-pressed") === "true") {
    setComparison(false);
  }
  updateType();
};
document.querySelector("#reset-type").onclick = () => switchStudy("plotter");

// Keep the two sets in register while changing size, spacing or symbol.
const iconNotes = {
  Redraw:
    "A shorter arrowhead leaves more space around the plus inside the octagonal path.",
  Measure:
    "Solid arrowheads meet the two extension lines, as on a dimensioned drawing.",
  Layers:
    "Three stacked plates share flat ends and 45° edges. The gaps widen proportionally at 16 px to keep each plate distinct.",
  Centre:
    "Four chamfered corners frame the cross. Their diagonals match the bends in Redraw.",
  Print:
    "The narrower feed sits above a chamfered housing. At 16 px the indicator drops out to keep the paper slot clear.",
  Export:
    "A single stroke forms the stem. The open arrowhead follows the 45° bends in the tray.",
};
const opticalStrokes = { 16: 1.5, 24: 2, 32: 2.5 };
const originalGrid = 24;
const geometry = document.querySelector("#geometry");
const families = geometry.querySelectorAll(".family");
const sizeButtons = geometry.querySelectorAll("[data-optical]");
const gapButtons = geometry.querySelectorAll("[data-gap]");
const iconNames = Object.keys(iconNotes);
let currentIcon =
  iconNames.find((name) => name.toLowerCase() === params.get("icon")) ??
  iconNames[0];
let optical = Object.hasOwn(opticalStrokes, params.get("optical"))
  ? Number(params.get("optical"))
  : originalGrid;
let gap =
  [...gapButtons].find((button) => button.dataset.gap === params.get("gap"))
    ?.dataset.gap ?? "8";
const svgNamespace = "http://www.w3.org/2000/svg";
function iconSample(ref, size) {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svgNamespace, "use");
  use.setAttribute("href", ref);
  svg.append(use);
  return svg;
}
function renderGeometry() {
  for (const button of sizeButtons) {
    button.setAttribute(
      "aria-pressed",
      String(Number(button.dataset.optical) === optical),
    );
  }
  for (const button of gapButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.gap === gap));
  }
  geometry.style.setProperty("--key-gap", `${gap}px`);
  for (const family of families) {
    const industrial = family.id === "industrial-icons";
    const grid = industrial ? optical : originalGrid;
    const stroke = industrial
      ? opticalStrokes[optical]
      : (opticalStrokes[originalGrid] * optical) / originalGrid;
    const sprite = family.querySelector("a").getAttribute("href");
    const ref = (name) =>
      `${sprite}#${name.toLowerCase()}${industrial ? `-${grid}` : ""}`;
    for (const key of family.querySelectorAll(".keys button")) {
      key.setAttribute("aria-pressed", String(key.value === currentIcon));
      if (key.firstChild?.getAttribute("width") !== String(optical)) {
        key.replaceChildren(iconSample(ref(key.value), optical));
      }
    }

    // Normalise the drawing bounds but keep the native construction grid.
    const pattern = family.querySelector("pattern");
    pattern.setAttribute("width", originalGrid / grid);
    pattern.setAttribute("height", originalGrid / grid);
    family.querySelector(".drawing use").setAttribute("href", ref(currentIcon));
    family.querySelector(".drawing span").textContent =
      `${grid} × ${grid} · ${Number(stroke.toFixed(2))} px stroke`;
  }
  document.querySelector("#icon-title").textContent = currentIcon;
  document.querySelector("#icon-note").textContent = iconNotes[currentIcon];
}

for (const family of families) {
  const row = family.querySelector(".keys");
  const drawing = document
    .querySelector("#construction")
    .content.cloneNode(true);
  const gridId = `${family.id}-grid`;
  drawing.querySelector("pattern").id = gridId;
  drawing.querySelector("rect").setAttribute("fill", `url(#${gridId})`);
  row.after(drawing);
  for (const name of iconNames) {
    const key = document.createElement("button");
    key.value = name;
    key.setAttribute("aria-label", name);
    key.title = name;
    row.append(key);
  }
}
geometry.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) {
    return;
  }
  currentIcon = button.value || currentIcon;
  optical = Number(button.dataset.optical ?? optical);
  gap = button.dataset.gap ?? gap;
  params.set("icon", currentIcon.toLowerCase());
  params.set("optical", optical);
  params.set("gap", gap);
  renderGeometry();
  remember();
});
renderGeometry();
window.addEventListener("hashchange", chapter);
setFinish(params.get("finish") === "dark");
chapter();
updateType();
