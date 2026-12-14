/**
 * SSID hotspot pelanggan dari template pengaturan (keputusan owner 14 Des 2026):
 * bawaan "OMVI-{{nomor_admin}}", dengan nomor_admin = nomor WhatsApp admin dari Pengaturan > Perusahaan
 * (tidak pernah ditulis di kode). Nomor kosong -> SSID "OMVI" dan peringatan.
 *
 * Murni (tanpa Node API) agar bisa dipakai API, web, dan paket provisioning.
 */
import { normalizeMsisdn } from "./phone";

export const DEFAULT_SSID_TEMPLATE = "OMVI-{{nomor_admin}}";
/** SSID cadangan bila template butuh nomor admin tetapi nomornya belum diisi. */
export const HOTSPOT_SSID_FALLBACK = "OMVI";
/** Batas panjang SSID untuk ONU ZTE (sama dengan parameter hotspot_ssid di @omvi/zte). */
export const MAX_SSID_LENGTH = 32;
export const MAX_SSID_TEMPLATE_LENGTH = 64;

export const SSID_TEMPLATE_VARIABLES = {
  nomor_admin: "Nomor WhatsApp admin (Pengaturan > Perusahaan), format 62812…",
  id_pelanggan: "ID pelanggan",
} as const;
export type SsidTemplateVariable = keyof typeof SSID_TEMPLATE_VARIABLES;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
/** Karakter SSID yang aman di CLI ZTE (sama dengan USER_CHARS di @omvi/zte). */
const SSID_LITERAL = /^[A-Za-z0-9_.\-@+]*$/;

/** Pesan error template SSID (kosong = valid). Placeholder dirapikan lebih dulu. */
export function ssidTemplateIssues(template: string): string[] {
  const issues: string[] = [];
  const t = template.trim();
  if (t === "") return ["Template SSID wajib diisi"];
  if (t.length > MAX_SSID_TEMPLATE_LENGTH) issues.push(`Template SSID maksimal ${MAX_SSID_TEMPLATE_LENGTH} karakter`);
  for (const m of t.matchAll(PLACEHOLDER)) {
    if (!Object.hasOwn(SSID_TEMPLATE_VARIABLES, m[1]!)) issues.push(`Variabel tidak dikenal {{${m[1]}}}`);
  }
  const literal = t.replace(PLACEHOLDER, "");
  if (literal.includes("{{") || literal.includes("}}")) issues.push("Penulisan variabel tidak lengkap (format {{nama}})");
  else if (!SSID_LITERAL.test(literal)) issues.push("SSID hanya boleh huruf, angka, dan karakter _ . - @ + (tanpa spasi)");
  return issues;
}

export interface HotspotSsidInput {
  /** Nomor WhatsApp admin (format bebas; dinormalisasi). Kosong/tidak valid = belum diisi. */
  adminNumber?: string | null;
  customerId?: string | null;
}

export interface HotspotSsidResult {
  ssid: string;
  warnings: string[];
}

/** Susun SSID dari template. Tidak pernah melempar: masalah dilaporkan lewat `warnings` dan SSID cadangan. */
export function buildHotspotSsid(template: string, input: HotspotSsidInput): HotspotSsidResult {
  const warnings: string[] = [];
  const issues = ssidTemplateIssues(template);
  if (issues.length > 0) {
    return { ssid: HOTSPOT_SSID_FALLBACK, warnings: [`Template SSID tidak valid (${issues[0]}); SSID memakai "${HOTSPOT_SSID_FALLBACK}"`] };
  }
  const admin = normalizeMsisdn(input.adminNumber ?? "") ?? "";
  const customerId = (input.customerId ?? "").trim();
  const uses = (name: SsidTemplateVariable) => [...template.matchAll(PLACEHOLDER)].some((m) => m[1] === name);

  if (uses("nomor_admin") && admin === "") {
    return {
      ssid: HOTSPOT_SSID_FALLBACK,
      warnings: [`Nomor WhatsApp admin belum diisi di Pengaturan > Perusahaan; SSID hotspot memakai "${HOTSPOT_SSID_FALLBACK}"`],
    };
  }
  if (uses("id_pelanggan") && customerId === "") {
    return { ssid: HOTSPOT_SSID_FALLBACK, warnings: [`ID pelanggan kosong; SSID hotspot memakai "${HOTSPOT_SSID_FALLBACK}"`] };
  }

  let ssid = template.trim().replace(PLACEHOLDER, (_m, key: string) => (key === "nomor_admin" ? admin : customerId));
  if (!SSID_LITERAL.test(ssid) || ssid === "") {
    return { ssid: HOTSPOT_SSID_FALLBACK, warnings: [`SSID hasil template memuat karakter yang tidak diizinkan; memakai "${HOTSPOT_SSID_FALLBACK}"`] };
  }
  if (ssid.length > MAX_SSID_LENGTH) {
    ssid = ssid.slice(0, MAX_SSID_LENGTH);
    warnings.push(`SSID dipotong menjadi ${MAX_SSID_LENGTH} karakter`);
  }
  return { ssid, warnings };
}
