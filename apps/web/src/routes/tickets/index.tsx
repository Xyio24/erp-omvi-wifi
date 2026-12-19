/**
 * Menu Tiket (helpdesk): keluhan pelanggan sebagai papan per status atau daftar (urut SLA), tag SLA
 * (sisa waktu / terlambat), filter, dan tombol "Tiket baru".
 * Tata letak "List" (rencana 6): h1 ringkas, satu tombol terisi, FilterBar kaca, lalu papan atau DataTable.
 * Di HP tampilan bawaan adalah daftar.
 */
import { TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, TICKET_STATUSES } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Board, BOARD_CARD_CLASS } from "../../components/board/board";
import { mapQuery } from "../../components/board/query-helpers";
import { useListView, ViewToggle } from "../../components/board/view-toggle";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  ErrorBlock,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  LoadingState,
  PageHeader,
  Pagination,
  QuerySelect,
  Select,
  STRETCHED_LINK,
  type Column,
  type FilterChip,
} from "../../components/ui";
import { cn } from "../../lib/cn";
import { ticketBoardQuery, ticketListQuery, ticketOptionsQuery, type TicketQueryFilters } from "../../lib/queries";
import type { TicketListItem } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { formatDateTime } from "../../lib/utils";
import { NewTicketDialog } from "./new-dialog";
import { SlaBadge, TicketPriorityBadge, TicketStatusBadge, ticketStatusMeta, useTicketPermissions, type TicketSearch } from "./shared";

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

/** Jumlah filter aktif selain pencarian teks. */
function activeFilterCount(search: TicketSearch): number {
  return [search.priority, search.category, search.assignee, search.mine, search.breached, search.status].filter(Boolean).length;
}

/** Isi kartu tiket di papan. */
function TicketCardBody({ t }: { t: TicketListItem }) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-ink-muted">{t.code}</span>
        <TicketPriorityBadge priority={t.priority} />
      </div>
      <p className="mt-1 line-clamp-2 font-medium text-ink">{t.subject}</p>
      <p className="mt-0.5 truncate text-xs text-ink-muted">
        {TICKET_CATEGORY_LABELS[t.category]}
        {t.customerName ? ` · ${t.customerName}` : ""}
      </p>
      {t.sla.tone !== "none" && (
        <div className="mt-2">
          <SlaBadge sla={t.sla} />
        </div>
      )}
      <p className="mt-2 flex items-center gap-1 truncate text-xs text-ink-muted">
        {/* UserRound: penanggung jawab tiket */}
        <UserRound className="size-3.5 shrink-0" aria-hidden /> {t.assigneeName ?? "Belum ada penanggung jawab"}
      </p>
    </>
  );
}

const TICKET_COLUMNS: readonly Column<TicketListItem>[] = [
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
          {TICKET_CATEGORY_LABELS[t.category]}
          {t.customerName ? ` · ${t.customerCode} ${t.customerName}` : ""}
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
  { key: "code", header: "Nomor", cell: (t) => <span className="font-mono text-xs font-semibold whitespace-nowrap">{t.code}</span> },
  { key: "sla", header: "SLA", cell: (t) => (t.sla.tone === "none" ? <span className="text-ink-muted">–</span> : <SlaBadge sla={t.sla} />) },
  { key: "assignee", header: "Penanggung jawab", cell: (t) => t.assigneeName ?? "Belum ditentukan" },
  { key: "created", header: "Dibuat", cell: (t) => <span className="whitespace-nowrap">{formatDateTime(t.createdAt)}</span> },
];

