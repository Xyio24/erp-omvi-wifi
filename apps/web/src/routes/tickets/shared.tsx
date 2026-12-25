/** Komponen & helper bersama menu Tiket (helpdesk). */
import {
  isTicketStatus,
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  ticketPermissions,
  type TicketCategory,
  type TicketPermissions,
  type TicketPriority,
  type TicketStatus,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { PriorityTag } from "../../components/board/priority-tag";
import { StatusTag } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import { TICKET_STATUS, type StatusMeta } from "../../lib/status";
import type { TicketListItem } from "../../lib/types";

/** Status tiket sebagai StatusMeta (keluarga dari lib/status, label dari @omvi/core). */
export function ticketStatusMeta(status: TicketStatus): StatusMeta {
  return { ...TICKET_STATUS[status]!, label: TICKET_STATUS_LABELS[status] };
}

export function TicketStatusBadge({ status, size }: { status: TicketStatus; size?: "sm" | "md" }) {
  return <StatusTag meta={ticketStatusMeta(status)} size={size} />;
}

/** Prioritas normal tidak ditampilkan supaya kartu tetap bersih (kecuali `always`, di halaman detail). */
export function TicketPriorityBadge({ priority, always, size }: { priority: TicketPriority; always?: boolean; size?: "sm" | "md" }) {
  return <PriorityTag priority={priority} label={TICKET_PRIORITY_LABELS[priority]} always={always} size={size} />;
}

/**
 * SLA: sisa waktu (netral, glyph jam), hampir habis (peringatan), terlambat (bahaya). Sisa waktu bukan "sukses":
 * hijau dipakai hanya untuk tiket yang selesai. Tidak tampil bila SLA tidak berlaku.
 */
const SLA_META: Record<Exclude<TicketListItem["sla"]["tone"], "none">, Omit<StatusMeta, "label">> = {
  ok: { family: "neutral", glyph: "clock" },
  warn: { family: "warning" },
  breach: { family: "danger" },
};

export function SlaBadge({ sla, size }: { sla: TicketListItem["sla"]; size?: "sm" | "md" }) {
  if (sla.tone === "none") return null;
  return <StatusTag meta={{ ...SLA_META[sla.tone], label: sla.label }} size={size} />;
}

export const categoryLabel = (c: TicketCategory) => TICKET_CATEGORY_LABELS[c];

/** Hak akses tiket pengguna yang login (undefined = data /me belum termuat). */
export function useTicketPermissions(): { perms: TicketPermissions | undefined; staffId: string | null } {
  const me = useQuery(meQuery);
  return { perms: me.data ? ticketPermissions(me.data.roles) : undefined, staffId: me.data?.staffId ?? null };
}

// ---------------------------------------------------------------------------
// Parameter URL halaman daftar (/tickets?view=table&status=open&...)
// ---------------------------------------------------------------------------

export interface TicketSearch {
  view?: "board" | "table";
  q?: string;
  status?: TicketStatus;
  priority?: TicketPriority;
  category?: TicketCategory;
  assignee?: string;
  mine?: boolean;
  breached?: boolean;
  /** Buka dialog "Tiket baru" untuk pelanggan ini (dari profil pelanggan). */
  customer?: string;
  page?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validasi search param dari URL (nilai yang tidak dikenal dibuang). */
export function parseTicketSearch(s: Record<string, unknown>): TicketSearch {
  const out: TicketSearch = {};
  if (s.view === "board" || s.view === "table") out.view = s.view;
  const q = typeof s.q === "number" ? String(s.q) : s.q;
  if (typeof q === "string" && q.trim()) out.q = q.slice(0, 100);
  if (isTicketStatus(s.status)) out.status = s.status;
  if ((TICKET_PRIORITIES as readonly unknown[]).includes(s.priority)) out.priority = s.priority as TicketPriority;
  if ((TICKET_CATEGORIES as readonly unknown[]).includes(s.category)) out.category = s.category as TicketCategory;
  if (typeof s.assignee === "string" && UUID.test(s.assignee)) out.assignee = s.assignee;
  if (s.mine === true || s.mine === "1" || s.mine === "true") out.mine = true;
  if (s.breached === true || s.breached === "1" || s.breached === "true") out.breached = true;
  if (typeof s.customer === "string" && UUID.test(s.customer)) out.customer = s.customer;
  const page = Number(s.page);
  if (Number.isInteger(page) && page > 1) out.page = page;
  return out;
}
