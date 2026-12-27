// Unit tests for the offline QR SVG generator and IndexedDB attachment vault.
import test from "node:test";
import assert from "node:assert/strict";
import {
  computeFormatBits,
  computeReedSolomonEcc,
  computeVersionBits,
  encodeQrMatrix,
  renderQrSvg,
  type QrMatrix,
} from "../src/qr.ts";
import {
  decryptBinaryEnvelope,
  deriveRoomId,
  encryptBinaryEnvelope,
  generateShareKey,
} from "../src/syncCrypto.ts";
import {
  ALLOWED_VAULT_MIME_TYPES,
  IndexedDbVaultBackend,
  MAX_VAULT_FILES_PER_ENTRY,
  MAX_VAULT_FILE_BYTES,
  createMemoryVaultBackend,
  deleteTripVaultAttachments,
  deleteVaultAttachment,
  formatVaultBytes,
  getVaultAttachment,
  inferVaultMimeType,
  isPreviewableImageMime,
  listEntryAttachments,
  listTripAttachmentCounts,
  relayHttpOriginFromUrl,
  saveVaultAttachment,
} from "../src/vault.ts";

// ISO/IEC 18004 Level M block layouts & alignment centers for independent round-trip verification.
const TEST_SPECS: Record<
  number,
  {
    version: number;
    ecPerBlock: number;
    g1Blocks: number;
    g1Data: number;
    g2Blocks: number;
    g2Data: number;
    alignmentCenters: number[];
  }
> = {
  21: {
    version: 1,
    ecPerBlock: 10,
    g1Blocks: 1,
    g1Data: 16,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [],
  },
  25: {
    version: 2,
    ecPerBlock: 16,
    g1Blocks: 1,
    g1Data: 28,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 18],
  },
  29: {
    version: 3,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 44,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22],
  },
  33: {
    version: 4,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 32,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 26],
  },
  37: {
    version: 5,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 43,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 30],
  },
  41: {
    version: 6,
    ecPerBlock: 16,
    g1Blocks: 4,
    g1Data: 27,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 34],
  },
  45: {
    version: 7,
    ecPerBlock: 18,
    g1Blocks: 4,
    g1Data: 31,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22, 38],
  },
  49: {
    version: 8,
    ecPerBlock: 22,
    g1Blocks: 2,
    g1Data: 38,
    g2Blocks: 2,
    g2Data: 39,
    alignmentCenters: [6, 24, 42],
  },
  53: {
    version: 9,
    ecPerBlock: 22,
    g1Blocks: 3,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignmentCenters: [6, 26, 46],
  },
  57: {
    version: 10,
    ecPerBlock: 26,
    g1Blocks: 4,
    g1Data: 43,
    g2Blocks: 1,
    g2Data: 44,
    alignmentCenters: [6, 28, 50],
  },
};

function moduleAt(matrix: QrMatrix, row: number, col: number): boolean {
  return matrix.modules[row * matrix.size + col];
}

function assertFinderPattern(matrix: QrMatrix, top: number, left: number): void {
  for (let r = 0; r < 7; r += 1) {
    for (let c = 0; c < 7; c += 1) {
      const border = r === 0 || r === 6 || c === 0 || c === 6;
      const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      assert.equal(
        moduleAt(matrix, top + r, left + c),
        border || center,
        `Finder mismatch at (${top + r}, ${left + c})`,
      );
    }
  }
}

