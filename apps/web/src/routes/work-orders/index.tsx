/**
 * Menu Work Order (pengganti sheet "Shet Wo RK/ODP", "WO.Pasng Baru" & "Jadwal New"):
 * papan kanban per status + tampilan tabel, filter, dan tombol buat WO.
 * Teknisi hanya melihat WO yang ditugaskan kepadanya (dibatasi API).
 */
import { WO_STATUS_LABELS, WO_STATUSES, WO_TYPE_LABELS, WO_TYPES, type WoPermissions } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, FilterX, Kanban, Plus, Search, Table2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { buttonClass, Button, Card, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Select } from "../../components/ui";
import { woBoardQuery, woListQuery, woOptionsQuery, type WoQueryFilters } from "../../lib/queries";
import type { WoListItem } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDate, formatDateTime } from "../../lib/utils";
import { assigneeNames, useWoPermissions, WoPriorityBadge, WoStatusBadge, WoTypeBadge, type WoSearch } from "./shared";

const PAGE_SIZE = 20;

function cleanSearch(s: WoSearch): WoSearch {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== "")) as WoSearch;
}

function useSetSearch(search: WoSearch) {
  const navigate = useNavigate();
  return (patch: Partial<WoSearch>, opts: { keepPage?: boolean } = {}) =>
    void navigate({ to: "/work-orders", search: cleanSearch({ ...search, ...(opts.keepPage ? {} : { page: undefined }), ...patch }), replace: true });
}

/** Filter API dari parameter URL (tanpa status & halaman). */
function baseFilters(search: WoSearch): Omit<WoQueryFilters, "status" | "page" | "pageSize"> {
  return {
    q: search.q,
    type: search.type,
    assigneeId: search.assignee,
    dateField: search.from || search.to ? search.dateField : undefined,
    from: search.from,
    to: search.to,
  };
}

/** Isi kartu WO (papan & daftar HP). */
export function WoCardBody({ wo }: { wo: WoListItem }) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-slate-700">{wo.code}</span>
        <WoPriorityBadge priority={wo.priority} />
      </div>
      <p className="mt-1 line-clamp-2 font-medium text-slate-900">{wo.title}</p>
      <div className="mt-1.5">
        <WoTypeBadge type={wo.type} />
      </div>
      <div className="mt-2 space-y-0.5 text-[11px] text-slate-500">
        <p className="flex items-center gap-1 truncate">
          <UserRound className="size-3 shrink-0" /> {assigneeNames(wo.assignees)}
        </p>
        <p className="flex items-center gap-1">
          <CalendarDays className="size-3 shrink-0" /> {wo.scheduledDate ? `Jadwal ${formatDate(wo.scheduledDate)}` : `Dibuat ${formatDateTime(wo.createdAt)}`}
        </p>
      </div>
    </>
  );
}

