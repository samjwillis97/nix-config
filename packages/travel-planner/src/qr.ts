// Pure zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–10).
// Produces a boolean module matrix or a compact single-<path> SVG for offline tickets and PNRs.

export interface QrMatrix {
  readonly size: number;
  readonly modules: readonly boolean[];
}

export interface QrSvgOptions {
  readonly sizePx?: number;
  readonly marginModules?: number;
  readonly fg?: string;
  readonly bg?: string;
}

interface QrVersionSpec {
  readonly version: number;
  readonly size: number;
  readonly dataCodewords: number;
  readonly ecPerBlock: number;
  readonly group1Blocks: number;
  readonly group1DataCodewords: number;
  readonly group2Blocks: number;
  readonly group2DataCodewords: number;
  readonly alignmentCenters: readonly number[];
  readonly maxBytes: number;
}

// ISO/IEC 18004 Table 9 & Table E.1 for Error Correction Level M (Versions 1–10).
const VERSION_SPECS: readonly QrVersionSpec[] = [
  {
    version: 1,
    size: 21,
    dataCodewords: 16,
    ecPerBlock: 10,
    group1Blocks: 1,
    group1DataCodewords: 16,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [],
    maxBytes: 14,
  },
  {
    version: 2,
    size: 25,
    dataCodewords: 28,
    ecPerBlock: 16,
    group1Blocks: 1,
    group1DataCodewords: 28,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 18],
    maxBytes: 26,
  },
  {
    version: 3,
    size: 29,
    dataCodewords: 44,
    ecPerBlock: 26,
    group1Blocks: 1,
    group1DataCodewords: 44,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22],
    maxBytes: 42,
  },
  {
    version: 4,
    size: 33,
    dataCodewords: 64,
    ecPerBlock: 18,
    group1Blocks: 2,
    group1DataCodewords: 32,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 26],
    maxBytes: 62,
  },
  {
    version: 5,
    size: 37,
    dataCodewords: 86,
    ecPerBlock: 24,
    group1Blocks: 2,
    group1DataCodewords: 43,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 30],
    maxBytes: 84,
  },
  {
    version: 6,
    size: 41,
    dataCodewords: 108,
    ecPerBlock: 16,
    group1Blocks: 4,
    group1DataCodewords: 27,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 34],
    maxBytes: 106,
  },
  {
    version: 7,
    size: 45,
    dataCodewords: 124,
    ecPerBlock: 18,
    group1Blocks: 4,
    group1DataCodewords: 31,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22, 38],
    maxBytes: 122,
  },
  {
    version: 8,
    size: 49,
    dataCodewords: 154,
    ecPerBlock: 22,
    group1Blocks: 2,
    group1DataCodewords: 38,
    group2Blocks: 2,
    group2DataCodewords: 39,
    alignmentCenters: [6, 24, 42],
    maxBytes: 152,
  },
  {
    version: 9,
    size: 53,
    dataCodewords: 182,
    ecPerBlock: 22,
    group1Blocks: 3,
    group1DataCodewords: 36,
    group2Blocks: 2,
    group2DataCodewords: 37,
    alignmentCenters: [6, 26, 46],
    maxBytes: 180,
  },
  {
    version: 10,
    size: 57,
    dataCodewords: 216,
    ecPerBlock: 26,
    group1Blocks: 4,
    group1DataCodewords: 43,
    group2Blocks: 1,
    group2DataCodewords: 44,
    alignmentCenters: [6, 28, 50],
    maxBytes: 213,
  },
];

// ECC Level M format indicator bits (ISO/IEC 18004 Table 12: L=01, M=00, Q=11, H=10).
const ECC_LEVEL_M_BITS = 0b00;
const BYTE_MODE_INDICATOR = 0b0100;
const FORMAT_BCH_POLY = 0x537;
const FORMAT_MASK = 0x5412;
const VERSION_BCH_POLY = 0x1f25;
const GF_POLY = 0x11d;

// Precompute GF(256) exp/log tables using primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if ((value & 0x100) !== 0) {
      value ^= GF_POLY;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

// Compute the Reed-Solomon generator polynomial of degree ecCount over GF(256).
function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

// Compute Reed-Solomon error-correction codewords for a data block.
export function computeReedSolomonEcc(data: readonly number[], ecCount: number): number[] {
  const generator = rsGeneratorPoly(ecCount);
  const remainder = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        remainder[j] ^= gfMul(generator[j + 1], factor);
      }
    }
  }
  return Array.from(remainder);
}

// Compute BCH(15,5) format info with ISO/IEC 18004 XOR mask 0x5412.
export function computeFormatBits(maskId: number): number {
  const data = (ECC_LEVEL_M_BITS << 3) | (maskId & 0x7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= FORMAT_BCH_POLY << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ FORMAT_MASK;
}

// Compute BCH(18,6) version info for QR Versions 7–40.
export function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= VERSION_BCH_POLY << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function appendBits(target: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i -= 1) {
    target.push((value >>> i) & 1);
  }
}

