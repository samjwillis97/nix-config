import { mountainSurface, screen } from "../halftone.js?v=3";

export const orbit = {
  name: "Orbit",
  label: "Moving light",
  duration: 3200,
  description:
    "The sun crosses the ridge. Compare the same valley at dawn and dusk as the light shifts from left to right.",
  markup:
    '<svg viewBox="0 0 800 450" role="img" aria-label="Sun crossing a shaded mountain range"></svg>',
  setup(svg, { dark = false, guides = true } = {}) {
    // Both exposures share a skyline. Fade the upper print over the lower one.
    const exposure = (side) => {
      const { mask, sample } = mountainSurface(800, 450, 0, side, dark);
      return mask + screen(800, 450, sample, dark);
    };
    svg.innerHTML = `<circle r="62" fill="var(--sun)"/>
      ${exposure(-1)}<g class="evening">${exposure(1)}</g>
      ${guides ? '<path class="axes" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="12 6 2 6"/>' : ""}`;
    const sun = svg.querySelector("circle");
    const axes = svg.querySelector(".axes");
    const evening = svg.querySelector(".evening");
    return (progress) => {
      const t = progress * progress * (3 - 2 * progress);
      const x = 105 + 590 * t;
      const y = 139 - 69 * Math.sin(Math.PI * t);
      sun.setAttribute("transform", `translate(${x} ${y})`);
      axes?.setAttribute("d", `M0 ${y}H800M${x} 0V450`);
      evening.style.opacity = t;
    };
  },
};
