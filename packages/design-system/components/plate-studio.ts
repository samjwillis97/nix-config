import { drawPlate } from "../foundations/graphics.js";
import type { Subject } from "../foundations/graphics.js";

declare global {
  interface HTMLElementTagNameMap {
    "sh-plate-studio": PlateStudio;
  }
}

const subjects: Record<Subject, string> = {
  gears: "Gears",
  terrain: "Terrain",
  wave: "Wave",
};
const tag = "sh-plate-studio";
let instance = 0;

// Each instance owns a radio group; native controls provide keyboard handling.
class PlateStudio extends HTMLElement {
  #group = `sh-art-${++instance}`;
  #observer = new MutationObserver(() => this.render());

  connectedCallback() {
    if (!this.querySelector(".sh-studio-body")) {
      const keys = Object.entries(subjects).map(
        ([id, label]) => `
        <label><input type="radio" name="${this.#group}" value="${id}" ${id === "gears" ? "checked" : ""}><span>${label}</span></label>`,
      );
      this.innerHTML = `<div class="sh-studio-body">
        <div class="sh-studio-art sh-inset">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" role="img"></svg>
        </div>
        <div class="sh-studio-keys">
          <fieldset class="sh-segments"><legend>Drawing</legend>${keys.join("")}</fieldset>
          <label class="sh-switch"><input type="checkbox" role="switch" checked><span>Construction lines</span></label>
          <button type="button" class="sh-button sh-primary">Download SVG</button>
        </div>
      </div>`;
      this.addEventListener("change", () => this.render());
      this.querySelector("button")!.onclick = () => this.download();
    }
    this.#observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-finish"],
    });
    this.render();
  }

  disconnectedCallback() {
    this.#observer.disconnect();
  }

  get subject(): Subject {
    return this.querySelector<HTMLInputElement>("input[type=radio]:checked")!
      .value as Subject;
  }

  render(): void {
    const svg = this.querySelector("svg")!;
    const guides = this.querySelector<HTMLInputElement>(
      "input[type=checkbox]",
    )!.checked;
    const method = this.subject === "wave" ? "line" : "dots";
    const dark =
      this.closest<HTMLElement>("[data-finish]")?.dataset.finish === "dark";
    const title = `${subjects[this.subject]} ${guides ? "with" : "without"} construction lines`;
    svg.setAttribute("aria-label", title);
    svg.innerHTML =
      `<title>${title}</title>` +
      drawPlate(this.subject, method, 0, guides, { dark });
  }

  download(): void {
    const svg = this.querySelector("svg")!.cloneNode(true) as SVGSVGElement;
    const palette = getComputedStyle(this);
    svg.setAttribute("width", svg.viewBox.baseVal.width.toString());
    svg.setAttribute("height", svg.viewBox.baseVal.height.toString());
    const source = new XMLSerializer()
      .serializeToString(svg)
      .replace(/var\((--(?:ink|paper|sun))\)/g, (_match: string, key: string) =>
        palette.getPropertyValue(key).trim(),
      );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([source], { type: "image/svg+xml" }),
    );
    link.download = `design-system-${this.subject}.svg`;
    link.click();
    requestAnimationFrame(() => URL.revokeObjectURL(link.href));
  }
}

if (!customElements.get(tag)) {
  customElements.define(tag, PlateStudio);
}
