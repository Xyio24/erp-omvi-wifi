/**
 * "Tugas Saya" PWA: WO yang ditugaskan, dikelompokkan per hari, dengan tombol Navigasi & Telepon.
 * Satu kolom, setiap kartu bentuknya sama (RHYTHM 1) supaya teknisi hafal letak isinya.
 */
import { isWoStatus, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarDays, MapPin, Navigation, Phone, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { CountBadge, EmptyState, LoadingState } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { cn, formatDate } from "../../lib/utils";
import type { WoListItem } from "../../lib/types";
import { useOnline, useOutboxItems } from "../../pwa/hooks";
import { mapsNavigationUrl, telUrl } from "../../pwa/navigation";
import { effectiveStatus } from "../../pwa/outbox";
import { groupTasks } from "../../pwa/tasks";
import { WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "../work-orders/shared";
import { tekTasksQuery } from "./queries";
import { BIG_OUTLINE, Notice, PwaError, PwaTitle } from "./ui";

function TaskCard({ wo, status }: { wo: WoListItem; status: string }) {
  const shown = isWoStatus(status) ? status : wo.status;
  const nav = wo.targetLocation ? mapsNavigationUrl(wo.targetLocation) : null;
  const tel = telUrl(wo.customerPhone);
  const place = wo.customerName ?? wo.areaName;
  return (
    <li className="overflow-hidden rounded-sheet border border-outline bg-surface">
      <Link to="/teknisi/wo/$woId" params={{ woId: wo.id }} className="block p-4 transition-colors hover:bg-surface-raised active:bg-surface-sunken">
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <WoStatusBadge status={shown} />
          <WoPriorityBadge priority={wo.priority} />
          <WoTypeBadge type={wo.type} />
          <span className="ml-auto font-mono text-sm text-ink-muted">{wo.code}</span>
        </div>
        <p className="text-lg leading-snug font-semibold text-ink">{wo.title}</p>
        <div className="mt-2 space-y-1 text-base text-ink-soft">
          <p className="flex items-center gap-2">
            <CalendarDays className="size-5 shrink-0 text-ink-muted" aria-hidden /> {wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan"}
          </p>
          {place && (
            <p className="flex items-center gap-2">
              <MapPin className="size-5 shrink-0 text-ink-muted" aria-hidden /> <span className="min-w-0 [overflow-wrap:anywhere]">{place}</span>
            </p>
          )}
        </div>
      </Link>
      {(nav || tel) && (
        <div className={cn("grid gap-2 border-t border-outline p-3", nav && tel ? "grid-cols-2" : "grid-cols-1")}>
          {nav && (
            <a href={nav} target="_blank" rel="noreferrer" className={BIG_OUTLINE}>
              <Navigation className="size-5" aria-hidden /> Navigasi
            </a>
          )}
          {tel && (
            <a href={tel} className={BIG_OUTLINE}>
              <Phone className="size-5" aria-hidden /> Telepon
            </a>
          )}
        </div>
      )}
    </li>
  );
}

export function TasksPage() {
  const list = useQuery(tekTasksQuery);
  const online = useOnline();
  const { items: outboxItems } = useOutboxItems();
  const today = todayLocal();

  const statusOf = useMemo(() => {
    const byWo = new Map<string, typeof outboxItems>();
    for (const it of outboxItems) byWo.set(it.woId, [...(byWo.get(it.woId) ?? []), it]);
    return (wo: WoListItem) => effectiveStatus(wo.status, byWo.get(wo.id) ?? []);
  }, [outboxItems]);

  const groups = useMemo(() => groupTasks(list.data?.items ?? [], today, statusOf), [list.data, today, statusOf]);
  const retry = () => void list.refetch();

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-5">
      <div className="flex items-end justify-between gap-3">
        <PwaTitle description="Ketuk tugas untuk membuka dan mengisi hasil kerja.">Tugas Saya</PwaTitle>
        <button type="button" onClick={retry} disabled={list.isFetching} className={cn(BIG_OUTLINE, "shrink-0 px-4")}>
          <RefreshCw className={cn("size-5", list.isFetching && "animate-spin")} aria-hidden /> Segarkan
        </button>
      </div>

      {!online && list.data && <Notice tone="offline">Menampilkan data terakhir yang tersimpan di HP.</Notice>}

      {list.isPending ? (
        <LoadingState label="Memuat tugas…" rows={3} />
      ) : !list.data ? (
        online ? (
          <PwaError title="Gagal memuat tugas" onRetry={retry} retrying={list.isFetching}>
            {errorMessage(list.error)}
          </PwaError>
        ) : (
          <PwaError title="Belum ada data tersimpan" onRetry={retry} retrying={list.isFetching}>
            Tidak ada sinyal dan daftar tugas belum pernah dimuat di HP ini. Hubungkan ke internet sekali untuk memuatnya.
          </PwaError>
        )
      ) : (
        <>
          {/* Penyegaran gagal: daftar terakhir tetap tampil, galat di atasnya dengan "Coba lagi" */}
          {list.isError && online && (
            <PwaError title="Daftar tugas gagal disegarkan" onRetry={retry} retrying={list.isFetching}>
              Yang tampil di bawah adalah data terakhir. {errorMessage(list.error)}
            </PwaError>
          )}
          {groups.length === 0 ? (
            <EmptyState title="Tidak ada tugas">Belum ada work order yang menunggu Anda. Tekan Segarkan untuk memeriksa lagi.</EmptyState>
          ) : (
            groups.map((g) => (
              <section key={g.key} className="space-y-2" aria-labelledby={`grup-${g.key}`}>
                <h2 id={`grup-${g.key}`} className="flex items-center gap-2 text-base font-semibold text-ink">
                  {g.label}
                  <CountBadge count={g.items.length} />
                  <span className="sr-only">tugas</span>
                </h2>
                <ul className="space-y-3">
                  {g.items.map((wo) => (
                    <TaskCard key={wo.id} wo={wo} status={statusOf(wo)} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}
