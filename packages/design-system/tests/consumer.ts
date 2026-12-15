// Exercise the installed modules as a strict TypeScript consumer.
import { drawPlate } from "../foundations/graphics.js";
import { mountainSurface, screen } from "../foundations/halftone.js";
import "../components/plate-studio.js";

const plate: string = drawPlate("terrain", "dots", 0, true, { light: "left" });
const dots: string = screen(
  800,
  450,
  (x, y) => (x < y ? x / 800 : null),
  false,
);
const studio = document.createElement("sh-plate-studio");
studio.render();

// Custom subjects belong in screen(), not the fixed plate vocabulary.
// @ts-expect-error Unsupported plate subject
drawPlate("orbit", "dots", 0, true);
// @ts-expect-error Samplers return numeric coverage or null
screen(800, 450, () => "ink", false);
// @ts-expect-error Mountain side is a direction, not an offset
mountainSurface(800, 450, 0, 0, false);
