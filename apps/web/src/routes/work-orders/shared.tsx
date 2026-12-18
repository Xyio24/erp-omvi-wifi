/** Komponen & helper bersama menu Work Order. */
import {
  isWoStatus,
  isWoType,
  woPermissions,
  WO_PRIORITY_LABELS,
  WO_STATUS_LABELS,
  WO_TYPE_LABELS,
  type WoPermissions,
  type WoPriority,
  type WoStatus,
  type WoType,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { PriorityTag } from "../../components/board/priority-tag";
import { StatusTag, type FiberHop } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import { WO_STATUS, type StatusMeta } from "../../lib/status";
import type { WoAssignee, WoDetail } from "../../lib/types";

/** Status WO sebagai StatusMeta (keluarga dari lib/status, label dari @omvi/core). */
export function woStatusMeta(status: WoStatus): StatusMeta {
  return { ...WO_STATUS[status]!, label: WO_STATUS_LABELS[status] };
}

export function WoStatusBadge({ status, size }: { status: WoStatus; size?: "sm" | "md" }) {
  return <StatusTag meta={woStatusMeta(status)} size={size} />;
}

/**
 * Jenis pekerjaan adalah kategori, bukan status (R-09: tag hanya untuk status nyata), jadi tampil sebagai
 * teks biasa di samping tag status. Nama komponen dipertahankan karena dipakai PWA teknisi.
 */
export function WoTypeBadge({ type }: { type: WoType }) {
  return <span className="text-xs font-medium text-ink-soft">{WO_TYPE_LABELS[type]}</span>;
}

/** Prioritas normal tidak ditampilkan supaya kartu tetap bersih (kecuali `always`, di halaman detail). */
export function WoPriorityBadge({ priority, always, size }: { priority: WoPriority; always?: boolean; size?: "sm" | "md" }) {
  return <PriorityTag priority={priority} label={WO_PRIORITY_LABELS[priority]} always={always} size={size} />;
}

/**
 * Jalur serat dari topologi WO dan layanan (data nyata saja; null bila tidak ada hop). PON belum dikirim API
 * detail WO, jadi rantai dimulai dari RK.
 */
export function woFiberHops(wo: Pick<WoDetail, "topology" | "subscription">): FiberHop[] | null {
  const hops: FiberHop[] = [];
  if (wo.topology.rkCode) hops.push({ label: "RK 1:8", value: wo.topology.rkCode });
  const odp = wo.topology.odpCode ?? wo.subscription?.odpCode ?? null;
  if (odp) {
    hops.push({ label: "ODP 1:8", value: odp });
    if (wo.subscription?.portNo) hops.push({ label: "Port", value: String(wo.subscription.portNo) });
  }
  return hops.length ? hops : null;
}

export function assigneeNames(assignees: readonly WoAssignee[]): string {
  return assignees.length ? assignees.map((a) => a.name).join(", ") : "Belum ditugaskan";
}

/** Hak akses work order pengguna yang login (undefined = data /me belum termuat). */
export function useWoPermissions(): { perms: WoPermissions | undefined; staffId: string | null } {
  const me = useQuery(meQuery);
  return { perms: me.data ? woPermissions(me.data.roles) : undefined, staffId: me.data?.staffId ?? null };
}

// ---------------------------------------------------------------------------
// Parameter URL halaman daftar (/work-orders?view=table&status=assigned&...)
// ---------------------------------------------------------------------------

export interface WoSearch {
  view?: "board" | "table";
  q?: string;
  type?: WoType;
  status?: WoStatus;
  assignee?: string;
  dateField?: "created" | "scheduled";
  from?: string;
  to?: string;
  page?: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validasi search param dari URL (nilai yang tidak dikenal dibuang). */
export function parseWoSearch(s: Record<string, unknown>): WoSearch {
  const out: WoSearch = {};
  if (s.view === "board" || s.view === "table") out.view = s.view;
  const q = typeof s.q === "number" ? String(s.q) : s.q;
  if (typeof q === "string" && q.trim()) out.q = q.slice(0, 100);
  if (isWoType(s.type)) out.type = s.type;
  if (isWoStatus(s.status)) out.status = s.status;
  if (typeof s.assignee === "string" && UUID.test(s.assignee)) out.assignee = s.assignee;
  if (s.dateField === "created" || s.dateField === "scheduled") out.dateField = s.dateField;
  if (typeof s.from === "string" && ISO_DATE.test(s.from)) out.from = s.from;
  if (typeof s.to === "string" && ISO_DATE.test(s.to)) out.to = s.to;
  const page = Number(s.page);
  if (Number.isInteger(page) && page > 1) out.page = page;
  return out;
}

/** Parameter URL pembuatan WO (/work-orders/new?type=gangguan). */
export function parseNewWoSearch(s: Record<string, unknown>): { type?: WoType } {
  return isWoType(s.type) ? { type: s.type } : {};
}

// ---------------------------------------------------------------------------
// Tampilan nilai payload / hasil
// ---------------------------------------------------------------------------

/** Nilai sederhana untuk tampilan "label: nilai". */
export function displayValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "–";
  if (typeof v === "boolean") return v ? "Ya" : "Tidak";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.length ? v.map((x) => displayValue(x)).join(", ") : "–";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.lat === "number" && typeof o.lng === "number") return `${o.lat.toFixed(6)}, ${o.lng.toFixed(6)}`;
    return JSON.stringify(v);
  }
  return String(v);
}
