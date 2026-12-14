// Keep the working specimen independent of the reusable control styles.
(() => {
  const chapter = document.querySelector("#controls");
  const form = document.querySelector("#gear-settings");
  const { part, teeth, rotation, guides } = form.elements;
  const label = document.querySelector("#gear-label");
  const title = label.querySelector("#part-title");
  const rotor = label.querySelector("#rotor");
  const outline = label.querySelector("#gear-outline");
  const status = document.querySelector("#print-status");
  const readout = document.querySelector("#rotation-readout");
  const turn = Math.PI * 2;
  const tip = 112;
  const root = 92;
  const ports = 6;
  const portRadius = 15;
  const portOrbit = 58;
  const titleWidth = 235;
  const titleSize = 35;
  const svgType = "image/svg+xml";

  // Draw a schematic tooth profile and punch out the six lightening holes.
  function gear(count) {
    const profile = [
      [-0.5, root],
      [-0.32, root],
      [-0.18, tip],
      [0.18, tip],
      [0.32, root],
    ];
    const point = (angle, radius) => [
      (Math.sin(angle) * radius).toFixed(2),
      (-Math.cos(angle) * radius).toFixed(2),
    ];
    const segments = [];
    for (let tooth = 0; tooth < count; tooth++) {
      for (const [offset, radius] of profile) {
        segments.push(point((turn * (tooth + offset)) / count, radius));
      }
    }
    let path = `M${segments.join("L")}Z`;
    for (let index = 0; index < ports; index++) {
      const centre = point((turn * index) / ports, portOrbit);
      const arc = `a${portRadius} ${portRadius} 0 1 0`;
      path += `M${centre}m-${portRadius} 0${arc} ${2 * portRadius} 0${arc} -${2 * portRadius} 0Z`;
    }
    return path;
  }

  function fitName() {
    title.setAttribute("font-size", titleSize);
    const width = title.getComputedTextLength();
    if (width > titleWidth) {
      title.setAttribute("font-size", (titleSize * titleWidth) / width);
    }
  }

  function render() {
    const name = part.value.trim();
    const degrees = `${rotation.value}°`;
    const invalid = !name;
    form.querySelector("[type=submit]").disabled = invalid;
    document.querySelector("#part-error").hidden = !invalid;
    part.setAttribute("aria-invalid", String(invalid));
    status.textContent = "";
    title.textContent = name || "Unnamed";
    fitName();

    // Rotation changes the index mark without rebuilding the tooth profile.
    if (outline.dataset.count !== teeth.value) {
      outline.setAttribute("d", gear(Number(teeth.value)));
      outline.dataset.count = teeth.value;
    }
    rotor.setAttribute("transform", `rotate(${rotation.value})`);
    label
      .querySelector("#guide-lines")
      .setAttribute("visibility", guides.checked ? "visible" : "hidden");
    label.querySelector("#tooth-value").textContent = teeth.value;
    label.querySelector("#angle-value").textContent = degrees;
    label.querySelector("#gear-title").textContent =
      `${title.textContent}, ${teeth.value} teeth, rotated ${degrees}`;
    readout.value = degrees;
    const unit = Math.abs(rotation.valueAsNumber) === 1 ? "degree" : "degrees";
    rotation.setAttribute("aria-valuetext", `${rotation.value} ${unit}`);
  }

  // Resolve the active finish in the SVG so the download works outside the manual.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const copy = label.cloneNode(true);
    const stock = getComputedStyle(document.body);
    for (const element of [copy, ...copy.querySelectorAll("[fill],[stroke]")]) {
      for (const attr of ["fill", "stroke"]) {
        const token = element.getAttribute(attr)?.match(/^var\((--[\w-]+)\)$/);
        if (token) {
          element.setAttribute(attr, stock.getPropertyValue(token[1]).trim());
        }
      }
    }
    // Keep the name within the printed column even with fallback fonts.
    const exportedTitle = copy.querySelector("#part-title");
    exportedTitle.setAttribute("textLength", title.getComputedTextLength());
    exportedTitle.setAttribute("lengthAdjust", "spacingAndGlyphs");
    const svg = new XMLSerializer().serializeToString(copy);
    const url = URL.createObjectURL(new Blob([svg], { type: svgType }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${part.value.trim().replace(/[^\p{L}\p{N}]+/gu, "-")}-${teeth.value}T.svg`;
    link.click();
    requestAnimationFrame(() => URL.revokeObjectURL(url));
    status.textContent = `Download started: ${link.download}`;
  });

  // Compare control and display depth independently of the printed artwork.
  const displays = chapter.querySelectorAll(".print-bed,#rotation-readout");
  function applyDepth(radio) {
    if (radio.name === "relief") {
      chapter.dataset.relief = radio.value;
      return;
    }
    for (const display of displays) {
      display.classList.toggle("sh-inset", radio.value === "inset");
    }
  }
  for (const radio of chapter.querySelectorAll(".relief-options input")) {
    if (params.get(radio.name) === radio.value) {
      radio.checked = true;
    }
    if (radio.checked) {
      applyDepth(radio);
    }
    radio.onchange = () => {
      applyDepth(radio);
      params.set(radio.name, radio.value);
      remember();
    };
  }
  form.oninput = render;
  form.onreset = () => queueMicrotask(render);
  new ResizeObserver(fitName).observe(label);
  document.fonts.ready.then(fitName);
  render();
})();
