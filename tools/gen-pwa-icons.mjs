/**
 * Buat ikon PWA (PNG) tanpa dependensi, mengikuti desain favicon.svg (kotak teal, cincin putih, tanda bidik).
 * Jalankan: node tools/gen-pwa-icons.mjs  -> menulis apps/web/public/icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png
 * Hasilnya di-commit; skrip ini hanya perlu dijalankan ulang bila desain berubah.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const OUT = new URL("../apps/web/public/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const TEAL = [0x0f, 0x76, 0x6e];
const MINT = [0x99, 0xf6, 0xe4];
const WHITE = [0xff, 0xff, 0xff];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

/** Gambar di kanvas 32x32 (koordinat favicon) dengan supersampling 3x untuk tepi halus. */
function render(size, { maskable }) {
  const SS = 3;
  const rows = [];
  // Maskable: seluruh kanvas teal, isi digambar di zona aman (80% tengah). Biasa: kotak bersudut membulat.
  const scale = maskable ? 0.62 : 0.9;
  const R = (7 / 32) * size;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          let inside = true;
          if (!maskable) {
            // sudut membulat
            const cx = Math.min(Math.max(px, R), size - R);
            const cy = Math.min(Math.max(py, R), size - R);
            inside = (px - cx) ** 2 + (py - cy) ** 2 <= R * R;
          }
          if (!inside) continue;
          let col = TEAL;
          // ke koordinat 32x32 terhadap pusat, dengan skala isi
          const u = ((px / size - 0.5) / scale) * 32 + 16;
          const v = ((py / size - 0.5) / scale) * 32 + 16;
          const d = Math.hypot(u - 16, v - 16);
          if (d >= 5 && d <= 8) col = WHITE; // cincin (r 6.5, tebal 3)
          const inTick = (a1, b1) => Math.abs(a1) <= 1.25 && b1 >= 7 && b1 <= 12;
          if (inTick(u - 16, Math.abs(v - 16)) || inTick(v - 16, Math.abs(u - 16))) col = MINT;
          r += col[0]; g += col[1]; b += col[2]; a += 255;
        }
      }
      const n = SS * SS;
      const o = 1 + x * 4;
      const cover = a / 255;
      row[o] = cover ? Math.round(r / cover) : 0;
      row[o + 1] = cover ? Math.round(g / cover) : 0;
      row[o + 2] = cover ? Math.round(b / cover) : 0;
      row[o + 3] = Math.round(a / n);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const files = [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, true],
];
for (const [name, size, maskable] of files) {
  writeFileSync(new URL(name, OUT), render(size, { maskable }));
  console.log("ditulis", name);
}
