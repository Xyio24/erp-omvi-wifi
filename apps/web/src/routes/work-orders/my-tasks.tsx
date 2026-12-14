/**
 * "Tugas Saya": daftar kerja sederhana untuk teknisi (WO yang ditugaskan & belum selesai).
 * Kartu besar, mudah disentuh di HP; PWA teknisi penuh menyusul di gelombang 3 memakai komponen yang sama.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarDays, ClipboardCheck, MapPin } from "lucide-react";
import { Page } from "../../components/layout/app-shell";
import { EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "../../components/ui";
import { woListQuery } from "../../lib/queries";
import { formatDate } from "../../lib/utils";
import { WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "./shared";

export function MyTasksPage() {
  const list = useQuery({ ...woListQuery({ mine: "1", status: "assigned,in_progress,submitted", pageSize: 50 }), refetchInterval: 60_000 });

  return (
    <Page className="max-w-2xl">
      <PageHeader title="Tugas Saya" description="Work order yang ditugaskan kepada Anda. Ketuk untuk membuka, mulai kerja, dan mengisi hasil." />
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<ClipboardCheck className="size-8" />} title="Tidak ada tugas">
          Belum ada work order yang menunggu Anda.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {[...list.data.items]
            .sort((a, b) => (a.scheduledDate ?? "9999").localeCompare(b.scheduledDate ?? "9999"))
            .map((wo) => (
              <li key={wo.id}>
                <Link to="/work-orders/$woId" params={{ woId: wo.id }} className="block rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition-colors hover:border-brand-300">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <WoStatusBadge status={wo.status} />
                    <WoTypeBadge type={wo.type} />
                    <WoPriorityBadge priority={wo.priority} />
                    <span className="ml-auto font-mono text-xs text-slate-500">{wo.code}</span>
                  </div>
                  <p className="font-medium text-slate-900">{wo.title}</p>
                  <div className="mt-2 space-y-1 text-sm text-slate-600">
                    <p className="flex items-center gap-1.5">
                      <CalendarDays className="size-4 text-slate-400" /> {wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan"}
                    </p>
                    {(wo.customerName || wo.areaName) && (
                      <p className="flex items-center gap-1.5">
                        <MapPin className="size-4 text-slate-400" /> {wo.customerName ?? wo.areaName}
                      </p>
                    )}
                  </div>
                </Link>
              </li>
            ))}
        </ul>
      )}
    </Page>
  );
}
