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
import type { ComponentProps } from "react";
import { Badge } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import type { WoAssignee } from "../../lib/types";

type BadgeTone = NonNullable<ComponentProps<typeof Badge>["tone"]>;

export const WO_STATUS_TONE: Record<WoStatus, BadgeTone> = {
  draft: "slate",
  assigned: "blue",
  in_progress: "amber",
  submitted: "purple",
  validated: "green",
  closed: "green",
  cancelled: "red",
};

const WO_PRIORITY_TONE: Record<WoPriority, BadgeTone> = { low: "slate", normal: "slate", high: "amber", urgent: "red" };

export function WoStatusBadge({ status }: { status: WoStatus }) {
  return <Badge tone={WO_STATUS_TONE[status]}>{WO_STATUS_LABELS[status]}</Badge>;
}

export function WoTypeBadge({ type }: { type: WoType }) {
  return (
    <Badge tone="brand" className="font-normal">
      {WO_TYPE_LABELS[type]}
    </Badge>
  );
}

/** Prioritas normal tidak ditampilkan supaya kartu tetap bersih. */
export function WoPriorityBadge({ priority }: { priority: WoPriority }) {
  if (priority === "normal") return null;
  return <Badge tone={WO_PRIORITY_TONE[priority]}>{WO_PRIORITY_LABELS[priority]}</Badge>;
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
