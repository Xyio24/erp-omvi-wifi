/**
 * Menu Work Order (pengganti sheet "Shet Wo RK/ODP", "WO.Pasng Baru" & "Jadwal New"):
 * papan per status atau daftar, filter, dan tombol buat WO.
 * Teknisi hanya melihat WO yang ditugaskan kepadanya (dibatasi API).
 * Tata letak "List" (rencana 6): h1 ringkas, satu tombol terisi, FilterBar kaca, lalu papan atau DataTable.
 * Di HP tampilan bawaan adalah daftar.
 */
import { canUseWorkOrders, WO_PRIORITY_LABELS, WO_STATUS_LABELS, WO_STATUSES, WO_TYPE_LABELS, WO_TYPES } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarDays, Plus, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Board, BOARD_CARD_CLASS } from "../../components/board/board";
import { PriorityTag } from "../../components/board/priority-tag";
import { mapQuery } from "../../components/board/query-helpers";
import { useListView, ViewToggle } from "../../components/board/view-toggle";
import { Page } from "../../components/layout/app-shell";
import {
  buttonClass,
  DataTable,
  EmptyState,
  ErrorBlock,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  Input,
  LoadingState,
  PageHeader,
  Pagination,
  QuerySelect,
  Select,
  StatusTag,
  STRETCHED_LINK,
  type Column,
  type FilterChip,
} from "../../components/ui";
import { cn } from "../../lib/cn";
import { woBoardQuery, woListQuery, woOptionsQuery, type WoQueryFilters } from "../../lib/queries";
import type { WoListItem } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { formatDate, formatDateTime } from "../../lib/utils";
import { assigneeNames, useWoPermissions, woStatusMeta, type WoSearch } from "./shared";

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

/** Jumlah filter aktif selain pencarian teks. */
function activeFilterCount(search: WoSearch): number {
  return [search.type, search.assignee, search.from || search.to, search.status].filter(Boolean).length;
}

/** Isi kartu WO di papan. */
function WoCardBody({ wo }: { wo: WoListItem }) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-ink-muted">{wo.code}</span>
        <PriorityTag priority={wo.priority} label={WO_PRIORITY_LABELS[wo.priority]} />
      </div>
      <p className="mt-1 line-clamp-2 font-medium text-ink">{wo.title}</p>
      <p className="mt-0.5 text-xs text-ink-muted">{WO_TYPE_LABELS[wo.type]}</p>
      <div className="mt-2 space-y-0.5 text-xs text-ink-muted">
        <p className="flex items-center gap-1 truncate">
          {/* UserRound: teknisi yang ditugaskan; CalendarDays: tanggal jadwal/dibuat */}
          <UserRound className="size-3.5 shrink-0" aria-hidden /> {assigneeNames(wo.assignees)}
        </p>
        <p className="flex items-center gap-1">
          <CalendarDays className="size-3.5 shrink-0" aria-hidden /> {wo.scheduledDate ? `Jadwal ${formatDate(wo.scheduledDate)}` : `Dibuat ${formatDateTime(wo.createdAt)}`}
        </p>
      </div>
    </>
  );
}

