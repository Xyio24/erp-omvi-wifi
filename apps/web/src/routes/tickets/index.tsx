/**
 * Menu Tiket (helpdesk): daftar keluhan pelanggan dengan papan kanban per status dan tampilan tabel,
 * badge SLA (sisa waktu / terlambat), filter, dan tombol "Tiket baru".
 */
import { TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, TICKET_STATUSES } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ChevronLeft, ChevronRight, FilterX, Kanban, LifeBuoy, Plus, Search, Table2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Button, Card, Checkbox, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Select } from "../../components/ui";
import { ticketBoardQuery, ticketListQuery, ticketOptionsQuery, type TicketQueryFilters } from "../../lib/queries";
import type { TicketListItem } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDateTime } from "../../lib/utils";
import { NewTicketDialog } from "./new-dialog";
import { SlaBadge, TicketPriorityBadge, TicketStatusBadge, useTicketPermissions, type TicketSearch } from "./shared";

const PAGE_SIZE = 20;

function cleanSearch(s: TicketSearch): TicketSearch {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== "" && v !== false)) as TicketSearch;
}

function useSetSearch(search: TicketSearch) {
  const navigate = useNavigate();
  return (patch: Partial<TicketSearch>, opts: { keepPage?: boolean } = {}) =>
    void navigate({ to: "/tickets", search: cleanSearch({ ...search, ...(opts.keepPage ? {} : { page: undefined }), ...patch }), replace: true });
}

/** Filter API dari parameter URL (tanpa status & halaman). */
function baseFilters(search: TicketSearch): Omit<TicketQueryFilters, "status" | "page" | "pageSize" | "sort"> {
  return {
    q: search.q,
    priority: search.priority,
    category: search.category,
    assigneeId: search.assignee,
    mine: search.mine ? "1" : undefined,
    breached: search.breached ? "1" : undefined,
  };
}

/** Isi kartu tiket (papan & daftar HP). */
export function TicketCardBody({ t }: { t: TicketListItem }) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-slate-700">{t.code}</span>
        <TicketPriorityBadge priority={t.priority} />
      </div>
      <p className="mt-1 line-clamp-2 font-medium text-slate-900">{t.subject}</p>
      <p className="mt-0.5 truncate text-xs text-slate-500">
        {TICKET_CATEGORY_LABELS[t.category]}
        {t.customerName ? ` · ${t.customerName}` : ""}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <SlaBadge sla={t.sla} />
      </div>
      <p className="mt-2 flex items-center gap-1 truncate text-[11px] text-slate-500">
        <UserRound className="size-3 shrink-0" /> {t.assigneeName ?? "Belum ada penanggung jawab"}
      </p>
    </>
  );
}

function TicketFilters({ search, view, viewAll }: { search: TicketSearch; view: "board" | "table"; viewAll: boolean }) {
  const setSearch = useSetSearch(search);
  const options = useQuery({ ...ticketOptionsQuery, enabled: viewAll });
  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);

  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  const hasFilter = Boolean(search.q || search.priority || search.category || search.assignee || search.mine || search.breached || (view === "table" && search.status));

  return (
    <Card className="mb-4 flex flex-wrap items-end gap-2 p-3">
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nomor tiket, subjek, pelanggan…" className="pl-8" aria-label="Cari tiket" />
      </div>
      <Select className="w-full sm:w-44" aria-label="Kategori" value={search.category ?? ""} onChange={(e) => setSearch({ category: (e.target.value || undefined) as TicketSearch["category"] })}>
        <option value="">Semua kategori</option>
        {TICKET_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {TICKET_CATEGORY_LABELS[c]}
          </option>
        ))}
      </Select>
      <Select className="w-full sm:w-40" aria-label="Prioritas" value={search.priority ?? ""} onChange={(e) => setSearch({ priority: (e.target.value || undefined) as TicketSearch["priority"] })}>
        <option value="">Semua prioritas</option>
        {TICKET_PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {TICKET_PRIORITY_LABELS[p]}
          </option>
        ))}
      </Select>
      {viewAll && (
        <Select className="w-full sm:w-44" aria-label="Penanggung jawab" value={search.assignee ?? ""} onChange={(e) => setSearch({ assignee: e.target.value || undefined, mine: undefined })}>
          <option value="">Semua penanggung jawab</option>
          {(options.data?.handlers ?? []).map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
            </option>
          ))}
        </Select>
      )}
      {viewAll && <Checkbox checked={Boolean(search.mine)} onChange={(e) => setSearch({ mine: e.target.checked || undefined, assignee: undefined })} label="Tiket saya" />}
      <Checkbox checked={Boolean(search.breached)} onChange={(e) => setSearch({ breached: e.target.checked || undefined })} label="Terlambat saja" />
      {hasFilter && (
        <Button
          variant="ghost"
          size="sm"
          className="h-9"
          onClick={() => {
            setQ("");
            setSearch({ q: undefined, priority: undefined, category: undefined, assignee: undefined, mine: undefined, breached: undefined, status: undefined });
          }}
        >
          <FilterX className="size-4" /> Reset
        </Button>
      )}
    </Card>
  );
}