function decodeQrBytePayload(matrix: QrMatrix): { text: string; maskId: number; version: number } {
  const spec = TEST_SPECS[matrix.size];
  assert.ok(spec, `Unexpected QR size ${matrix.size}`);
  const size = matrix.size;

  // Read both copies of format info and assert they match and map to ECC Level M.
  let fmt1 = 0;
  for (let i = 0; i <= 5; i += 1) {
    fmt1 = (fmt1 << 1) | (moduleAt(matrix, 8, i) ? 1 : 0);
  }
  fmt1 = (fmt1 << 1) | (moduleAt(matrix, 8, 7) ? 1 : 0);
  fmt1 = (fmt1 << 1) | (moduleAt(matrix, 8, 8) ? 1 : 0);
  fmt1 = (fmt1 << 1) | (moduleAt(matrix, 7, 8) ? 1 : 0);
  for (let i = 5; i >= 0; i -= 1) {
    fmt1 = (fmt1 << 1) | (moduleAt(matrix, i, 8) ? 1 : 0);
  }

  let fmt2 = 0;
  for (let i = 0; i < 7; i += 1) {
    fmt2 = (fmt2 << 1) | (moduleAt(matrix, size - 1 - i, 8) ? 1 : 0);
  }
  for (let i = 0; i < 8; i += 1) {
    fmt2 = (fmt2 << 1) | (moduleAt(matrix, 8, size - 8 + i) ? 1 : 0);
  }
  assert.equal(fmt1, fmt2, "Format info copies must match");

  const unmaskedFmt = fmt1 ^ 0x5412;
  const formatData = unmaskedFmt >>> 10;
  const ecBits = formatData >>> 3;
  const maskId = formatData & 0x7;
  assert.equal(ecBits, 0b00, "ECC level must be M (00)");
  assert.equal(fmt1, computeFormatBits(maskId));

  // Verify version info blocks match for v7–v10.
  if (spec.version >= 7) {
    let vTopRight = 0;
    let vBottomLeft = 0;
    for (let i = 17; i >= 0; i -= 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      vTopRight = (vTopRight << 1) | (moduleAt(matrix, a, b) ? 1 : 0);
      vBottomLeft = (vBottomLeft << 1) | (moduleAt(matrix, b, a) ? 1 : 0);
    }
    const expectedVersion = computeVersionBits(spec.version);
    assert.equal(vTopRight, expectedVersion);
    assert.equal(vBottomLeft, expectedVersion);
  }

  // Mark function modules identically to the spec layout.
  const isFunc = Array.from({ length: size * size }, () => false);
  const mark = (r: number, c: number): void => {
    if (r >= 0 && c >= 0 && r < size && c < size) {
      isFunc[r * size + c] = true;
    }
  };
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      mark(r, c);
    }
  }
  for (let r = 0; r < 9; r += 1) {
    for (let c = size - 8; c < size; c += 1) {
      mark(r, c);
    }
  }
  for (let r = size - 8; r < size; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      mark(r, c);
    }
  }
  for (let i = 0; i < size; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  for (const cr of spec.alignmentCenters) {
    for (const cc of spec.alignmentCenters) {
      if (
        (cr === 6 && cc === 6) ||
        (cr === 6 && cc === size - 7) ||
        (cr === size - 7 && cc === 6)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          mark(cr + dr, cc + dc);
        }
      }
    }
  }
  if (spec.version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      mark(a, b);
      mark(b, a);
    }
  }

  const maskFlip = (row: number, col: number): boolean => {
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
      default:
        return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
  };

  // Read interleaved codeword bits in zigzag order.
  const bits: number[] = [];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const col = rightCol - offset;
        if (isFunc[row * size + col]) {
          continue;
        }
        const raw = moduleAt(matrix, row, col);
        bits.push((maskFlip(row, col) ? !raw : raw) ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const totalCodewords = Math.floor(bits.length / 8);
  const codewords: number[] = [];
  for (let i = 0; i < totalCodewords; i += 1) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i * 8 + j];
    }
    codewords.push(byte);
  }

  const blockSizes: number[] = [
    ...Array.from({ length: spec.g1Blocks }, () => spec.g1Data),
    ...Array.from({ length: spec.g2Blocks }, () => spec.g2Data),
  ];
  const dataBlocks: number[][] = blockSizes.map(() => []);
  const ecBlocks: number[][] = blockSizes.map(() => []);

  let cursor = 0;
  const maxData = Math.max(...blockSizes);
  for (let col = 0; col < maxData; col += 1) {
    for (let b = 0; b < blockSizes.length; b += 1) {
      if (col < blockSizes[b]) {
        dataBlocks[b].push(codewords[cursor]);
        cursor += 1;
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (let b = 0; b < blockSizes.length; b += 1) {
      ecBlocks[b].push(codewords[cursor]);
      cursor += 1;
    }
  }

  // Every block's recomputed Reed-Solomon ECC must match the embedded ECC bytes exactly.
  for (let b = 0; b < blockSizes.length; b += 1) {
    assert.deepEqual(
      computeReedSolomonEcc(dataBlocks[b], spec.ecPerBlock),
      ecBlocks[b],
      `RS ECC mismatch on v${spec.version} block ${b}`,
    );
  }

  const dataBits: number[] = [];
  for (const byte of dataBlocks.flat()) {
    for (let i = 7; i >= 0; i -= 1) {
      dataBits.push((byte >>> i) & 1);
    }
  }

  const readBits = (start: number, len: number): number => {
    let val = 0;
    for (let i = 0; i < len; i += 1) {
      val = (val << 1) | dataBits[start + i];
    }
    return val;
  };

  assert.equal(readBits(0, 4), 0b0100, "Mode indicator must be Byte mode (0100)");
  const countBits = spec.version >= 10 ? 16 : 8;
  const byteLength = readBits(4, countBits);
  const payload = new Uint8Array(byteLength);
  let pos = 4 + countBits;
  for (let i = 0; i < byteLength; i += 1) {
    payload[i] = readBits(pos, 8);
    pos += 8;
  }

  return {
    text: new TextDecoder().decode(payload),
    maskId,
    version: spec.version,
  };
}

test("Reed-Solomon ECC matches ISO/IEC 18004 Version 1-M HELLO WORLD test vector", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  const expectedEcc = [196, 35, 39, 119, 235, 215, 231, 226, 93, 23];
  assert.deepEqual(computeReedSolomonEcc(data, 10), expectedEcc);
});

