/** Komponen & helper bersama menu Lead. */
import {
  formatDateId,
  isLeadStatus,
  LEAD_SOURCE_LABELS,
  LEAD_SOURCES,
  LEAD_STATUS_LABELS,
  leadScopeForRoles,
  type LeadScope,
  type LeadSource,
  type LeadStatus,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { Badge } from "../../components/ui";
import { meQuery } from "../../lib/queries";

type BadgeTone = NonNullable<ComponentProps<typeof Badge>["tone"]>;

export const LEAD_STATUS_TONE: Record<LeadStatus, BadgeTone> = {
  new: "blue",
  scheduled: "amber",
  converted: "green",
  rejected: "red",
  cancelled: "slate",
};

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  return <Badge tone={LEAD_STATUS_TONE[status]}>{LEAD_STATUS_LABELS[status]}</Badge>;
}

export function LeadSourceBadge({ source }: { source: LeadSource }) {
  return (
    <Badge tone="slate" className="font-normal">
      {LEAD_SOURCE_LABELS[source]}
    </Badge>
  );
}

/** Cakupan akses menu Lead untuk pengguna yang login (undefined = data /me belum termuat). */
export function useLeadScope(): { scope: LeadScope | null | undefined; staffId: string | null } {
  const me = useQuery(meQuery);
  return { scope: me.data ? leadScopeForRoles(me.data.roles) : undefined, staffId: me.data?.staffId ?? null };
}

/** 6281200000001 -> 0812-0000-0001 */
export function formatPhone(msisdn: string | null | undefined): string {
  if (!msisdn) return "–";
  const local = msisdn.startsWith("62") ? `0${msisdn.slice(2)}` : msisdn;
  return local.replace(/(\d{4})(?=\d)/g, "$1-");
}

const DATE_TIME = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Waktu (ISO) dalam WIB, mis. "14 Des 2026 10.15". */
export function formatDateTime(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}

/** Tanggal "YYYY-MM-DD" -> "20 Des 2026". */
export function formatDate(date: string | null | undefined): string {
  return date ? formatDateId(date) : "–";
}

/** Nama sales/closing yang tampil di daftar. */
export function closingLabel(lead: { closingByName: string | null; closingByLabel: string | null }): string {
  return lead.closingByName ?? lead.closingByLabel ?? "–";
}

// ---------------------------------------------------------------------------
// Parameter URL halaman daftar lead (/leads?view=table&status=new&...)
// ---------------------------------------------------------------------------

export interface LeadSearch {
  view?: "board" | "table";
  q?: string;
  status?: LeadStatus;
  source?: LeadSource;
  sales?: string;
  dateField?: "submitted" | "install";
  from?: string;
  to?: string;
  page?: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validasi search param dari URL (nilai yang tidak dikenal dibuang). */
export function parseLeadSearch(s: Record<string, unknown>): LeadSearch {
  const out: LeadSearch = {};
  if (s.view === "board" || s.view === "table") out.view = s.view;
  // Router mem-parse nilai mirip JSON (mis. q=812 jadi angka), jadi angka diterima sebagai teks
  const q = typeof s.q === "number" ? String(s.q) : s.q;
  if (typeof q === "string" && q.trim()) out.q = q.slice(0, 100);
  if (isLeadStatus(s.status)) out.status = s.status;
  if (typeof s.source === "string" && (LEAD_SOURCES as readonly string[]).includes(s.source)) out.source = s.source as LeadSource;
  if (typeof s.sales === "string" && UUID.test(s.sales)) out.sales = s.sales;
  if (s.dateField === "submitted" || s.dateField === "install") out.dateField = s.dateField;
  if (typeof s.from === "string" && ISO_DATE.test(s.from)) out.from = s.from;
  if (typeof s.to === "string" && ISO_DATE.test(s.to)) out.to = s.to;
  const page = Number(s.page);
  if (Number.isInteger(page) && page > 1) out.page = page;
  return out;
}