function selectVersion(byteLength: number): QrVersionSpec | null {
  if (byteLength <= 0) {
    return null;
  }
  for (const spec of VERSION_SPECS) {
    if (byteLength <= spec.maxBytes) {
      return spec;
    }
  }
  return null;
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  const countBits = spec.version >= 10 ? 16 : 8;
  appendBits(bits, BYTE_MODE_INDICATOR, 4);
  appendBits(bits, bytes.length, countBits);
  for (let i = 0; i < bytes.length; i += 1) {
    appendBits(bits, bytes[i], 8);
  }

  const totalDataBits = spec.dataCodewords * 8;
  const terminatorBits = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminatorBits; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    codewords.push(byte);
  }

  let padIndex = 0;
  while (codewords.length < spec.dataCodewords) {
    codewords.push(padIndex % 2 === 0 ? 0xec : 0x11);
    padIndex += 1;
  }
  return codewords;
}

function buildInterleavedBits(dataCodewords: number[], spec: QrVersionSpec): number[] {
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = dataCodewords.slice(offset, offset + spec.group1DataCodewords);
    offset += spec.group1DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(computeReedSolomonEcc(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = dataCodewords.slice(offset, offset + spec.group2DataCodewords);
    offset += spec.group2DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(computeReedSolomonEcc(block, spec.ecPerBlock));
  }

  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  const interleaved: number[] = [];
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        interleaved.push(block[col]);
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const block of ecBlocks) {
      interleaved.push(block[col]);
    }
  }

  const bitStream: number[] = [];
  for (const byte of interleaved) {
    appendBits(bitStream, byte, 8);
  }
  return bitStream;
}

