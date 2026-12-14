import "./components/plate-studio.js?v=3";
import { contrast, normalTextAA } from "./foundations/contrast.js";

const byId = (id) => document.getElementById(id);
const moments = {
  empty: [
    "No data.",
    "No measurements yet.",
    "Build the proofs to measure their actual size in bytes.",
    "Open Data",
    "data",
  ],
  warning: [
    "Unsaved changes.",
    "Your settings haven’t been applied.",
    "Select Apply settings to use them for the next build. The current sheet stays intact.",
    "Review settings",
    "forms",
  ],
  error: [
    "An unexpected error occurred.",
    "The SVG could not be opened.",
    "Select Retry file to rebuild the damaged file. Verified files will stay on the sheet.",
    "Try fault mode",
    "feedback",
  ],
  success: [
    "Operation successful.",
    "All nine files opened.",
    "Choose a proof to inspect the drawing and download its SVG.",
    "Open the proof library",
    "surfaces",
  ],
};
function showMoment(value) {
  const [before, title, body, action, destination] = moments[value];
  byId("voice-before").textContent = before;
  byId("voice-title").textContent = title;
  byId("voice-after").textContent = body;
  byId("voice-link").textContent = action;
  byId("voice-link").href = `#${destination}`;
}
for (const radio of document.querySelectorAll("[name=moment]")) {
  radio.onchange = () => showMoment(radio.value);
  if (radio.checked) {
    showMoment(radio.value);
  }
}
byId("voice-link").onclick = () => {
  if (document.querySelector("[name=moment]:checked").value === "error") {
    document.querySelector("[name=trial][value=fault]").click();
  }
};

// Report actual container width, even when a preset is wider than the viewport.
const studio = byId("sizing-studio");
const sizes = document.querySelectorAll("[name=studio-width]");
function sizeStudio() {
  const value = document.querySelector("[name=studio-width]:checked").value;
  studio.style.width = value === "full" ? "100%" : `${value}px`;
}
for (const radio of sizes) {
  if (params.get("studio") === radio.value) {
    radio.checked = true;
  }
  radio.onchange = () => {
    sizeStudio();
    params.set("studio", radio.value);
    remember();
  };
}
sizeStudio();
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width) {
    const stacked =
      getComputedStyle(
        studio.querySelector(".sh-studio-body"),
      ).gridTemplateColumns.split(" ").length === 1;
    byId("studio-width").value =
      `${Math.round(entry.contentRect.width)} px / ${stacked ? "Stacked" : "Side by side"}`;
  }
}).observe(studio);

const pairs = [
  ["Body on paper", "ink", "paper"],
  ["Muted on paper", "muted", "paper"],
  ["Action on paper", "signal", "paper"],
  ["Key on housing", "ink", "rail"],
  ["Data on display", "ink", "field"],
];
function checkFinish() {
  const palette = getComputedStyle(document.body);
  const token = (name) => palette.getPropertyValue(`--${name}`).trim();
  byId("contrast-pairs").innerHTML = pairs
    .map(([name, text, surface]) => {
      const ratio = contrast(token(text), token(surface));
      return `<tr><th scope="row" style="color:var(--${text});background:var(--${surface})">${name}</th>
      <td>${ratio.toFixed(2)}:1</td><td>${ratio >= normalTextAA ? "Pass" : "Fail"}</td></tr>`;
    })
    .join("");
  // Inherit the chapter's custom ink rather than forcing Plotter on the child.
  for (const instrument of document.querySelectorAll("sh-plate-studio")) {
    const hidden = instrument.closest("section").hidden;
    instrument.toggleAttribute("defer-drawing", hidden);
    if (!hidden) {
      instrument.render();
    }
  }
}
new MutationObserver(checkFinish).observe(document.body, {
  attributes: true,
  attributeFilter: ["class", "style"],
});
checkFinish();
window.addEventListener("hashchange", checkFinish);

const motion = matchMedia("(prefers-reduced-motion: reduce)");
function motionReport() {
  byId("motion-report").textContent = motion.matches
    ? "Reduced motion requested"
    : "No motion preference";
}
motion.onchange = motionReport;
motionReport();
const keyboard = byId("keyboard-studio");
keyboard.addEventListener("focusin", (event) => {
  byId("focus-report").value =
    `Focus: ${event.target.labels?.[0]?.textContent ?? event.target.textContent}`;
});
keyboard.addEventListener("focusout", () => {
  byId("focus-report").value = "Outside the instrument";
});

byId("copy-kit").onclick = async () => {
  const code = byId("kit-code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    byId("copy-result").textContent = "Snippet copied.";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    byId("copy-result").textContent = "Copy the selected snippet.";
  }
};