test("BCH format and version info match ISO/IEC 18004 tables", () => {
  const expectedFormatM = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
  for (let mask = 0; mask < 8; mask += 1) {
    assert.equal(computeFormatBits(mask), expectedFormatM[mask]);
  }
  assert.equal(computeVersionBits(7), 0x07c94);
  assert.equal(computeVersionBits(8), 0x085bc);
  assert.equal(computeVersionBits(9), 0x09a99);
  assert.equal(computeVersionBits(10), 0x0a4d3);
});

test("encodeQrMatrix selects Versions 1–10 and round-trips every version with valid RS ECC", () => {
  const samples: Array<{ version: number; size: number; text: string }> = [
    { version: 1, size: 21, text: "PL882" },
    { version: 2, size: 25, text: "HELLO WORLD 1234567" },
    { version: 3, size: 29, text: "https://waybook.app/t/abc12345" },
    { version: 4, size: 33, text: "A".repeat(62) },
    { version: 5, size: 37, text: "B".repeat(84) },
    { version: 6, size: 41, text: "C".repeat(106) },
    { version: 7, size: 45, text: "D".repeat(122) },
    { version: 8, size: 49, text: "E".repeat(152) },
    { version: 9, size: 53, text: "F".repeat(180) },
    { version: 10, size: 57, text: "G".repeat(213) },
  ];

  for (const sample of samples) {
    const matrix = encodeQrMatrix(sample.text);
    assert.ok(matrix, `Expected matrix for v${sample.version}`);
    assert.equal(matrix.size, sample.size);
    assert.equal(matrix.modules.length, sample.size * sample.size);

    assertFinderPattern(matrix, 0, 0);
    assertFinderPattern(matrix, 0, sample.size - 7);
    assertFinderPattern(matrix, sample.size - 7, 0);

    // Separators around top-left finder must be light.
    for (let i = 0; i <= 7; i += 1) {
      assert.equal(moduleAt(matrix, 7, i), false);
      assert.equal(moduleAt(matrix, i, 7), false);
    }

    // Timing patterns on row 6 and column 6.
    for (let i = 8; i < sample.size - 8; i += 1) {
      assert.equal(moduleAt(matrix, 6, i), i % 2 === 0);
      assert.equal(moduleAt(matrix, i, 6), i % 2 === 0);
    }

    // Dark module at (size - 8, 8).
    assert.equal(moduleAt(matrix, sample.size - 8, 8), true);

    const decoded = decodeQrBytePayload(matrix);
    assert.equal(decoded.version, sample.version);
    assert.equal(decoded.text, sample.text);
  }
});

