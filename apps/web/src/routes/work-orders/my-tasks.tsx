/**
 * "Tugas Saya": daftar kerja sederhana untuk teknisi (WO yang ditugaskan & belum selesai).
 * Kartu besar yang seluruhnya satu tautan, mudah disentuh di HP; PWA teknisi memakai komponen status yang sama.
 * Kartu (bukan tabel) karena halaman ini dipakai satu tangan di lapangan: satu WO per baris sentuh.
 */
import { canUseWorkOrders } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarDays, MapPin } from "lucide-react";
import { Page } from "../../components/layout/app-shell";
import { EmptyState, ErrorBlock, ForbiddenState, LoadingState, PageHeader } from "../../components/ui";
import { woListQuery } from "../../lib/queries";
import { formatDate } from "../../lib/utils";
import { useWoPermissions, WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "./shared";

export function MyTasksPage() {
  // Role tanpa menu Work Order (kasir) melihat ForbiddenState tanpa permintaan 403
  const { perms } = useWoPermissions();
  const canUse = perms ? canUseWorkOrders(perms) : false;
  const list = useQuery({ ...woListQuery({ mine: "1", status: "assigned,in_progress,submitted", pageSize: 50 }), refetchInterval: 60_000, enabled: canUse });

  return (
    <Page className="max-w-read">
      <PageHeader title="Tugas Saya" description="Work order yang ditugaskan kepada Anda. Ketuk untuk membuka, mulai kerja, dan mengisi hasil." />
      {perms && !canUse ? (
        <ForbiddenState message="Tugas Saya berisi work order yang ditugaskan kepada Anda; role Anda tidak punya menu Work Order." />
      ) : !perms || list.isPending ? (
        <LoadingState label="Memuat tugas…" rows={3} />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState title="Tidak ada tugas">Belum ada work order yang menunggu Anda.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {[...list.data.items]
            .sort((a, b) => (a.scheduledDate ?? "9999").localeCompare(b.scheduledDate ?? "9999"))
            .map((wo) => (
              <li key={wo.id}>
                <Link
                  to="/work-orders/$woId"
                  params={{ woId: wo.id }}
                  className="block rounded-control border border-outline bg-surface p-4 transition-colors hover:border-outline-strong hover:bg-surface-raised active:border-ink-muted"
                >
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <WoStatusBadge status={wo.status} />
                    <WoPriorityBadge priority={wo.priority} />
                    <WoTypeBadge type={wo.type} />
                    <span className="ml-auto font-mono text-xs text-ink-muted">{wo.code}</span>
                  </div>
                  <p className="font-medium text-ink">{wo.title}</p>
                  <div className="mt-2 space-y-1 text-sm text-ink-muted">
                    <p className="flex items-center gap-1.5">
                      {/* CalendarDays: tanggal jadwal; MapPin: lokasi (pelanggan atau area) */}
                      <CalendarDays className="size-4 shrink-0" aria-hidden /> {wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan"}
                    </p>
                    {(wo.customerName || wo.areaName) && (
                      <p className="flex items-center gap-1.5">
                        <MapPin className="size-4 shrink-0" aria-hidden /> {wo.customerName ?? wo.areaName}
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
