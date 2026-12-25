/**
 * Logika murni dua blok fokus dashboard (keputusan owner Q6, 18 Dec 2026):
 * - "Perlu tindakan": hitungan nyata dari endpoint yang memang boleh dipanggil peran itu, hanya baris yang
 *   tujuannya bisa dibuka peran itu (R-24), angka 0 disembunyikan;
 * - "Kondisi jaringan": "Normal" bila tidak ada alarm akar mayor/kritis yang aktif (dengan jumlah ONU online
 *   dari data poller), selain itu jumlah gangguan dan pelanggan terdampak ("minimal N" bila sebagian lingkup
 *   tidak diketahui, mis. alarm router).
 * Tanpa React dan tanpa API supaya bisa diuji langsung. Bisa dipakai ulang oleh halaman NOC.
 */
import type { StatusFamily } from "../lib/status";

export type AttentionKey = "critical_alarms" | "sla_breached" | "isolation_candidates" | "pending_validation";

/** Tujuan baris; hanya jalur yang sudah ada di router. */
export type AttentionTarget =
  | { to: "/noc/alarms" }
  | { to: "/tickets"; search: { breached: true } }
  | { to: "/penagihan"; search: { tab: "isolasi" } }
  | { to: "/work-orders/validation" };

export interface AttentionItem {
  key: AttentionKey;
  count: number;
  /** Kalimat lengkap dengan angka, mis. "3 tiket lewat SLA" (juga nama aksesibel tautannya). */
  label: string;
  family: Extract<StatusFamily, "danger" | "warning">;
  target: AttentionTarget;
}

/** Peran yang boleh membuka tiap tujuan (owner dan super admin selalu boleh; mengikuti requireRole di API). */
export interface AttentionAccess {
  alarms: boolean;
  tickets: boolean;
  billing: boolean;
  validation: boolean;
}

export function attentionAccess(roles: readonly string[], canUseTickets: boolean): AttentionAccess {
  const any = (allowed: readonly string[]) => roles.some((r) => r === "owner" || r === "super_admin" || allowed.includes(r));
  return {
    // GET /alarms: requireRole("noc", "admin")
    alarms: any(["noc", "admin"]),
    // GET /tickets/summary: aturan ticketPermissions di @omvi/core (dihitung pemanggil)
    tickets: canUseTickets,
    // GET /billing/overview: requireRole("admin", "kasir")
    billing: any(["admin", "kasir"]),
    // GET /work-orders/pending-validation/count: owner, super admin, admin
    validation: any(["admin"]),
  };
}

export function hasAnyAttention(a: AttentionAccess): boolean {
  return a.alarms || a.tickets || a.billing || a.validation;
}

/** Angka yang sudah dimuat; undefined = belum ada (memuat, galat, atau peran tidak boleh). */
export interface AttentionCounts {
  criticalAlarms?: number;
  slaBreached?: number;
  isolationCandidates?: number;
  pendingValidation?: number;
}

const NUMBER = new Intl.NumberFormat("id-ID");

/** Baris "Perlu tindakan", urut dari yang paling mendesak; angka 0 dan tujuan terlarang tidak ikut. */
export function attentionItems(access: AttentionAccess, c: AttentionCounts): AttentionItem[] {
  const out: AttentionItem[] = [];
  const push = (allowed: boolean, count: number | undefined, item: Omit<AttentionItem, "count" | "label">, label: (n: string) => string) => {
    if (!allowed || count === undefined || count <= 0) return;
    out.push({ ...item, count, label: label(NUMBER.format(count)) });
  };
  push(access.alarms, c.criticalAlarms, { key: "critical_alarms", family: "danger", target: { to: "/noc/alarms" } }, (n) => `${n} alarm kritis aktif`);
  push(access.tickets, c.slaBreached, { key: "sla_breached", family: "danger", target: { to: "/tickets", search: { breached: true } } }, (n) => `${n} tiket lewat SLA`);
  push(
    access.billing,
    c.isolationCandidates,
    { key: "isolation_candidates", family: "warning", target: { to: "/penagihan", search: { tab: "isolasi" } } },
    (n) => `${n} kandidat isolir hari ini`,
  );
  push(access.validation, c.pendingValidation, { key: "pending_validation", family: "warning", target: { to: "/work-orders/validation" } }, (n) => `${n} work order menunggu validasi`);
  return out;
}

// ---------------------------------------------------------------------------
// Kondisi jaringan
// ---------------------------------------------------------------------------

/** Bentuk minimal alarm akar aktif yang dibutuhkan (lihat AlarmItem di routes/alarms/api.ts). */
export interface BandAlarm {
  severity: string;
  scopeType: string;
  affectedCount: number;
  parentAlarmId: string | null;
  clearedAt: string | null;
}

export type NetworkBand =
  | { kind: "normal"; text: string; online: number | null; total: number | null }
  | { kind: "fault"; text: string; faults: number; affected: number; affectedIsMinimum: boolean };

/** Lingkup yang jumlah pelanggannya tidak diketahui (alarm-detail menulis "tidak diketahui"). */
const UNKNOWN_SCOPE = new Set(["router"]);

export function networkBand(alarms: readonly BandAlarm[], onu: { total: number; online: number } | null): NetworkBand {
  const roots = alarms.filter((a) => a.parentAlarmId === null && a.clearedAt === null && (a.severity === "major" || a.severity === "critical"));
  if (roots.length === 0) {
    if (onu && onu.total > 0) {
      return { kind: "normal", text: `Normal: ${NUMBER.format(onu.online)} dari ${NUMBER.format(onu.total)} ONU online`, online: onu.online, total: onu.total };
    }
    return { kind: "normal", text: "Normal: tidak ada alarm mayor atau kritis aktif", online: null, total: null };
  }
  const affected = roots.reduce((s, a) => s + (UNKNOWN_SCOPE.has(a.scopeType) ? 0 : Math.max(0, a.affectedCount)), 0);
  const affectedIsMinimum = roots.some((a) => UNKNOWN_SCOPE.has(a.scopeType));
  const who = `${affectedIsMinimum ? "minimal " : ""}${NUMBER.format(affected)} pelanggan terdampak`;
  return { kind: "fault", text: `${NUMBER.format(roots.length)} gangguan aktif · ${who}`, faults: roots.length, affected, affectedIsMinimum };
}
