/** Tab "Tiket" di profil pelanggan: riwayat tiket pelanggan (DataTable, daftar 2 baris di HP) + tombol "Tiket baru". */
import { TICKET_CATEGORY_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Button, DataTable, EmptyState, STRETCHED_LINK, type Column } from "../../components/ui";
import { cn } from "../../lib/cn";
import { ticketListQuery } from "../../lib/queries";
import type { TicketListItem } from "../../lib/types";
import { formatDateTime } from "../../lib/utils";
import { NewTicketDialog } from "./new-dialog";
import { SlaBadge, TicketPriorityBadge, TicketStatusBadge } from "./shared";

const COLUMNS: readonly Column<TicketListItem>[] = [
  {
    key: "subject",
    header: "Keluhan",
    mobile: "title",
    cell: (t) => (
      <div className="min-w-0">
        <Link to="/tickets/$ticketId" params={{ ticketId: t.id }} className={cn("inline-flex items-center font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)}>
          {t.subject}
        </Link>
        <p className="text-xs font-normal text-ink-muted">
          <span className="font-mono">{t.code}</span> · {TICKET_CATEGORY_LABELS[t.category]}
        </p>
      </div>
    ),
  },
  {
    key: "status",
    header: "Status",
    mobile: "title",
    cell: (t) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <TicketStatusBadge status={t.status} />
        <TicketPriorityBadge priority={t.priority} />
      </div>
    ),
  },
  { key: "sla", header: "SLA", cell: (t) => (t.sla.tone === "none" ? <span className="text-ink-muted">–</span> : <SlaBadge sla={t.sla} />) },
  { key: "created", header: "Dibuat", cell: (t) => <span className="whitespace-nowrap">{formatDateTime(t.createdAt)}</span> },
];

export function CustomerTicketsTab({ customerId, customerLabel }: { customerId: string; customerLabel: string }) {
  const list = useQuery(ticketListQuery({ customerId, sort: "newest", pageSize: 50 }));
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden /> Tiket baru
        </Button>
      </div>
      <DataTable
        label="Tiket pelanggan"
        columns={COLUMNS}
        rows={list.data?.items}
        rowKey={(t) => t.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        interactiveRows
        empty={<EmptyState title="Belum ada tiket">Keluhan pelanggan ini akan tercatat di sini.</EmptyState>}
      />
      {creating && <NewTicketDialog customerId={customerId} customerLabel={customerLabel} onClose={() => setCreating(false)} />}
    </div>
  );
}
