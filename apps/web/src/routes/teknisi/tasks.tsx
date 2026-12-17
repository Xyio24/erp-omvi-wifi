/** "Tugas Saya" PWA: WO yang ditugaskan, dikelompokkan per hari, dengan tombol Navigasi & Telepon. */
import { isWoStatus, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarDays, ClipboardCheck, MapPin, Navigation, Phone, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { EmptyState, LoadingBlock } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { formatDate } from "../../lib/utils";
import type { WoListItem } from "../../lib/types";
import { useOnline, useOutboxItems } from "../../pwa/hooks";
import { mapsNavigationUrl, telUrl } from "../../pwa/navigation";
import { effectiveStatus } from "../../pwa/outbox";
import { groupTasks } from "../../pwa/tasks";
import { WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "../work-orders/shared";
import { tekTasksQuery } from "./queries";
import { BIG_OUTLINE, Notice } from "./ui";

function TaskCard({ wo, status }: { wo: WoListItem; status: string }) {
  const shown = isWoStatus(status) ? status : wo.status;
  const nav = wo.targetLocation ? mapsNavigationUrl(wo.targetLocation) : null;
  const tel = telUrl(wo.customerPhone);
  return (
    <li className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
      <Link to="/teknisi/wo/$woId" params={{ woId: wo.id }} className="block p-4 active:bg-slate-50">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <WoStatusBadge status={shown} />
          <WoTypeBadge type={wo.type} />
          <WoPriorityBadge priority={wo.priority} />
          <span className="ml-auto font-mono text-xs text-slate-500">{wo.code}</span>
        </div>
        <p className="text-base font-semibold text-slate-900">{wo.title}</p>
        <div className="mt-2 space-y-1 text-sm text-slate-600">
          <p className="flex items-center gap-1.5">
            <CalendarDays className="size-4 text-slate-400" aria-hidden /> {wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan"}
          </p>
          {(wo.customerName || wo.areaName) && (
            <p className="flex items-center gap-1.5">
              <MapPin className="size-4 text-slate-400" aria-hidden /> {wo.customerName ?? wo.areaName}
            </p>
          )}
        </div>
      </Link>
      {(nav || tel) && (
        <div className="grid grid-cols-2 gap-2 border-t border-slate-100 p-2">
          {nav ? (
            <a href={nav} target="_blank" rel="noreferrer" className={BIG_OUTLINE}>
              <Navigation className="size-5" aria-hidden /> Navigasi
            </a>
          ) : (
            <span />
          )}
          {tel ? (
            <a href={tel} className={BIG_OUTLINE}>
              <Phone className="size-5" aria-hidden /> Telepon
            </a>
          ) : (
            <span />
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

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Tugas Saya</h1>
          <p className="text-sm text-slate-500">Ketuk tugas untuk membuka dan mengisi hasil kerja.</p>
        </div>
        <button
          type="button"
          onClick={() => void list.refetch()}
          disabled={list.isFetching}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={list.isFetching ? "size-4 animate-spin" : "size-4"} aria-hidden /> Segarkan
        </button>
      </div>

      {!online && list.data && <Notice tone="offline">Menampilkan data terakhir yang tersimpan di HP.</Notice>}

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <Notice tone="danger" title={online ? "Gagal memuat tugas" : "Belum ada data tersimpan"}>
          {online ? errorMessage(list.error) : "Tidak ada sinyal dan daftar tugas belum pernah dimuat di HP ini. Hubungkan ke internet sekali untuk memuatnya."}
        </Notice>
      ) : groups.length === 0 ? (
        <EmptyState icon={<ClipboardCheck className="size-8" />} title="Tidak ada tugas">
          Belum ada work order yang menunggu Anda.
        </EmptyState>
      ) : (
        groups.map((g) => (
          <section key={g.key} className="space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
              {g.label}
              <span className="rounded-full bg-slate-200 px-2 text-xs text-slate-700">{g.items.length}</span>
            </h2>
            <ul className="space-y-3">
              {g.items.map((wo) => (
                <TaskCard key={wo.id} wo={wo} status={statusOf(wo)} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
