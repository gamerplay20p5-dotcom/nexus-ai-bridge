// Gera os PNGs do PWA sem dependências (encoder PNG mínimo com zlib).
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(out, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const BG = [14, 17, 24, 255];
const COLORS = [[181, 166, 255, 255], [255, 143, 122, 255], [95, 212, 196, 255]]; // lavanda, coral, verde-água
// Marca: três anéis (um por IA) ligados a um nó central, desenhada como campo de distância.
function mark(scale) {
  const nodes = [[0.5, 0.5 - 0.2 * scale], [0.5 - 0.18 * scale, 0.5 + 0.12 * scale], [0.5 + 0.18 * scale, 0.5 + 0.12 * scale]];
  return (u, v) => {
    for (let i = 0; i < 3; i++) {
      const d = Math.hypot(u - nodes[i][0], v - nodes[i][1]);
      const R = 0.13 * scale, w = 0.045 * scale;
      if (Math.abs(d - R) < w) return COLORS[i];
    }
    if (Math.hypot(u - 0.5, v - 0.5 + 0.0) < 0.05 * scale) return [230, 233, 240, 255];
    return null;
  };
}
const make = (size, scale, rounded) => png(size, (u, v) => {
  if (rounded) { const dx = Math.max(Math.abs(u - 0.5) - 0.5 + 0.2, 0), dy = Math.max(Math.abs(v - 0.5) - 0.5 + 0.2, 0); if (Math.hypot(dx, dy) > 0.2) return [0, 0, 0, 0]; }
  // 2x2 supersampling simples para suavizar
  const e = 0.25 / size; let r = 0, g = 0, b = 0;
  for (const [ox, oy] of [[-e, -e], [e, -e], [-e, e], [e, e]]) { const c = mark(scale)(u + ox, v + oy) ?? BG; r += c[0]; g += c[1]; b += c[2]; }
  return [r / 4, g / 4, b / 4, 255];
});
writeFileSync(join(out, 'icon-192.png'), make(192, 1, true));
writeFileSync(join(out, 'icon-512.png'), make(512, 1, true));
writeFileSync(join(out, 'maskable-512.png'), make(512, 0.78, false)); // zona segura de 80%
console.log('ícones gerados em', out);