function WoFilters({ search, perms, view }: { search: WoSearch; perms: WoPermissions; view: "board" | "table" }) {
  const setSearch = useSetSearch(search);
  const options = useQuery({ ...woOptionsQuery, enabled: perms.viewAll });
  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);

  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  const hasFilter = Boolean(search.q || search.type || search.assignee || search.from || search.to || (view === "table" && search.status));

  return (
    <Card className="mb-4 flex flex-wrap items-end gap-2 p-3">
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nomor WO, judul, pelanggan…" className="pl-8" aria-label="Cari work order" />
      </div>
      <Select className="w-full sm:w-44" aria-label="Jenis WO" value={search.type ?? ""} onChange={(e) => setSearch({ type: (e.target.value || undefined) as WoSearch["type"] })}>
        <option value="">Semua jenis</option>
        {WO_TYPES.map((t) => (
          <option key={t} value={t}>
            {WO_TYPE_LABELS[t]}
          </option>
        ))}
      </Select>
      {perms.viewAll && (
        <Select className="w-full sm:w-44" aria-label="Teknisi" value={search.assignee ?? ""} onChange={(e) => setSearch({ assignee: e.target.value || undefined })}>
          <option value="">Semua teknisi</option>
          {(options.data?.technicians ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      )}
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <Select
          className="w-full sm:w-36"
          aria-label="Jenis tanggal"
          value={search.dateField ?? "created"}
          onChange={(e) => setSearch({ dateField: e.target.value === "scheduled" ? "scheduled" : undefined })}
        >
          <option value="created">Tanggal dibuat</option>
          <option value="scheduled">Tanggal jadwal</option>
        </Select>
        <Input type="date" className="w-[calc(50%-0.25rem)] sm:w-36" aria-label="Dari tanggal" value={search.from ?? ""} max={search.to} onChange={(e) => setSearch({ from: e.target.value || undefined })} />
        <Input type="date" className="w-[calc(50%-0.25rem)] sm:w-36" aria-label="Sampai tanggal" value={search.to ?? ""} min={search.from} onChange={(e) => setSearch({ to: e.target.value || undefined })} />
      </div>
      {hasFilter && (
        <Button
          variant="ghost"
          size="sm"
          className="h-9"
          onClick={() => {
            setQ("");
            setSearch({ q: undefined, type: undefined, assignee: undefined, dateField: undefined, from: undefined, to: undefined, status: undefined });
          }}
        >
          <FilterX className="size-4" /> Reset
        </Button>
      )}
    </Card>
  );
}

function WoBoardView({ search }: { search: WoSearch }) {
  const setSearch = useSetSearch(search);
  const board = useQuery(woBoardQuery(baseFilters(search)));

  if (board.isPending) return <LoadingBlock />;
  if (board.isError) return <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />;

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 lg:-mx-8 lg:px-8">
      <div className={cn("flex min-w-max gap-3", board.isFetching && "opacity-70")}>
        {board.data.columns.map((col) => (
          <section key={col.status} className="flex w-72 shrink-0 flex-col rounded-xl bg-slate-100/80" aria-label={WO_STATUS_LABELS[col.status]}>
            <header className="flex items-center justify-between px-3 py-2.5">
              <WoStatusBadge status={col.status} />
              <span className="text-xs font-medium tabular-nums text-slate-500">{col.total}</span>
            </header>
            <div className="flex max-h-[calc(100vh-17rem)] min-h-24 flex-col gap-2 overflow-y-auto px-2 pb-2">
              {col.items.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-slate-400">Kosong</p>
              ) : (
                col.items.map((wo) => (
                  <Link
                    key={wo.id}
                    to="/work-orders/$woId"
                    params={{ woId: wo.id }}
                    className="block rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-xs transition-colors hover:border-brand-300"
                  >
                    <WoCardBody wo={wo} />
                  </Link>
                ))
              )}
              {col.total > col.items.length && (
                <button className="rounded-md px-2 py-1.5 text-xs font-medium text-brand-700 hover:bg-white" onClick={() => setSearch({ view: "table", status: col.status })}>
                  +{col.total - col.items.length} lainnya — buka tampilan tabel
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function WoTableView({ search }: { search: WoSearch }) {
  const setSearch = useSetSearch(search);
  const page = search.page ?? 1;
  const list = useQuery(woListQuery({ ...baseFilters(search), status: search.status, page, pageSize: PAGE_SIZE }));

  if (list.isPending) return <LoadingBlock />;
  if (list.isError) return <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />;

  const { items, total, counts } = list.data;
  const all = WO_STATUSES.reduce((n, s) => n + counts[s], 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const chip = (status: WoSearch["status"], label: string, n: number) => (
    <button
      key={status ?? "all"}
      onClick={() => setSearch({ status })}
      className={cn(
        "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
        search.status === status ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
      )}
    >
      {label} <span className="tabular-nums opacity-75">{n}</span>
    </button>
  );

  return (
    <div className={cn("space-y-3", list.isFetching && "opacity-70")}>
      <div className="flex flex-wrap gap-2">
        {chip(undefined, "Semua", all)}
        {WO_STATUSES.map((s) => chip(s, WO_STATUS_LABELS[s], counts[s]))}
      </div>

      {items.length === 0 ? (
        <EmptyState icon={<ClipboardList className="size-8" />} title="Tidak ada work order">
          Tidak ada work order yang cocok dengan filter ini.
        </EmptyState>
      ) : (
        <>
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Nomor</th>
                  <th className="px-4 py-2.5">Pekerjaan</th>
                  <th className="px-4 py-2.5">Jenis</th>
                  <th className="px-4 py-2.5">Teknisi</th>
                  <th className="px-4 py-2.5">Jadwal</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((wo) => (
                  <tr key={wo.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">{wo.code}</td>
                    <td className="px-4 py-2.5">
                      <Link to="/work-orders/$woId" params={{ woId: wo.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {wo.title}
                      </Link>
                      {wo.customerName && (
                        <p className="text-xs text-slate-500">
                          {wo.customerCode} · {wo.customerName}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <WoTypeBadge type={wo.type} />
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{assigneeNames(wo.assignees)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{formatDate(wo.scheduledDate)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <WoStatusBadge status={wo.status} />
                        <WoPriorityBadge priority={wo.priority} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <div className="space-y-2 md:hidden">
            {items.map((wo) => (
              <Link key={wo.id} to="/work-orders/$woId" params={{ woId: wo.id }} className="block rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-xs">
                <div className="mb-1.5">
                  <WoStatusBadge status={wo.status} />
                </div>
                <WoCardBody wo={wo} />
              </Link>
            ))}
          </div>
        </>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-2 text-sm text-slate-600">
          <span>
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} dari {total}
          </span>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setSearch({ page: page - 1 > 1 ? page - 1 : undefined }, { keepPage: true })}>
              <ChevronLeft className="size-4" /> Sebelumnya
            </Button>
            <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setSearch({ page: page + 1 }, { keepPage: true })}>
              Berikutnya <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkOrdersPage({ search }: { search: WoSearch }) {
  const { perms } = useWoPermissions();
  const setSearch = useSetSearch(search);
  const view = search.view ?? "board";

  if (!perms) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  const canCreate = perms.createTypes.length > 0;

  return (
    <Page>
      <PageHeader
        title="Work Order"
        description="Pemasangan baru, pembangunan RK/ODP, gangguan, cabut, pindah alamat, dan ganti perangkat."
        actions={
          <>
            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label="Tampilan">
              <Button variant={view === "board" ? "secondary" : "ghost"} size="sm" onClick={() => setSearch({ view: undefined, status: undefined, page: undefined })}>
                <Kanban className="size-4" /> Papan
              </Button>
              <Button variant={view === "table" ? "secondary" : "ghost"} size="sm" onClick={() => setSearch({ view: "table" })}>
                <Table2 className="size-4" /> Tabel
              </Button>
            </div>
            {canCreate && (
              <Link to="/work-orders/new" search={{}} className={buttonClass("primary")}>
                <Plus className="size-4" /> Buat WO
              </Link>
            )}
          </>
        }
      />
      <WoFilters search={search} perms={perms} view={view} />
      {view === "board" ? <WoBoardView search={search} /> : <WoTableView search={search} />}
    </Page>
  );
}