const WO_COLUMNS: readonly Column<WoListItem>[] = [
  {
    key: "title",
    header: "Pekerjaan",
    mobile: "title",
    cell: (wo) => (
      <div className="min-w-0">
        <Link to="/work-orders/$woId" params={{ woId: wo.id }} className={cn("inline-flex items-center font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)}>
          {wo.title}
        </Link>
        {wo.customerName && (
          <p className="text-xs font-normal text-ink-muted">
            {wo.customerCode} · {wo.customerName}
          </p>
        )}
      </div>
    ),
  },
  {
    key: "status",
    header: "Status",
    mobile: "title",
    cell: (wo) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusTag meta={woStatusMeta(wo.status)} />
        <PriorityTag priority={wo.priority} label={WO_PRIORITY_LABELS[wo.priority]} />
      </div>
    ),
  },
  { key: "code", header: "Nomor", cell: (wo) => <span className="font-mono text-xs font-semibold whitespace-nowrap">{wo.code}</span> },
  { key: "type", header: "Jenis", cell: (wo) => WO_TYPE_LABELS[wo.type] },
  { key: "assignee", header: "Teknisi", cell: (wo) => assigneeNames(wo.assignees) },
  { key: "scheduled", header: "Jadwal", cell: (wo) => <span className="whitespace-nowrap">{wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan"}</span> },
];

export function WorkOrdersPage({ search }: { search: WoSearch }) {
  const { perms } = useWoPermissions();
  const setSearch = useSetSearch(search);
  const view = useListView(search.view);
  const page = search.page ?? 1;

  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);
  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  // Kasir tidak punya menu Work Order (hanya "buat WO dari tiket"): ForbiddenState tanpa permintaan 403
  const canUse = perms ? canUseWorkOrders(perms) : false;
  const board = useQuery({ ...woBoardQuery(baseFilters(search)), enabled: canUse && view === "board" });
  const list = useQuery({ ...woListQuery({ ...baseFilters(search), status: search.status, page, pageSize: PAGE_SIZE }), enabled: canUse && view === "table" });
  const options = useQuery({ ...woOptionsQuery, enabled: Boolean(perms?.viewAll) });

  if (!perms) {
    return (
      <Page>
        <LoadingState label="Memuat akses…" />
      </Page>
    );
  }
  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Work Order" />
        <ForbiddenState message="Menu Work Order hanya untuk admin, NOC, teknisi, sales (WO dari lead miliknya), super admin, dan owner." />
      </Page>
    );
  }
  const canCreate = perms.createTypes.length > 0;
  const filterCount = activeFilterCount(search);
  const clearFilters = () => {
    setQ("");
    setSearch({ q: undefined, type: undefined, assignee: undefined, dateField: undefined, from: undefined, to: undefined, status: undefined });
  };

  const counts = list.data?.counts;
  const chips: FilterChip[] =
    view === "table" && counts
      ? [
          { key: "all", label: `Semua ${WO_STATUSES.reduce((n, s) => n + counts[s], 0)}`, pressed: !search.status, onToggle: () => setSearch({ status: undefined }) },
          ...WO_STATUSES.map((s) => ({ key: s, label: `${WO_STATUS_LABELS[s]} ${counts[s]}`, pressed: search.status === s, onToggle: () => setSearch({ status: search.status === s ? undefined : s }) })),
        ]
      : [];
  const resultTotal = view === "table" ? list.data?.total : board.data?.columns.reduce((n, c) => n + c.total, 0);

  const emptyView =
    filterCount > 0 ? (
      <EmptyState title="Tidak ada hasil untuk filter ini">Ubah atau hapus filter di atas.</EmptyState>
    ) : search.q ? (
      <FilteredEmptyState onClearFilter={clearFilters} />
    ) : (
      <EmptyState title="Belum ada work order">{perms.viewAll ? "Work order pemasangan, gangguan, dan pembangunan jaringan akan muncul di sini." : "Belum ada work order yang ditugaskan kepada Anda."}</EmptyState>
    );

  return (
    <Page>
      <PageHeader
        title="Work Order"
        description="Pemasangan baru, pembangunan RK/ODP, gangguan, cabut, pindah alamat, dan ganti perangkat."
        actions={
          <>
            <ViewToggle value={view} onChange={(v) => setSearch({ view: v, status: undefined })} />
            {canCreate && (
              <Link to="/work-orders/new" search={{}} className={buttonClass("primary", "sm")}>
                <Plus className="size-4" aria-hidden /> Buat WO
              </Link>
            )}
          </>
        }
      />

      <FilterBar
        search={{ label: "Cari work order", value: q, onChange: setQ, placeholder: "Cari nomor WO, judul, pelanggan…" }}
        chips={chips}
        activeCount={filterCount}
        onClear={clearFilters}
        resultCount={resultTotal === undefined ? undefined : `${resultTotal} work order`}
        filters={
          <>
            <Field label="Jenis WO" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.type ?? ""} onChange={(e) => setSearch({ type: (e.target.value || undefined) as WoSearch["type"] })}>
                  <option value="">Semua jenis</option>
                  {WO_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {WO_TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {perms.viewAll && (
              <Field label="Teknisi" className="w-full sm:w-44">
                {(id) => (
                  <QuerySelect
                    id={id}
                    controlSize="sm"
                    query={mapQuery(options, (o) => o.technicians)}
                    placeholder="Semua teknisi"
                    emptyLabel="Belum ada teknisi"
                    optionValue={(t) => t.id}
                    optionLabel={(t) => t.name}
                    value={search.assignee ?? ""}
                    onChange={(e) => setSearch({ assignee: e.target.value || undefined })}
                  />
                )}
              </Field>
            )}
            <Field label="Jenis tanggal" className="w-full sm:w-40">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.dateField ?? "created"} onChange={(e) => setSearch({ dateField: e.target.value === "scheduled" ? "scheduled" : undefined })}>
                  <option value="created">Tanggal dibuat</option>
                  <option value="scheduled">Tanggal jadwal</option>
                </Select>
              )}
            </Field>
            <Field label="Dari tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" controlSize="sm" value={search.from ?? ""} max={search.to} onChange={(e) => setSearch({ from: e.target.value || undefined })} />}
            </Field>
            <Field label="Sampai tanggal" className="w-full sm:w-40">
              {(id) => <Input id={id} type="date" controlSize="sm" value={search.to ?? ""} min={search.from} onChange={(e) => setSearch({ to: e.target.value || undefined })} />}
            </Field>
          </>
        }
      />

      {view === "board" ? (
        board.isPending ? (
          <LoadingState label="Memuat papan work order…" rows={4} />
        ) : board.isError ? (
          <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />
        ) : (
          <Board
            label="Papan work order"
            lanes={board.data.columns.map((c) => ({ key: c.status, meta: woStatusMeta(c.status), total: c.total, items: c.items }))}
            itemKey={(wo) => wo.id}
            renderItem={(wo) => (
              <Link to="/work-orders/$woId" params={{ woId: wo.id }} className={BOARD_CARD_CLASS}>
                <WoCardBody wo={wo} />
              </Link>
            )}
            onShowMore={(status) => setSearch({ view: "table", status: status as WoSearch["status"] })}
            busy={board.isFetching}
            empty={emptyView}
          />
        )
      ) : (
        <div aria-busy={list.isFetching || undefined} className={cn("transition-opacity", list.isFetching && !list.isPending && "opacity-70")}>
          <DataTable
            label="Daftar work order"
            columns={WO_COLUMNS}
            rows={list.data?.items}
            rowKey={(wo) => wo.id}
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
    </Page>
  );
}