test("encodeQrMatrix handles UTF-8 text and rejects empty or oversized inputs", () => {
  const utf8Text = "東京駅 → Kyoto · 🎫";
  const matrix = encodeQrMatrix(utf8Text);
  assert.ok(matrix);
  assert.equal(decodeQrBytePayload(matrix).text, utf8Text);

  assert.equal(encodeQrMatrix(""), null);
  assert.equal(encodeQrMatrix("x".repeat(214)), null);
  // 72 emojis = 288 UTF-8 bytes even though JS string length is 144.
  assert.equal(encodeQrMatrix("🎫".repeat(72)), null);
});

test("renderQrSvg outputs a crisp single-path SVG with quiet zone and accessibility", () => {
  const svg = renderQrSvg("PL882");
  assert.ok(svg);
  assert.match(svg, /^<svg /);
  assert.match(svg, /role="img"/);
  assert.match(svg, /viewBox="0 0 29 29"/); // 21 + 4*2 quiet zone
  assert.match(svg, /width="192" height="192"/);
  assert.equal((svg.match(/<path /g) ?? []).length, 1);
  assert.match(svg, /<path d="M4 4h/);

  const custom = renderQrSvg("PL882", {
    sizePx: 240,
    marginModules: 2,
    fg: "#1a2b3c",
    bg: "#fefefe",
  });
  assert.ok(custom);
  assert.match(custom, /viewBox="0 0 25 25"/);
  assert.match(custom, /width="240" height="240"/);
  assert.match(custom, /fill="#1a2b3c"/);
  assert.match(custom, /fill="#fefefe"/);

  const escaped = renderQrSvg("PL882", { fg: '"><script>', bg: "a&b" });
  assert.ok(escaped);
  assert.ok(!escaped.includes("<script>"));
  assert.ok(escaped.includes("&quot;&gt;&lt;script&gt;"));
  assert.ok(escaped.includes("a&amp;b"));

  assert.equal(renderQrSvg(""), null);
  assert.equal(renderQrSvg("z".repeat(250)), null);
});

function makeFile(
  name: string,
  type: string,
  sizeBytes = 128,
): { name: string; type: string; size: number; blob: Blob } {
  const blob = new Blob([new Uint8Array(sizeBytes)], { type });
  return { name, type, size: blob.size, blob };
}

test("vault supports save, list, get, delete, and trip cleanup via memory backend", async () => {
  const backend = createMemoryVaultBackend();
  const a1 = await saveVaultAttachment(
    "trip-1",
    "entry-a",
    makeFile("../../tickets/boarding.pdf", "application/pdf", 512),
    backend,
  );
  assert.equal(a1.tripId, "trip-1");
  assert.equal(a1.entryId, "entry-a");
  assert.equal(a1.name, "boarding.pdf");
  assert.equal(a1.mimeType, "application/pdf");
  assert.equal(a1.sizeBytes, 512);

  const a2 = await saveVaultAttachment(
    "trip-1",
    "entry-a",
    makeFile("hotel.png", "IMAGE/PNG", 256),
    backend,
  );
  assert.equal(a2.mimeType, "image/png");

  const b1 = await saveVaultAttachment(
    "trip-1",
    "entry-b",
    makeFile("museum.webp", "image/webp", 64),
    backend,
  );
  const other = await saveVaultAttachment(
    "trip-2",
    "entry-a",
    makeFile("other.jpg", "image/jpeg", 32),
    backend,
  );

  const entryAList = await listEntryAttachments("trip-1", "entry-a", backend);
  assert.deepEqual(entryAList.map((item) => item.id).sort(), [a1.id, a2.id].sort());
  assert.equal("blob" in entryAList[0], false);

  const counts = await listTripAttachmentCounts("trip-1", backend);
  assert.equal(counts.get("entry-a"), 2);
  assert.equal(counts.get("entry-b"), 1);
  assert.equal(counts.size, 2);

  const fetched = await getVaultAttachment(b1.id, backend);
  assert.ok(fetched);
  assert.equal(fetched.blob.size, 64);

  await deleteVaultAttachment(a1.id, backend);
  assert.equal(await getVaultAttachment(a1.id, backend), null);
  assert.equal((await listEntryAttachments("trip-1", "entry-a", backend)).length, 1);

  await deleteTripVaultAttachments("trip-1", backend);
  assert.equal((await listTripAttachmentCounts("trip-1", backend)).size, 0);
  assert.ok(await getVaultAttachment(other.id, backend));
});

test("vault enforces allowed MIME types, 10 MB cap, and 6 files per entry", async () => {
  const backend = createMemoryVaultBackend();

  for (const mime of ALLOWED_VAULT_MIME_TYPES) {
    const saved = await saveVaultAttachment(
      "trip-mime",
      `entry-${mime}`,
      makeFile("ok.bin", `${mime}; charset=binary`, 16),
      backend,
    );
    assert.equal(saved.mimeType, mime);
  }

  await assert.rejects(
    () => saveVaultAttachment("t", "e", makeFile("bad.svg", "image/svg+xml"), backend),
    /Unsupported file type/i,
  );
  await assert.rejects(
    () => saveVaultAttachment("t", "e", makeFile("bad.html", "text/html"), backend),
    /Unsupported file type/i,
  );
  await assert.rejects(
    () => saveVaultAttachment("t", "e", makeFile("empty.pdf", "application/pdf", 0), backend),
    /empty/i,
  );
  await assert.rejects(
    () =>
      saveVaultAttachment(
        "t",
        "e",
        {
          name: "huge.pdf",
          type: "application/pdf",
          size: MAX_VAULT_FILE_BYTES + 1,
          blob: new Blob([new Uint8Array(10)], { type: "application/pdf" }),
        },
        backend,
      ),
    /10\.0 MB limit/i,
  );
  await assert.rejects(
    () =>
      saveVaultAttachment(
        "t",
        "e",
        {
          name: "lying.pdf",
          type: "application/pdf",
          size: 10,
          blob: new Blob([new Uint8Array(MAX_VAULT_FILE_BYTES + 1)], {
            type: "application/pdf",
          }),
        },
        backend,
      ),
    /10\.0 MB limit/i,
  );

  // Save exactly MAX_VAULT_FILES_PER_ENTRY attachments; the next must fail until one is deleted.
  const ids: string[] = [];
  for (let i = 0; i < MAX_VAULT_FILES_PER_ENTRY; i += 1) {
    const saved = await saveVaultAttachment(
      "trip-cap",
      "entry-cap",
      makeFile(`f${i}.pdf`, "application/pdf", 32),
      backend,
    );
    ids.push(saved.id);
  }
  await assert.rejects(
    () =>
      saveVaultAttachment(
        "trip-cap",
        "entry-cap",
        makeFile("overflow.pdf", "application/pdf", 32),
        backend,
      ),
    /already has 6 attachments/i,
  );

  await deleteVaultAttachment(ids[0], backend);
  const replacement = await saveVaultAttachment(
    "trip-cap",
    "entry-cap",
    makeFile("replacement.pdf", "application/pdf", 32),
    backend,
  );
  assert.equal(replacement.name, "replacement.pdf");
});

test("vault helpers format bytes, classify previewable images, and degrade without indexedDB", async () => {
  assert.equal(formatVaultBytes(0), "0 B");
  assert.equal(formatVaultBytes(-5), "0 B");
  assert.equal(formatVaultBytes(512), "512 B");
  assert.equal(formatVaultBytes(1536), "1.5 KB");
  assert.equal(formatVaultBytes(2 * 1024 * 1024), "2.0 MB");

  assert.equal(isPreviewableImageMime("image/png"), true);
  assert.equal(isPreviewableImageMime("IMAGE/JPEG"), true);
  assert.equal(isPreviewableImageMime("image/webp"), true);
  assert.equal(isPreviewableImageMime("image/gif"), true);
  assert.equal(isPreviewableImageMime("application/pdf"), false);
  assert.equal(isPreviewableImageMime("image/heic"), false);
  assert.equal(isPreviewableImageMime("image/heif"), false);

  // Node environment has no indexedDB global; IndexedDbVaultBackend must degrade gracefully.
  assert.equal(typeof globalThis.indexedDB, "undefined");
  const backend = new IndexedDbVaultBackend();
  assert.equal(await backend.get("missing"), null);
  assert.deepEqual(await backend.listByEntry("t", "e"), []);
  assert.deepEqual(await backend.listByTrip("t"), []);
  await backend.delete("missing");
  await backend.deleteByTrip("t");
  await assert.rejects(
    () => saveVaultAttachment("t", "e", makeFile("ticket.pdf", "application/pdf", 16), backend),
    /unavailable/i,
  );
});

test("inferVaultMimeType detects PDF/PNG/JPEG/WebP/GIF/HEIC magic bytes and falls back to extensions", () => {
  // Magic bytes take priority over misleading filenames.
  assert.equal(
    inferVaultMimeType("file.unknown", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])),
    "application/pdf",
  );
  assert.equal(
    inferVaultMimeType("file.bin", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])),
    "image/png",
  );
  assert.equal(
    inferVaultMimeType("file.bin", new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
    "image/jpeg",
  );
  assert.equal(
    inferVaultMimeType(
      "file.bin",
      new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
    ),
    "image/webp",
  );
  assert.equal(
    inferVaultMimeType("file.bin", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])),
    "image/gif",
  );
  assert.equal(
    inferVaultMimeType(
      "photo.bin",
      new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
    ),
    "image/heic",
  );
  assert.equal(
    inferVaultMimeType(
      "photo.bin",
      new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31]),
    ),
    "image/heif",
  );

  // Extension fallbacks when bytes are absent or unrecognized.
  assert.equal(inferVaultMimeType("boarding.PDF"), "application/pdf");
  assert.equal(inferVaultMimeType("map.png"), "image/png");
  assert.equal(inferVaultMimeType("ticket.jpg"), "image/jpeg");
  assert.equal(inferVaultMimeType("ticket.jpeg"), "image/jpeg");
  assert.equal(inferVaultMimeType("qr.webp"), "image/webp");
  assert.equal(inferVaultMimeType("anim.gif"), "image/gif");
  assert.equal(inferVaultMimeType("shot.heic"), "image/heic");
  assert.equal(inferVaultMimeType("shot.heif"), "image/heif");
  assert.equal(inferVaultMimeType("notes.txt"), undefined);
  assert.equal(inferVaultMimeType("noext"), undefined);

  assert.equal(relayHttpOriginFromUrl("wss://waybook.example/"), "https://waybook.example");
  assert.equal(relayHttpOriginFromUrl("ws://127.0.0.1:8787///"), "http://127.0.0.1:8787");
});

