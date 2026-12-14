/** Tab "Tiket" di profil pelanggan: riwayat tiket pelanggan + tombol "Tiket baru". */
import { TICKET_CATEGORY_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LifeBuoy, Plus } from "lucide-react";
import { useState } from "react";
import { Button, Card, EmptyState, ErrorBlock, LoadingBlock } from "../../components/ui";
import { ticketListQuery } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { NewTicketDialog } from "./new-dialog";
import { SlaBadge, TicketPriorityBadge, TicketStatusBadge } from "./shared";

export function CustomerTicketsTab({ customerId, customerLabel }: { customerId: string; customerLabel: string }) {
  const list = useQuery(ticketListQuery({ customerId, sort: "newest", pageSize: 50 }));
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Tiket baru
        </Button>
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<LifeBuoy className="size-8" />} title="Belum ada tiket">
          Keluhan pelanggan ini akan tercatat di sini.
        </EmptyState>
      ) : (
        <Card className="divide-y divide-slate-100">
          {list.data.items.map((t) => (
            <Link key={t.id} to="/tickets/$ticketId" params={{ ticketId: t.id }} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-slate-50">
              <div className="min-w-0">
                <p className="font-medium text-slate-900">
                  <span className="mr-2 font-mono text-xs font-semibold text-slate-600">{t.code}</span>
                  {t.subject}
                </p>
                <p className="text-xs text-slate-500">
                  {TICKET_CATEGORY_LABELS[t.category]} · {formatDateTime(t.createdAt)}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <SlaBadge sla={t.sla} />
                <TicketPriorityBadge priority={t.priority} />
                <TicketStatusBadge status={t.status} />
              </div>
            </Link>
          ))}
        </Card>
      )}
      {creating && <NewTicketDialog customerId={customerId} customerLabel={customerLabel} onClose={() => setCreating(false)} />}
    </div>
  );
}
