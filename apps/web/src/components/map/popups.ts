/**
 * Isi popup peta (string HTML untuk MapLibre). Semua nilai dari server lewat esc()/escapeHtml. Popup berlatar
 * putih, jadi teks sekunder ink-muted sah (4,83:1). Status tampil sebagai tag (glyph + teks + warna, rencana 2.3);
 * alamat jaringan tampil sebagai "Jalur serat" (motif identitas, rencana 4) dengan hop terakhir beraksen, atau
 * bertanda bahaya bila titik itu punya alarm mayor/kritis.
 */
import { parseTopologyCode } from "@omvi/core";
import { fiberPathHtml, type FiberHop } from "../ui/fiber-path";
import { FAMILY_CLASSES, FASUM_TAG, glyphOf, resolveStatus, SERVICE_STATUS, odpCapacityStatus, type StatusGlyph, type StatusMeta } from "../../lib/status";
import { formatDate } from "../../lib/utils";
import { alarmPopupRow, isSevereAlarm } from "./alarm-overlay";
import { esc, popupRow, popupTitle } from "./map-shared";

const GLYPH_SVG: Record<StatusGlyph, string> = {
  dot: '<circle cx="6" cy="6" r="4.5" fill="currentColor"/>',
  triangle: '<path d="M6 1 11.5 11H.5Z" fill="currentColor"/>',
  square: '<rect x="1.5" y="1.5" width="9" height="9" rx="1" fill="currentColor"/>',
  ring: '<circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="2"/>',
  lock: '<rect x="1.5" y="5" width="9" height="6.5" rx="1.25" fill="currentColor"/><path d="M3.75 5V3.75a2.25 2.25 0 0 1 4.5 0V5" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  clock: '<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 3.25V6l1.9 1.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  info: '<circle cx="6" cy="6" r="5.5" fill="currentColor"/>',
};

/** Tag status versi HTML (sama dengan StatusTag kit). */
export function statusTagHtml(meta: StatusMeta): string {
  const svg = `<svg aria-hidden="true" focusable="false" viewBox="0 0 12 12" class="size-2.5 shrink-0">${GLYPH_SVG[glyphOf(meta)]}</svg>`;
  return `<span class="inline-flex items-center gap-1.5 rounded-chip px-2 py-0.5 text-xs font-medium whitespace-nowrap ${FAMILY_CLASSES[meta.family].tag}">${svg}${esc(meta.label)}</span>`;
}

/**
 * Hop jalur serat dari kode ODP/RK ("TSTM 1.3.7.1.3"): PON, RK 1:8, ODP 1:8, lalu port bila ada. Kode yang tidak
 * terbaca menghasilkan daftar kosong (R-17: tidak ada hop tebakan).
 */
export function hopsFromCode(code: unknown, port?: unknown): FiberHop[] {
  if (typeof code !== "string" || !code.trim()) return [];
  try {
    const t = parseTopologyCode(code);
    const hops: FiberHop[] = [{ label: "PON", value: t.ponCode }];
    if (t.level === "area") return hops;
    hops.push({ label: "RK 1:8", value: `${t.areaShort} ${t.ponCode}.${t.rkNo}` });
    if (t.level === "rk") return hops;
    hops.push({ label: "ODP 1:8", value: `${t.areaShort} ${t.ponCode}.${t.rkNo}.${t.rkPort}` });
    if (typeof port === "number" || (typeof port === "string" && port)) hops.push({ label: "Port", value: String(port) });
    return hops;
  } catch {
    return [];
  }
}

function fiberBlock(hops: FiberHop[], p: Record<string, unknown>): string {
  if (!hops.length) return "";
  return `<div class="mt-2 border-t border-outline pt-2">${fiberPathHtml(hops, { tone: isSevereAlarm(p) ? "danger" : "accent" })}</div>`;
}

const tagRow = (...tags: string[]) => `<div class="mt-1 flex flex-wrap gap-1">${tags.join("")}</div>`;

export function popupHtml(p: Record<string, unknown>): string {
  switch (p.kind) {
    case "customer": {
      const status = resolveStatus(SERVICE_STATUS, typeof p.status === "string" ? p.status : null);
      const tags = [statusTagHtml(status), p.isFasum ? statusTagHtml(FASUM_TAG) : ""];
      // Identitas (ID, nama, paket, jatuh tempo) hanya dikirim server untuk role yang boleh membaca data pelanggan
      const identity = p.code
        ? `${popupTitle(p.code, true)}<p class="text-sm text-ink">${esc(p.name)}</p>`
        : popupTitle("Rumah pelanggan");
      const details = p.code
        ? `${popupRow("Paket", p.packageName)}${popupRow("Jatuh tempo", typeof p.nextDueDate === "string" ? formatDate(p.nextDueDate) : null)}`
        : "";
      const link = p.code
        ? `<a href="/customers/${esc(p.id)}" data-customer-id="${esc(p.id)}" class="mt-2 inline-flex min-h-8 items-center font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11">Buka profil pelanggan</a>`
        : "";
      return `${identity}${tagRow(...tags)}<div class="mt-2 space-y-0.5">${details}${alarmPopupRow(p)}</div>${fiberBlock(hopsFromCode(p.odpCode, p.odpPort), p)}${link}`;
    }
    case "odp": {
      const free = typeof p.freeCount === "number" ? p.freeCount : null;
      return `${popupTitle(`ODP ${p.code}`, true)}${tagRow(statusTagHtml(odpCapacityStatus(free)))}<div class="mt-2 space-y-0.5">${popupRow("Port terpakai", typeof p.usedCount === "number" && typeof p.totalPorts === "number" ? `${p.usedCount} dari ${p.totalPorts}` : null)}${alarmPopupRow(p)}</div>${fiberBlock(hopsFromCode(p.code), p)}`;
    }
    case "rk":
      return `${popupTitle(`RK ${p.code}`, true)}<div class="mt-2 space-y-0.5">${popupRow("ODP terpasang", `${p.odpCount ?? 0} dari 8`)}${alarmPopupRow(p)}</div>${fiberBlock(hopsFromCode(p.code), p)}`;
    case "olt":
      return `${popupTitle(`OLT ${p.name}`)}<div class="mt-2 space-y-0.5">${popupRow("Model", p.model)}${alarmPopupRow(p)}</div>`;
    default:
      return popupTitle(p.kind);
  }
}
