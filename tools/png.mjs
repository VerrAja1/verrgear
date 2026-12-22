/**
 * Minimal, dependency-free PNG reader/writer.
 *
 * The asset pipeline needs two things a pure copy cannot do:
 *
 *   1. **Crop** the Umeru bust out of the Live2D atlas
 *      (`texture_00.png`), because the character ships only as a packed
 *      texture sheet, never as a standalone sprite.
 *   2. **Draw** the Bongo Cat mousepad, because the original Mver pack only
 *      has a mousepad painted into the *photo* desk; the line-art keyboard
 *      scene has no pad art at all.
 *
 * Both need to read and write real pixels, so this module implements just
 * enough of the format: 8-bit, non-interlaced, RGB or RGBA. Anything else
 * throws instead of silently producing a corrupt sprite — a wrong-coloured
 * overlay is far harder to notice than a failed build.
 *
 * `node:zlib` does the deflate work, so there is still nothing to install.
 */

import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode an 8-bit RGB/RGBA PNG into straight RGBA bytes.
 *
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("png: bukan berkas PNG");
  }

  let offset = 8;
  const idat = [];
  let header = null;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const body = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        bitDepth: body[8],
        colorType: body[9],
        interlace: body[12],
      };
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
  }

  if (!header) throw new Error("png: tidak ada IHDR");
  if (header.bitDepth !== 8) {
    throw new Error(`png: bit depth ${header.bitDepth} tidak didukung`);
  }
  if (header.interlace !== 0) throw new Error("png: PNG interlace tidak didukung");

  const channels = header.colorType === 6 ? 4 : header.colorType === 2 ? 3 : 0;
  if (channels === 0) {
    throw new Error(`png: color type ${header.colorType} tidak didukung`);
  }

  const raw = inflateSync(Buffer.concat(idat));
  const { width, height } = header;
  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);

  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = new Uint8Array(stride);

    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const value = line[x];
      let result;
      switch (filter) {
        case 0:
          result = value;
          break;
        case 1:
          result = value + left;
          break;
        case 2:
          result = value + up;
          break;
        case 3:
          result = value + ((left + up) >> 1);
          break;
        case 4:
          result = value + paeth(left, up, upLeft);
          break;
        default:
          throw new Error(`png: filter ${filter} tidak dikenal`);
      }
      out[x] = result & 0xff;
    }

    pixels.set(out, y * stride);
    previous = out;
  }

  if (channels === 4) return { width, height, data: pixels };

  // Expand RGB to RGBA so every consumer deals with one layout.
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = pixels[index * 3];
    rgba[index * 4 + 1] = pixels[index * 3 + 1];
    rgba[index * 4 + 2] = pixels[index * 3 + 2];
    rgba[index * 4 + 3] = 255;
  }
  return { width, height, data: rgba };
}

function chunk(type, body) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, body])), 0);
  return Buffer.concat([head, tag, body, crc]);
}

/** Encode straight RGBA bytes as an 8-bit RGBA PNG. */
export function encodePng(width, height, data) {
  if (data.length !== width * height * 4) {
    throw new Error("png: ukuran data tidak cocok dengan width x height x 4");
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // Filter 0 on every row. These are tiny assets and the pixel content is
  // either flat art or a straight copy, so the extra encoding work buys nothing.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }

  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Copy a rectangle out of an RGBA image into a new RGBA image. */
export function cropPng(image, box) {
  const left = Math.max(0, Math.min(image.width - 1, Math.round(box.left)));
  const top = Math.max(0, Math.min(image.height - 1, Math.round(box.top)));
  const right = Math.max(left + 1, Math.min(image.width, Math.round(box.left + box.width)));
  const bottom = Math.max(top + 1, Math.min(image.height, Math.round(box.top + box.height)));

  const width = right - left;
  const height = bottom - top;
  const data = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    const from = ((top + y) * image.width + left) * 4;
    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }

  return { width, height, data, left, top };
}

/**
 * Tight bounding box of every pixel with alpha above `threshold`, searched
 * inside `window`. Returns the window itself when it is fully transparent.
 */
export function alphaBBox(image, window, threshold = 8) {
  const x0 = Math.max(0, Math.round(window.left));
  const y0 = Math.max(0, Math.round(window.top));
  const x1 = Math.min(image.width, Math.round(window.left + window.width));
  const y1 = Math.min(image.height, Math.round(window.top + window.height));

  let minX = x1;
  let minY = y1;
  let maxX = x0 - 1;
  let maxY = y0 - 1;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] <= threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < minX) {
    return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
  }
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * Rounded rectangle with a solid outline, anti-aliased by 4x supersampling.
 *
 * The outline is drawn *inside* the shape so the finished sprite is exactly
 * `width x height` and can be positioned by its box alone.
 */
export function drawRoundedRect(width, height, options) {
  const radius = options.radius ?? 16;
  const stroke = options.stroke ?? 7;
  const fill = options.fill ?? [228, 230, 234, 255];
  const outline = options.outline ?? [26, 26, 26, 255];
  const samples = 4;
  const data = new Uint8Array(width * height * 4);

  const inside = (x, y, inset) => {
    const w = width - inset * 2;
    const h = height - inset * 2;
    if (w <= 0 || h <= 0) return false;
    const r = Math.max(0, Math.min(radius - inset, w / 2, h / 2));
    const px = x - inset;
    const py = y - inset;
    if (px < 0 || py < 0 || px > w || py > h) return false;
    const cx = Math.min(Math.max(px, r), w - r);
    const cy = Math.min(Math.max(py, r), h - r);
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= r * r;
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let outer = 0;
      let inner = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          if (!inside(px, py, 0)) continue;
          outer += 1;
          if (inside(px, py, stroke)) inner += 1;
        }
      }
      const total = samples * samples;
      if (outer === 0) continue;

      // Coverage of the outline ring and of the fill, kept independent so the
      // boundary between them blends instead of stair-stepping.
      const ringCoverage = (outer - inner) / total;
      const fillCoverage = inner / total;
      const index = (y * width + x) * 4;

      const alpha = Math.min(1, ringCoverage + fillCoverage);
      const ringWeight = ringCoverage / (ringCoverage + fillCoverage || 1);
      data[index] = Math.round(outline[0] * ringWeight + fill[0] * (1 - ringWeight));
      data[index + 1] = Math.round(outline[1] * ringWeight + fill[1] * (1 - ringWeight));
      data[index + 2] = Math.round(outline[2] * ringWeight + fill[2] * (1 - ringWeight));
      data[index + 3] = Math.round(255 * alpha);
    }
  }

  return data;
}