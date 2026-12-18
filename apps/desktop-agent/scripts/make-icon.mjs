// Generates a clean 256x256 Windows .ico (emerald-green Liquid Glass icon) with zero external deps.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_ICO = path.resolve(HERE, "..", "build", "icon.ico");
fs.mkdirSync(path.dirname(OUT_ICO), { recursive: true });

const W = 256;
const H = 256;
const raw = Buffer.alloc((W * 4 + 1) * H);

for (let y = 0; y < H; y++) {
  const rowStart = y * (W * 4 + 1);
  raw[rowStart] = 0; // PNG filter type 0
  for (let x = 0; x < W; x++) {
    const px = rowStart + 1 + x * 4;
    // Rounded square mask (radius 48)
    const r = 48;
    const dx = Math.max(r - x, 0, x - (W - 1 - r));
    const dy = Math.max(r - y, 0, y - (H - 1 - r));
    const dist = Math.hypot(dx, dy);
    if (dist > r) {
      raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
      continue;
    }
    const edgeAlpha = dist > r - 1.5 ? Math.max(0, Math.min(255, Math.round((r - dist) / 1.5 * 255))) : 255;

    // Deep studio gradient background (#0b1713 -> #143624) with emerald border & play triangle
    const border = dist > r - 8 || x < 8 || x > W - 9 || y < 8 || y > H - 9;
    // Centered play-head triangle pointing right
    const nx = (x - 128) / 128;
    const ny = (y - 128) / 128;
    const inPlay = nx >= -0.28 && nx <= 0.40 && Math.abs(ny) <= (0.40 - nx) * 0.62;

    if (inPlay) {
      raw[px] = 74; raw[px + 1] = 222; raw[px + 2] = 128; raw[px + 3] = edgeAlpha; // #4ADE80
    } else if (border) {
      raw[px] = 52; raw[px + 1] = 180; raw[px + 2] = 104; raw[px + 3] = edgeAlpha;
    } else {
      const t = (x + y) / (W + H);
      raw[px] = Math.round(11 + t * 14);
      raw[px + 1] = Math.round(23 + t * 38);
      raw[px + 2] = Math.round(19 + t * 22);
      raw[px + 3] = edgeAlpha;
    }
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk("IHDR", ihdr),
  pngChunk("IDAT", zlib.deflateSync(raw)),
  pngChunk("IEND", Buffer.alloc(0)),
]);

// Wrap 256x256 PNG inside standard ICO container (6-byte ICONDIR + 16-byte ICONDIRENTRY + PNG)
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0);        // reserved
header.writeUInt16LE(1, 2);        // type = 1 (ICO)
header.writeUInt16LE(1, 4);        // image count = 1
header[6] = 0;                     // width 0 = 256px
header[7] = 0;                     // height 0 = 256px
header[8] = 0;                     // color count
header[9] = 0;                     // reserved
header.writeUInt16LE(1, 10);       // planes
header.writeUInt16LE(32, 12);      // bit count
header.writeUInt32LE(png.length, 14); // bytes in res
header.writeUInt32LE(22, 18);      // image offset

fs.writeFileSync(OUT_ICO, Buffer.concat([header, png]));
console.log("[make-icon] Generated", OUT_ICO, `(${png.length + 22} bytes)`);