export function TicketsPage({ search }: { search: TicketSearch }) {
  const { perms } = useTicketPermissions();
  const setSearch = useSetSearch(search);
  const [creating, setCreating] = useState(false);
  const view = useListView(search.view);
  const page = search.page ?? 1;

  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);
  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  const canView = Boolean(perms && (perms.viewAll || perms.viewAssigned));
  const board = useQuery({ ...ticketBoardQuery(baseFilters(search)), enabled: canView && view === "board" });
  const list = useQuery(ticketListQuery({ ...baseFilters(search), status: search.status, sort: "sla", page, pageSize: PAGE_SIZE }, canView && view === "table"));
  const options = useQuery({ ...ticketOptionsQuery, enabled: Boolean(perms?.viewAll) });

  if (!perms) {
    return (
      <Page>
        <LoadingState label="Memuat akses…" />
      </Page>
    );
  }
  if (!canView) {
    return (
      <Page>
        <ForbiddenState page message="Menu Tiket hanya untuk admin, kasir, NOC, teknisi (tiket work order miliknya), super admin, dan owner." />
      </Page>
    );
  }

  const filterCount = activeFilterCount(search);
  const clearFilters = () => {
    setQ("");
    setSearch({ q: undefined, priority: undefined, category: undefined, assignee: undefined, mine: undefined, breached: undefined, status: undefined });
  };

  const counts = list.data?.counts;
  const chips: FilterChip[] =
    view === "table" && counts
      ? [
          { key: "all", label: `Semua ${TICKET_STATUSES.reduce((n, s) => n + counts[s], 0)}`, pressed: !search.status, onToggle: () => setSearch({ status: undefined }) },
          ...TICKET_STATUSES.map((s) => ({ key: s, label: `${TICKET_STATUS_LABELS[s]} ${counts[s]}`, pressed: search.status === s, onToggle: () => setSearch({ status: search.status === s ? undefined : s }) })),
        ]
      : [];
  const resultTotal = view === "table" ? list.data?.total : board.data?.columns.reduce((n, c) => n + c.total, 0);

  const emptyView =
    filterCount > 0 ? (
      <EmptyState title="Tidak ada hasil untuk filter ini">Ubah atau hapus filter di atas.</EmptyState>
    ) : search.q ? (
      <FilteredEmptyState onClearFilter={clearFilters} />
    ) : (
      <EmptyState title="Belum ada tiket">{perms.manage ? "Keluhan pelanggan yang dicatat akan muncul di sini." : "Belum ada tiket yang terhubung ke work order Anda."}</EmptyState>
    );

  return (
    <Page>
      <PageHeader
        title="Tiket"
        description={perms.manage ? "Keluhan pelanggan: catat, tugaskan, pantau target penyelesaian (SLA), dan buat work order gangguan." : "Tiket yang terhubung ke work order Anda (hanya baca)."}
        actions={
          <>
            <ViewToggle value={view} onChange={(v) => setSearch({ view: v, status: undefined })} />
            {perms.manage && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-4" aria-hidden /> Tiket baru
              </Button>
            )}
          </>
        }
      />

      <FilterBar
        search={{ label: "Cari tiket", value: q, onChange: setQ, placeholder: "Cari nomor tiket, subjek, pelanggan…" }}
        chips={chips}
        activeCount={filterCount}
        onClear={clearFilters}
        resultCount={resultTotal === undefined ? undefined : `${resultTotal} tiket`}
        filters={
          <>
            <Field label="Kategori" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.category ?? ""} onChange={(e) => setSearch({ category: (e.target.value || undefined) as TicketSearch["category"] })}>
                  <option value="">Semua kategori</option>
                  {TICKET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {TICKET_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Prioritas" className="w-full sm:w-40">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.priority ?? ""} onChange={(e) => setSearch({ priority: (e.target.value || undefined) as TicketSearch["priority"] })}>
                  <option value="">Semua prioritas</option>
                  {TICKET_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {TICKET_PRIORITY_LABELS[p]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {perms.viewAll && (
              <Field label="Penanggung jawab" className="w-full sm:w-48">
                {(id) => (
                  <QuerySelect
                    id={id}
                    controlSize="sm"
                    query={mapQuery(options, (o) => o.handlers)}
                    placeholder="Semua penanggung jawab"
                    emptyLabel="Belum ada penanggung jawab"
                    optionValue={(h) => h.id}
                    optionLabel={(h) => h.name}
                    value={search.assignee ?? ""}
                    onChange={(e) => setSearch({ assignee: e.target.value || undefined, mine: undefined })}
                  />
                )}
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-x-4 sm:h-9">
              {perms.viewAll && <Checkbox checked={Boolean(search.mine)} onChange={(e) => setSearch({ mine: e.target.checked || undefined, assignee: undefined })} label="Tiket saya" />}
              <Checkbox checked={Boolean(search.breached)} onChange={(e) => setSearch({ breached: e.target.checked || undefined })} label="Terlambat saja" />
            </div>
          </>
        }
      />

      {view === "board" ? (
        board.isPending ? (
          <LoadingState label="Memuat papan tiket…" rows={4} />
        ) : board.isError ? (
          <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />
        ) : (
          <Board
            label="Papan tiket"
            lanes={board.data.columns.map((c) => ({ key: c.status, meta: ticketStatusMeta(c.status), total: c.total, items: c.items }))}
            itemKey={(t) => t.id}
            renderItem={(t) => (
              <Link to="/tickets/$ticketId" params={{ ticketId: t.id }} className={BOARD_CARD_CLASS}>
                <TicketCardBody t={t} />
              </Link>
            )}
            onShowMore={(status) => setSearch({ view: "table", status: status as TicketSearch["status"] })}
            busy={board.isFetching}
            empty={emptyView}
          />
        )
      ) : (
        <div aria-busy={list.isFetching || undefined} className={cn("transition-opacity", list.isFetching && !list.isPending && "opacity-70")}>
          <DataTable
            label="Daftar tiket"
            columns={TICKET_COLUMNS}
            rows={list.data?.items}
            rowKey={(t) => t.id}
            loading={list.isPending}
            error={list.isError ? list.error : undefined}
            onRetry={() => void list.refetch()}
            interactiveRows
            empty={emptyView}
            pagination={
              list.data && list.data.total > PAGE_SIZE ? (
                <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPageChange={(p) => setSearch({ page: p > 1 ? p : undefined }, { keepPage: true })} />
              ) : undefined
            }
          />
        </div>
      )}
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
