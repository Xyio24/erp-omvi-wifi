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
import { Clock } from "lucide-react";
import type { ComponentProps } from "react";
import { Badge } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import type { TicketListItem } from "../../lib/types";

type BadgeTone = NonNullable<ComponentProps<typeof Badge>["tone"]>;

export const TICKET_STATUS_TONE: Record<TicketStatus, BadgeTone> = {
  open: "blue",
  in_progress: "amber",
  waiting_customer: "purple",
  resolved: "green",
  closed: "slate",
  cancelled: "red",
};

const TICKET_PRIORITY_TONE: Record<TicketPriority, BadgeTone> = { low: "slate", normal: "slate", high: "amber", urgent: "red" };

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  return <Badge tone={TICKET_STATUS_TONE[status]}>{TICKET_STATUS_LABELS[status]}</Badge>;
}

/** Prioritas normal tidak ditampilkan supaya kartu tetap bersih. */
export function TicketPriorityBadge({ priority, always }: { priority: TicketPriority; always?: boolean }) {
  if (priority === "normal" && !always) return null;
  return <Badge tone={TICKET_PRIORITY_TONE[priority]}>{TICKET_PRIORITY_LABELS[priority]}</Badge>;
}

const SLA_TONE: Record<TicketListItem["sla"]["tone"], BadgeTone> = { ok: "green", warn: "amber", breach: "red", none: "slate" };

/** Badge SLA: "Sisa 3 j 20 m" / "Terlambat 1 h 2 j". Tidak tampil bila SLA tidak berlaku. */
export function SlaBadge({ sla }: { sla: TicketListItem["sla"] }) {
  if (sla.tone === "none") return null;
  return (
    <Badge tone={SLA_TONE[sla.tone]}>
      <Clock className="size-3" /> {sla.label}
    </Badge>
  );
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
