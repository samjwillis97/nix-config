import { drawPlate } from "../graphics.js?v=5";

export const index = {
  name: "Index",
  label: "24 : 16 drive",
  duration: 1680,
  description:
    "Four clicks advance the large gear by 60°. Watch the notch in the coral hub settle after each click.",
  markup:
    '<svg viewBox="0 0 800 450" role="img" aria-label="Meshing gears with fixed pitch circles"></svg>',
  setup(svg, { guides = true } = {}) {
    svg.innerHTML = drawPlate("gears", "line", 0, guides);
    const [driver, follower] = svg.querySelectorAll('g[transform^="rotate"]');
    // Keep pitch circles registered to the drawing, independent of tooth angle.
    for (const wheel of [driver, follower]) {
      if (guides) {
        wheel.after(wheel.querySelector("[stroke-dasharray]"));
      }
    }
    const clicks = 4;
    const tooth = 360 / 24;
    const ratio = 24 / 16;
    const dwell = 0.34;
    return (progress) => {
      const position = progress * clicks;
      const t = Math.min(1, (position % 1) / (1 - dwell));
      const detent = 1 - (1 - t) ** 3 * Math.cos(Math.PI * t);
      const angle = tooth * (Math.floor(position) + detent);
      driver.setAttribute("transform", `rotate(${angle})`);
      follower.setAttribute("transform", `rotate(${180 / 16 - angle * ratio})`);
    };
  },
};
