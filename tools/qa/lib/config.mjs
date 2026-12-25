/**
 * Konfigurasi bersama alat QA tampilan: viewport, role, batas port terlarang dan pembaca argumen.
 * Dipakai oleh crawl.mjs, print-pdf.mjs, pwa-update.mjs dan skrip lain di tools/qa.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/**
 * Lima viewport tetap (rencana redesain 9.2). Dua viewport HP memakai isMobile + hasTouch supaya media
 * `pointer: coarse` ikut berlaku (ukuran sentuh 44px). Tablet 1024x768 dan desktop memakai pointer halus.
 */
export const VIEWPORTS = {
  mobile360: { width: 360, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  mobile: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { width: 1024, height: 768, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
  desktop: { width: 1366, height: 768, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
  wide: { width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
};

export const ALL_VIEWPORTS = Object.keys(VIEWPORTS);
export const ALL_ROLES = ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"];

/** Port milik pratinjau pemilik dan agen lain: tidak boleh dipakai crawler. */
const FORBIDDEN_PORTS = new Set([3000, 3100, 5173]);
const FORBIDDEN_RANGES = [
  [3211, 3217],
  [5211, 5217],
  [3221, 3221],
  [5221, 5221],
  [3231, 3237],
  [5231, 5237],
  [3241, 3241],
  [5241, 5241],
];

/** Tolak port terlarang. Port yang tidak diberikan pada tugas ini tetap boleh bila tidak masuk daftar. */
export function assertAllowedBase(base) {
  let u;
  try {
    u = new URL(base);
  } catch {
    fail(`--base bukan URL yang valid: ${base}`);
  }
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  if (FORBIDDEN_PORTS.has(port) || FORBIDDEN_RANGES.some(([a, b]) => port >= a && port <= b)) {
    fail(`Port ${port} terlarang (milik pratinjau pemilik atau gelombang lain). Pakai port yang ditugaskan.`);
  }
  if (!["localhost", "127.0.0.1"].includes(u.hostname)) {
    fail(`--base harus localhost atau 127.0.0.1 (alat QA tidak boleh menghubungi host lain): ${u.hostname}`);
  }
  return u.origin;
}

export function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Baca argumen CLI dengan opsi bersama. `extra` menambah opsi khusus skrip. */
export function readArgs(extra = {}) {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      creds: { type: "string" },
      out: { type: "string" },
      roles: { type: "string" },
      viewports: { type: "string" },
      only: { type: "string" },
      ...extra,
    },
    allowPositionals: false,
  });
  return values;
}

export function readCreds(file) {
  if (!file) fail("Wajib: --creds <qa-credentials.json> (dibuat oleh apps/api/src/scripts/seed-qa.ts)");
  return JSON.parse(readFileSync(file, "utf8"));
}

export const csv = (value, fallback = []) => (value ? value.split(",").map((s) => s.trim()).filter(Boolean) : fallback);

/** Nama berkas aman untuk sebuah path halaman. */
export const slug = (p) => (p === "/" ? "home" : p.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 80));