function createBaseMatrix(spec: QrVersionSpec): {
  modules: boolean[];
  isFunction: boolean[];
} {
  const size = spec.size;
  const modules = Array.from({ length: size * size }, () => false);
  const isFunction = Array.from({ length: size * size }, () => false);

  const setFunction = (row: number, col: number, dark: boolean): void => {
    if (row < 0 || col < 0 || row >= size || col >= size) {
      return;
    }
    const idx = row * size + col;
    modules[idx] = dark;
    isFunction[idx] = true;
  };

  const drawFinder = (top: number, left: number): void => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) {
          continue;
        }
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunction(r, c, inOuter && (isBorder || isCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns along row 6 and column 6 between the finder separators.
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunction(6, i, dark);
    setFunction(i, 6, dark);
  }

  // Alignment patterns (5×5), skipping the three corners occupied by finders.
  const centers = spec.alignmentCenters;
  for (const cr of centers) {
    for (const cc of centers) {
      if (
        (cr === 6 && cc === 6) ||
        (cr === 6 && cc === size - 7) ||
        (cr === size - 7 && cc === 6)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunction(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve both format-info strips and place the fixed dark module.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunction(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunction(size - 1 - i, 8, false);
  }
  setFunction(size - 8, 8, true);

  // Version info blocks (3×6 and 6×3) for Versions 7–10.
  if (spec.version >= 7) {
    const versionBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  return { modules, isFunction };
}

function drawFormatInfo(modules: boolean[], size: number, maskId: number): void {
  const bits = computeFormatBits(maskId);
  const bit = (pos: number): boolean => ((bits >>> pos) & 1) === 1;

  // Copy 1 around top-left finder (MSB b14 at (8,0), LSB b0 at (0,8)).
  for (let i = 0; i <= 5; i += 1) {
    modules[8 * size + i] = bit(14 - i);
  }
  modules[8 * size + 7] = bit(8);
  modules[8 * size + 8] = bit(7);
  modules[7 * size + 8] = bit(6);
  for (let i = 0; i <= 5; i += 1) {
    modules[(5 - i) * size + 8] = bit(5 - i);
  }

  // Copy 2 along bottom-left column (b14..b8) and top-right row (b7..b0).
  for (let i = 0; i < 7; i += 1) {
    modules[(size - 1 - i) * size + 8] = bit(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8 * size + (size - 8 + i)] = bit(7 - i);
  }
}

function placeDataBits(
  modules: boolean[],
  isFunction: boolean[],
  size: number,
  dataBits: readonly number[],
): void {
  let bitIndex = 0;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const col = rightCol - offset;
        const idx = row * size + col;
        if (isFunction[idx]) {
          continue;
        }
        modules[idx] = bitIndex < dataBits.length && dataBits[bitIndex] === 1;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
}

function shouldFlipMask(maskId: number, row: number, col: number): boolean {
  switch (maskId) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(
  base: readonly boolean[],
  isFunction: readonly boolean[],
  size: number,
  maskId: number,
): boolean[] {
  const result = base.slice();
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const idx = row * size + col;
      if (!isFunction[idx] && shouldFlipMask(maskId, row, col)) {
        result[idx] = !result[idx];
      }
    }
  }
  drawFormatInfo(result, size, maskId);
  return result;
}

// ISO/IEC 18004 Section 7.8.3 penalty score (N1 + N2 + N3 + N4).
function computePenalty(modules: readonly boolean[], size: number): number {
  let penalty = 0;

  // N1: runs of 5+ same-colored modules in rows and columns.
  for (let a = 0; a < size; a += 1) {
    let rowRunColor = modules[a * size];
    let rowRunLen = 1;
    let colRunColor = modules[a];
    let colRunLen = 1;

    for (let b = 1; b < size; b += 1) {
      const rowVal = modules[a * size + b];
      if (rowVal === rowRunColor) {
        rowRunLen += 1;
      } else {
        if (rowRunLen >= 5) {
          penalty += 3 + (rowRunLen - 5);
        }
        rowRunColor = rowVal;
        rowRunLen = 1;
      }

      const colVal = modules[b * size + a];
      if (colVal === colRunColor) {
        colRunLen += 1;
      } else {
        if (colRunLen >= 5) {
          penalty += 3 + (colRunLen - 5);
        }
        colRunColor = colVal;
        colRunLen = 1;
      }
    }

    if (rowRunLen >= 5) {
      penalty += 3 + (rowRunLen - 5);
    }
    if (colRunLen >= 5) {
      penalty += 3 + (colRunLen - 5);
    }
  }

  // N2: 2×2 blocks of identical color.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const val = modules[r * size + c];
      if (
        val === modules[r * size + c + 1] &&
        val === modules[(r + 1) * size + c] &&
        val === modules[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // N3: finder-like 1:1:3:1:1 ratio with 4 light modules on either side.
  const hasFinderRatio = (get: (i: number) => boolean, start: number): boolean => {
    const a =
      get(start) &&
      !get(start + 1) &&
      get(start + 2) &&
      get(start + 3) &&
      get(start + 4) &&
      !get(start + 5) &&
      get(start + 6) &&
      !get(start + 7) &&
      !get(start + 8) &&
      !get(start + 9) &&
      !get(start + 10);
    const b =
      !get(start) &&
      !get(start + 1) &&
      !get(start + 2) &&
      !get(start + 3) &&
      get(start + 4) &&
      !get(start + 5) &&
      get(start + 6) &&
      get(start + 7) &&
      get(start + 8) &&
      !get(start + 9) &&
      get(start + 10);
    return a || b;
  };

  for (let a = 0; a < size; a += 1) {
    const getRow = (i: number): boolean => modules[a * size + i];
    const getCol = (i: number): boolean => modules[i * size + a];
    for (let start = 0; start <= size - 11; start += 1) {
      if (hasFinderRatio(getRow, start)) {
        penalty += 40;
      }
      if (hasFinderRatio(getCol, start)) {
        penalty += 40;
      }
    }
  }

  // N4: dark module balance around 50%.
  let darkCount = 0;
  for (let i = 0; i < modules.length; i += 1) {
    if (modules[i]) {
      darkCount += 1;
    }
  }
  const total = modules.length;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Encode UTF-8 text into a QR matrix (ECC Level M, Versions 1–10).
// Returns null if text is empty or exceeds Version 10 capacity (213 UTF-8 bytes).
export function encodeQrMatrix(text: string): QrMatrix | null {
  if (typeof text !== "string" || text.length === 0) {
    return null;
  }
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  if (!spec) {
    return null;
  }

  const dataCodewords = encodeDataCodewords(bytes, spec);
  const interleavedBits = buildInterleavedBits(dataCodewords, spec);
  const { modules, isFunction } = createBaseMatrix(spec);
  placeDataBits(modules, isFunction, spec.size, interleavedBits);

  let bestMask = 0;
  let bestModules = applyMask(modules, isFunction, spec.size, 0);
  let bestPenalty = computePenalty(bestModules, spec.size);

  for (let maskId = 1; maskId < 8; maskId += 1) {
    const candidate = applyMask(modules, isFunction, spec.size, maskId);
    const penalty = computePenalty(candidate, spec.size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = maskId;
      bestModules = candidate;
    }
  }

  // Keep bestMask referenced cleanly for debugging clarity if ever inspected.
  void bestMask;
  return { size: spec.size, modules: bestModules };
}

// Render UTF-8 text as a crisp single-<path> SVG QR code with a quiet-zone margin.
// Returns null if text is empty or exceeds Version 10 capacity.
export function renderQrSvg(text: string, options?: QrSvgOptions): string | null {
  const matrix = encodeQrMatrix(text);
  if (!matrix) {
    return null;
  }

  const rawSize = options?.sizePx;
  const sizePx =
    typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 192;
  const rawMargin = options?.marginModules;
  const margin =
    typeof rawMargin === "number" && Number.isInteger(rawMargin) && rawMargin >= 0 ? rawMargin : 4;
  const fg = options?.fg ?? "#111111";
  const bg = options?.bg ?? "#ffffff";

  const total = matrix.size + margin * 2;
  const segments: string[] = [];

  for (let row = 0; row < matrix.size; row += 1) {
    let col = 0;
    while (col < matrix.size) {
      if (!matrix.modules[row * matrix.size + col]) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < matrix.size && matrix.modules[row * matrix.size + col]) {
        col += 1;
      }
      const width = col - start;
      segments.push(`M${start + margin} ${row + margin}h${width}v1h-${width}z`);
    }
  }

  const path = segments.join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" role="img" aria-label="QR code" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${escapeXmlAttr(bg)}"/><path d="${path}" fill="${escapeXmlAttr(fg)}"/></svg>`;
}
