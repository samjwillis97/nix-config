// WCAG relative luminance for the opaque, six-digit sRGB inks in colours.css.
export const normalTextAA = 4.5;
function luminance(hex) {
  const [r, g, b] = hex.match(/[a-f\d]{2}/gi).map((value) => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(ink, stock) {
  const a = luminance(ink);
  const b = luminance(stock);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
