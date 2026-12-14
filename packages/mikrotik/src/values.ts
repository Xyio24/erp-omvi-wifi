/** Konversi nilai teks RouterOS API <-> tipe TypeScript. */
import { RouterOsArgumentError } from "./errors";

/** RouterOS membalas boolean sebagai "true"/"false"; CLI lama memakai "yes"/"no". */
export function parseBool(value: string | undefined): boolean {
  return value === "true" || value === "yes";
}

/** Bilangan bulat dari teks; null bila kosong/tidak valid. */
export function parseNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Teks kosong dianggap tidak ada. */
export function optionalText(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/** Boolean untuk dikirim ke router. */
export function yesNo(value: boolean): "yes" | "no" {
  return value ? "yes" : "no";
}

const UNIT_SECONDS: Record<string, number> = { w: 604_800, d: 86_400, h: 3_600, m: 60, s: 1, ms: 0.001 };

/**
 * Durasi RouterOS -> detik. Mendukung format API ("1w2d3h4m5s", "45s", "300ms") dan format
 * jam ("1w2d03:04:05", "03:04:05.5"). null bila tidak dikenali.
 */
export function parseDuration(value: string | undefined): number | null {
  if (value === undefined) return null;
  const v = value.trim();
  if (v === "") return null;

  const clock = /^(?:(\d+)w)?(?:(\d+)d)?(\d+):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(v);
  if (clock) {
    const [, w = "0", d = "0", h = "0", m = "0", s = "0", frac] = clock;
    const fraction = frac ? Number(`0.${frac}`) : 0;
    return Number(w) * 604_800 + Number(d) * 86_400 + Number(h) * 3_600 + Number(m) * 60 + Number(s) + fraction;
  }

  const unit = /(\d+)(ms|w|d|h|m|s)/y;
  let total = 0;
  let pos = 0;
  for (let match = unit.exec(v); match; match = unit.exec(v)) {
    total += Number(match[1]) * UNIT_SECONDS[match[2]!]!;
    pos = unit.lastIndex;
  }
  return pos > 0 && pos === v.length ? total : null;
}

/** .id RouterOS: "*" + heksadesimal (atau "*DRY<n>" dari dry-run). */
const ITEM_ID_RE = /^\*[0-9A-Za-z]+$/;

/**
 * Wajib .id tunggal yang sah. Koma ditolak: "=.id=*1,*2" berarti BEBERAPA item sekaligus,
 * sehingga .id dari luar tidak boleh bisa memperluas sasaran perintah.
 */
export function requireItemId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ITEM_ID_RE.test(value)) {
    throw new RouterOsArgumentError(`${label} tidak valid (harus satu .id RouterOS, mis. *1A)`);
  }
  return value;
}

/** Wajib teks tidak kosong (nama secret, profil, interface). */
export function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new RouterOsArgumentError(`${label} wajib diisi`);
  }
  return value;
}