test("saveVaultAttachment preserves explicit id, addedAt, and addedBy", async () => {
  const backend = createMemoryVaultBackend();
  const explicitId = "att-sync-123";
  const explicitTime = "2026-12-27T05:00:00.000Z";
  const saved = await saveVaultAttachment(
    "trip-sync",
    "entry-1",
    {
      id: explicitId,
      addedAt: explicitTime,
      addedBy: "Sam's Claude",
      name: "pass.pdf",
      type: "application/pdf",
      size: 64,
      blob: new Blob([new Uint8Array(64)], { type: "application/pdf" }),
    },
    backend,
  );
  assert.equal(saved.id, explicitId);
  assert.equal(saved.addedAt, explicitTime);
  assert.equal(saved.addedBy, "Sam's Claude");

  const fetched = await getVaultAttachment(explicitId, backend);
  assert.ok(fetched);
  assert.equal(fetched.id, explicitId);
  assert.equal(fetched.addedAt, explicitTime);
  assert.equal(fetched.addedBy, "Sam's Claude");

  // Re-saving the same explicit id updates in place even when entry is at MAX_VAULT_FILES_PER_ENTRY.
  for (let i = 0; i < MAX_VAULT_FILES_PER_ENTRY - 1; i += 1) {
    await saveVaultAttachment(
      "trip-sync",
      "entry-1",
      makeFile(`extra-${i}.pdf`, "application/pdf", 16),
      backend,
    );
  }
  const updated = await saveVaultAttachment(
    "trip-sync",
    "entry-1",
    {
      id: explicitId,
      addedAt: explicitTime,
      addedBy: "Sam's Claude",
      name: "pass-v2.pdf",
      type: "application/pdf",
      size: 80,
      blob: new Blob([new Uint8Array(80)], { type: "application/pdf" }),
    },
    backend,
  );
  assert.equal(updated.id, explicitId);
  assert.equal(updated.name, "pass-v2.pdf");
  assert.equal((await listEntryAttachments("trip-sync", "entry-1", backend)).length, 6);
});

