import { drawPlate } from "./foundations/graphics.js?v=5";

const bench = document.querySelector("#graphics-settings");
const plate = document.querySelector("#illustration");
const { subject, method, phase, guides, light } = bench.elements;
const methods = { line: "Line", dots: "Dot matrix", solid: "Solid" };
const studiesBySubject = {
  gears: {
    method: "dots",
    number: "04a",
    name: "Gear pair",
    control: "Driver angle",
    heading: "Show the mechanism.",
    description:
      "The 24-tooth wheel drives the 16-tooth wheel. Turn the driver 90° and the smaller wheel turns 135° the other way. The coral hub identifies the input.",
  },
  terrain: {
    method: "dots",
    number: "04b",
    name: "Mountain relief",
    control: "Landscape phase",
    heading: "Print depth with dots.",
    description:
      "Move the sun from left to right to see the slopes catch the light. Distant peaks fade into the paper. Choose Flat to compare the original four screens.",
  },
  wave: {
    method: "line",
    number: "04c",
    name: "Wave ribbon",
    control: "Wave phase",
    heading: "Repeat a single line.",
    description:
      "The line print offsets 29 curves to form a ribbon. The coral trace follows the middle curve. The dashed axes mark the centre as the wave shifts.",
  },
};

// Keep comparisons local to each subject until Reset.
const treatments = new Map();
function restoreTreatment() {
  const saved = treatments.get(subject.value);
  method.value = saved?.method ?? studiesBySubject[subject.value].method;
  light.value = saved?.light ?? "right";
}

// Read only recognised options. The drawing is generated from bounded controls.
for (const radio of bench.querySelectorAll("input[type=radio]")) {
  if (params.get(radio.name) === radio.value) {
    radio.checked = true;
  }
}
if (!Object.hasOwn(methods, params.get("method"))) {
  method.value = studiesBySubject[subject.value].method;
}
if (params.has("phase")) {
  phase.value = params.get("phase");
}
guides.checked = params.get("guides") !== "off";

function printPlate() {
  const study = studiesBySubject[subject.value];
  const degrees = `${phase.value}°`;
  const methodName = methods[method.value];
  const dots = method.value === "dots";
  document.querySelector("#print-light").hidden = !dots;
  document.querySelector("#plate-number").textContent =
    `Fig. ${study.number} / ${study.name}`;
  document.querySelector("#plate-inks").textContent = dots
    ? `${methodName} / ${light.value}`
    : methodName;
  document.querySelector("#plate-heading").textContent = study.heading;
  document.querySelector("#plate-description").textContent = study.description;
  document.querySelector("#phase-name").textContent = study.control;
  document.querySelector("#phase-value").value = degrees;
  phase.setAttribute("aria-valuetext", degrees);
  plate.innerHTML =
    `<title id="print-title">${study.name}, ${methodName}, ${study.control} ${degrees}</title>` +
    drawPlate(
      subject.value,
      method.value,
      phase.valueAsNumber,
      guides.checked,
      {
        light: light.value,
        dark: document.body.classList.contains("dark"),
      },
    );
}

function rememberPlate() {
  params.set("subject", subject.value);
  params.set("method", method.value);
  params.set("light", light.value);
  params.set("phase", phase.value);
  params.set("guides", guides.checked ? "on" : "off");
  remember();
}

// Coalesce slider events and render only the latest position per frame.
let pendingPrint;
function refreshPrint() {
  cancelAnimationFrame(pendingPrint);
  pendingPrint = undefined;
  if (!bench.closest("section").hidden) {
    printPlate();
  }
}
bench.oninput = (event) => {
  if (event.target.name === "subject") {
    restoreTreatment();
  }
  if (event.target === phase) {
    pendingPrint ??= requestAnimationFrame(refreshPrint);
    return;
  }
  refreshPrint();
};
bench.onchange = () => {
  treatments.set(subject.value, { method: method.value, light: light.value });
  rememberPlate();
};
// Preserve the initial treatment when returning to a bookmarked subject.
treatments.set(subject.value, { method: method.value, light: light.value });
bench.onreset = () =>
  queueMicrotask(() => {
    treatments.clear();
    restoreTreatment();
    refreshPrint();
    rememberPlate();
  });
bench.onsubmit = (event) => {
  event.preventDefault();
  if (pendingPrint) {
    refreshPrint();
  }
  // Bake the three colour tokens into the standalone vector file.
  const palette = getComputedStyle(document.body);
  const copy = plate.cloneNode(true);
  copy.setAttribute("width", plate.viewBox.baseVal.width);
  copy.setAttribute("height", plate.viewBox.baseVal.height);
  const source = new XMLSerializer()
    .serializeToString(copy)
    .replace(/var\((--(?:ink|paper|sun))\)/g, (_, key) =>
      palette.getPropertyValue(key).trim(),
    );
  const url = URL.createObjectURL(
    new Blob([source], { type: "image/svg+xml" }),
  );
  const link = document.createElement("a");
  link.href = url;
  const treatment =
    method.value === "dots" ? `dots-${light.value}` : method.value;
  link.download = `design-system-${subject.value}-${treatment}-${phase.value}.svg`;
  link.click();
  requestAnimationFrame(() => URL.revokeObjectURL(url));
};
// Reverse the ink density when switching between paper and dark stock.
new MutationObserver(refreshPrint).observe(document.body, {
  attributes: true,
  attributeFilter: ["class"],
});
window.addEventListener("hashchange", refreshPrint);
refreshPrint();