function TicketBoardView({ search }: { search: TicketSearch }) {
  const setSearch = useSetSearch(search);
  const board = useQuery(ticketBoardQuery(baseFilters(search)));

  if (board.isPending) return <LoadingBlock />;
  if (board.isError) return <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />;

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 lg:-mx-8 lg:px-8">
      <div className={cn("flex min-w-max gap-3", board.isFetching && "opacity-70")}>
        {board.data.columns.map((col) => (
          <section key={col.status} className="flex w-72 shrink-0 flex-col rounded-xl bg-slate-100/80" aria-label={TICKET_STATUS_LABELS[col.status]}>
            <header className="flex items-center justify-between px-3 py-2.5">
              <TicketStatusBadge status={col.status} />
              <span className="text-xs font-medium tabular-nums text-slate-500">{col.total}</span>
            </header>
            <div className="flex max-h-[calc(100vh-17rem)] min-h-24 flex-col gap-2 overflow-y-auto px-2 pb-2">
              {col.items.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-slate-400">Kosong</p>
              ) : (
                col.items.map((t) => (
                  <Link
                    key={t.id}
                    to="/tickets/$ticketId"
                    params={{ ticketId: t.id }}
                    className={cn(
                      "block rounded-lg border bg-white p-3 text-sm shadow-xs transition-colors hover:border-brand-300",
                      t.sla.tone === "breach" ? "border-red-300" : "border-slate-200",
                    )}
                  >
                    <TicketCardBody t={t} />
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

function TicketTableView({ search }: { search: TicketSearch }) {
  const setSearch = useSetSearch(search);
  const page = search.page ?? 1;
  const list = useQuery(ticketListQuery({ ...baseFilters(search), status: search.status, sort: "sla", page, pageSize: PAGE_SIZE }));

  if (list.isPending) return <LoadingBlock />;
  if (list.isError) return <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />;

  const { items, total, counts } = list.data;
  const all = TICKET_STATUSES.reduce((n, s) => n + counts[s], 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const chip = (status: TicketSearch["status"], label: string, n: number) => (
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
        {TICKET_STATUSES.map((s) => chip(s, TICKET_STATUS_LABELS[s], counts[s]))}
      </div>

      {items.length === 0 ? (
        <EmptyState icon={<LifeBuoy className="size-8" />} title="Tidak ada tiket">
          Tidak ada tiket yang cocok dengan filter ini.
        </EmptyState>
      ) : (
        <>
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Nomor</th>
                  <th className="px-4 py-2.5">Keluhan</th>
                  <th className="px-4 py-2.5">Penanggung jawab</th>
                  <th className="px-4 py-2.5">Dibuat</th>
                  <th className="px-4 py-2.5">SLA</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">{t.code}</td>
                    <td className="px-4 py-2.5">
                      <Link to="/tickets/$ticketId" params={{ ticketId: t.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {t.subject}
                      </Link>
                      <p className="text-xs text-slate-500">
                        {TICKET_CATEGORY_LABELS[t.category]}
                        {t.customerName ? ` · ${t.customerCode} ${t.customerName}` : ""}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{t.assigneeName ?? "–"}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{formatDateTime(t.createdAt)}</td>
                    <td className="px-4 py-2.5">
                      <SlaBadge sla={t.sla} />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <TicketStatusBadge status={t.status} />
                        <TicketPriorityBadge priority={t.priority} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <div className="space-y-2 md:hidden">
            {items.map((t) => (
              <Link key={t.id} to="/tickets/$ticketId" params={{ ticketId: t.id }} className="block rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-xs">
                <div className="mb-1.5">
                  <TicketStatusBadge status={t.status} />
                </div>
                <TicketCardBody t={t} />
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

export function TicketsPage({ search }: { search: TicketSearch }) {
  const { perms } = useTicketPermissions();
  const setSearch = useSetSearch(search);
  const [creating, setCreating] = useState(false);
  const view = search.view ?? "board";

  if (!perms) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (!perms.viewAll && !perms.viewAssigned) {
    return (
      <Page>
        <EmptyState icon={<AlertTriangle className="size-8" />} title="Tidak punya akses">
          Menu Tiket hanya untuk admin, kasir, NOC, teknisi (tiket work order miliknya), super admin & owner.
        </EmptyState>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Tiket"
        description={perms.manage ? "Keluhan pelanggan: catat, tugaskan, pantau target penyelesaian (SLA), dan buat work order gangguan." : "Tiket yang terhubung ke work order Anda (hanya baca)."}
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
            {perms.manage && (
              <Button onClick={() => setCreating(true)}>
                <Plus className="size-4" /> Tiket baru
              </Button>
            )}
          </>
        }
      />
      <TicketFilters search={search} view={view} viewAll={perms.viewAll} />
      {view === "board" ? <TicketBoardView search={search} /> : <TicketTableView search={search} />}
      {(creating || search.customer) && perms.manage && (
        <NewTicketDialog
          customerId={search.customer}
          onClose={() => {
            setCreating(false);
            if (search.customer) setSearch({ customer: undefined });
          }}
        />
      )}
    </Page>
  );
}
