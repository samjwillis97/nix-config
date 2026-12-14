export const tide = {
  name: "Tide",
  label: "Travelling pulse",
  duration: 2300,
  description:
    "A single pulse travels through 29 lines. The centre trace moves first and the outer curves follow.",
  markup:
    '<canvas width="1600" height="900" role="img" aria-label="A wave travelling across a ribbon"></canvas>',
  setup(canvas, { guides = true } = {}) {
    const ctx = canvas.getContext("2d");
    const palette = getComputedStyle(canvas);
    const ink = palette.getPropertyValue("--ink");
    const coral = palette.getPropertyValue("--sun");
    const count = 29;
    const middle = (count - 1) / 2;
    const samples = 200;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    return (progress) => {
      ctx.clearRect(0, 0, 800, 450);
      if (guides) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([12, 6, 2, 6]);
        ctx.stroke(new Path2D("M22 225H778M400 24V426"));
        ctx.setLineDash([]);
      }
      // Draw the centre trace last to keep the signal visible at crossings.
      for (let i = 0; i <= count; i++) {
        if (i === middle) {
          continue;
        }
        const offset = i === count ? 0 : (i - middle) / middle;
        ctx.strokeStyle = offset ? ink : coral;
        ctx.lineWidth = offset ? 2 : 5;
        ctx.beginPath();
        for (let j = 0; j <= samples; j++) {
          const t = j / samples;
          const distance = t + 0.44 - progress * 2 + Math.abs(offset) * 0.12;
          const pulse = Math.exp(-32 * distance ** 2);
          const phase = Math.PI * 3.4 * t + 1.2 * (1 + offset) + pulse * 2.5;
          const amplitude = 24 + 154 * Math.sin(Math.PI * t);
          ctx.lineTo(44 + t * 712, 225 + amplitude * Math.sin(phase));
        }
        ctx.stroke();
      }
    };
  },
};