test("encryptBinaryEnvelope and decryptBinaryEnvelope round-trip and reject tampering", async () => {
  const shareKey = generateShareKey();
  const wrongKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const otherRoomId = await deriveRoomId(wrongKey);
  const attachmentId = "att-pdf-01";
  const payload = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x99]);

  const encrypted = await encryptBinaryEnvelope(shareKey, payload, roomId, attachmentId);
  assert.ok(encrypted.byteLength > payload.byteLength);
  const decrypted = await decryptBinaryEnvelope(shareKey, encrypted, roomId, attachmentId);
  assert.deepEqual(decrypted, payload);

  // Wrong shareKey must fail authentication.
  await assert.rejects(
    () => decryptBinaryEnvelope(wrongKey, encrypted, roomId, attachmentId),
    /authentication failed/i,
  );

  // Wrong attachmentId (AAD mismatch) must fail authentication.
  await assert.rejects(
    () => decryptBinaryEnvelope(shareKey, encrypted, roomId, "att-other"),
    /authentication failed/i,
  );

  // Wrong roomId must fail authentication.
  await assert.rejects(
    () => decryptBinaryEnvelope(shareKey, encrypted, otherRoomId, attachmentId),
    /authentication failed/i,
  );

  // Tampering with any ciphertext byte must fail authentication.
  const tampered = new Uint8Array(encrypted);
  tampered[tampered.byteLength - 1] ^= 0xff;
  await assert.rejects(
    () => decryptBinaryEnvelope(shareKey, tampered, roomId, attachmentId),
    /authentication failed/i,
  );

  // Truncated envelope must fail early.
  await assert.rejects(
    () => decryptBinaryEnvelope(shareKey, encrypted.subarray(0, 10), roomId, attachmentId),
    /too short/i,
  );
});
