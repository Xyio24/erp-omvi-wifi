/**
 * Menu Lead & Sales (pengganti sheet "F. Pem Baru" / Form AE): papan per status atau daftar, filter, dan
 * dialog tambah lead dengan cek coverage ODP. Sales hanya melihat lead miliknya (dibatasi API).
 * Tata letak "List" (rencana 6): h1 ringkas, satu tombol terisi, FilterBar kaca, lalu papan atau DataTable.
 * Di HP tampilan bawaan adalah daftar.
 */
import { defaultLeadSource, LEAD_SOURCE_LABELS, LEAD_SOURCES, LEAD_STATUS_LABELS, LEAD_STATUSES, type LeadScope } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { MapPinOff, Plus, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { Board, BOARD_CARD_CLASS } from "../../components/board/board";
import { mapQuery } from "../../components/board/query-helpers";
import { useListView, ViewToggle } from "../../components/board/view-toggle";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  DataTable,
  Dialog,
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
  Panel,
  QuerySelect,
  Select,
  STRETCHED_LINK,
  type Column,
  type FilterChip,
} from "../../components/ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { leadBoardQuery, leadListQuery, staffQuery, useApiMutation, type LeadQueryFilters } from "../../lib/queries";
import { LEAD_STATUS } from "../../lib/status";
import type { Lead, LeadSaved } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { CoveragePanel } from "./coverage-panel";
import { canSubmitLead, coverageToast, emptyLeadForm, LeadContactFields, LeadDetailFields, leadPayload } from "./lead-fields";
import { closingLabel, formatDate, formatDateTime, formatPhone, LeadStatusBadge, leadSourceLabel, useLeadScope, type LeadSearch } from "./shared";

const PAGE_SIZE = 20;

/** Buang nilai kosong supaya URL tetap rapi. */
function cleanSearch(s: LeadSearch): LeadSearch {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== "")) as LeadSearch;
}

function useSetSearch(search: LeadSearch) {
  const navigate = useNavigate();
  return (patch: Partial<LeadSearch>, opts: { keepPage?: boolean } = {}) =>
    void navigate({ to: "/leads", search: cleanSearch({ ...search, ...(opts.keepPage ? {} : { page: undefined }), ...patch }), replace: true });
}

/** Filter API dari parameter URL (tanpa status & halaman). */
function baseFilters(search: LeadSearch): Omit<LeadQueryFilters, "status" | "page" | "pageSize"> {
  return {
    q: search.q,
    source: search.source,
    closingByStaffId: search.sales,
    dateField: search.from || search.to ? search.dateField : undefined,
    from: search.from,
    to: search.to,
  };
}

/** Jumlah filter aktif selain pencarian teks (untuk tombol "Filter (n)" di HP dan "Hapus filter"). */
function activeFilterCount(search: LeadSearch): number {
  return [search.source, search.sales, search.from || search.to, search.status].filter(Boolean).length;
}

/** Isi kartu lead di papan. */
function LeadCardBody({ lead }: { lead: Lead }) {
  return (
    <>
      <p className="truncate font-medium text-ink">{lead.name}</p>
      <p className="text-xs text-ink-muted tabular-nums">{formatPhone(lead.phone)}</p>
      <p className="mt-1 truncate text-xs text-ink">{lead.packageName ?? lead.packageInterest ?? <span className="text-ink-muted">Paket belum dipilih</span>}</p>
      {!lead.location && (
        // Sales perlu tahu titik rumah belum diisi (coverage belum bisa dicek); ditulis, bukan warna ikon saja
        <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
          <MapPinOff className="size-3.5 shrink-0" aria-hidden /> Titik rumah belum diisi
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-ink-muted">
        <span className="truncate">{closingLabel(lead)}</span>
        <span>{lead.requestedInstallDate ? `Pasang ${formatDate(lead.requestedInstallDate)}` : formatDateTime(lead.submittedAt)}</span>
      </div>
    </>
  );
}

const LEAD_COLUMNS: readonly Column<Lead>[] = [
  {
    key: "name",
    header: "Calon pelanggan",
    mobile: "title",
    cell: (lead) => (
      <div className="min-w-0">
        <Link to="/leads/$leadId" params={{ leadId: lead.id }} className={cn("inline-flex items-center font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)}>
          {lead.name}
        </Link>
        <p className="text-xs font-normal text-ink-muted tabular-nums">{formatPhone(lead.phone)}</p>
      </div>
    ),
  },
  { key: "status", header: "Status", mobile: "title", cell: (lead) => <LeadStatusBadge status={lead.status} /> },
  { key: "submitted", header: "Masuk", cell: (lead) => <span className="whitespace-nowrap">{formatDateTime(lead.submittedAt)}</span> },
  { key: "package", header: "Paket", cell: (lead) => lead.packageName ?? lead.packageInterest ?? "–" },
  { key: "install", header: "Rencana pasang", cell: (lead) => <span className="whitespace-nowrap">{lead.requestedInstallDate ? `Pasang ${formatDate(lead.requestedInstallDate)}` : "Belum dijadwalkan"}</span> },
  { key: "sales", header: "Sales", cell: (lead) => closingLabel(lead) },
  { key: "source", header: "Sumber", mobile: "hidden", cell: (lead) => leadSourceLabel(lead.source) },
];

// ---------------------------------------------------------------------------
// Dialog tambah lead
// ---------------------------------------------------------------------------

function LeadCreateDialog({ scope, onClose }: { scope: LeadScope; onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => emptyLeadForm(defaultLeadSource(scope)));
  const save = useApiMutation({
    fn: () => api<LeadSaved>("/leads", { method: "POST", body: leadPayload(form, scope) }),
    invalidate: [["leads"]],
    success: coverageToast,
    onSuccess: (r) => {
      onClose();
      void navigate({ to: "/leads/$leadId", params: { leadId: r.id } });
    },
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Tambah lead"
      description="Coverage ODP dicek otomatis dari titik rumah."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!canSubmitLead(form)} onClick={() => save.mutate(undefined)}>
            Simpan lead
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <LeadContactFields form={form} setForm={setForm} columns={2} />
        <Panel>
          <h3 className="mb-2 text-sm font-semibold text-ink">Cek coverage</h3>
          <CoveragePanel point={form.location.point} />
        </Panel>
        <LeadDetailFields form={form} setForm={setForm} scope={scope} columns={2} />
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------
export function LeadsPage({ search }: { search: LeadSearch }) {
  const { scope } = useLeadScope();
  const setSearch = useSetSearch(search);
  const [creating, setCreating] = useState(false);
  const view = useListView(search.view);
  const page = search.page ?? 1;

  // Pencarian teks ditunda supaya URL dan API tidak berubah di setiap ketukan
  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);
  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  const ready = scope === "all" || scope === "own";
  const board = useQuery({ ...leadBoardQuery(baseFilters(search)), enabled: ready && view === "board" });
  const list = useQuery({ ...leadListQuery({ ...baseFilters(search), status: search.status, page, pageSize: PAGE_SIZE }), enabled: ready && view === "table" });
  const staffList = useQuery({ ...staffQuery, enabled: scope === "all" });

  if (scope === undefined) {
    return (
      <Page>
        <LoadingState label="Memuat akses…" />
      </Page>
    );
  }
  if (scope === null) {
    return (
      <Page>
        <ForbiddenState page message="Menu Lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner." />
      </Page>
    );
  }

  const filterCount = activeFilterCount(search);
  const clearFilters = () => {
    setQ("");
    setSearch({ q: undefined, source: undefined, sales: undefined, dateField: undefined, from: undefined, to: undefined, status: undefined });
  };
  const salesQuery = mapQuery(staffList, (rows) => rows.filter((s) => s.roles.includes("sales") || s.id === search.sales));

  const counts = list.data?.counts;
  const chips: FilterChip[] =
    view === "table" && counts
      ? [
          { key: "all", label: `Semua ${LEAD_STATUSES.reduce((n, s) => n + counts[s], 0)}`, pressed: !search.status, onToggle: () => setSearch({ status: undefined }) },
          ...LEAD_STATUSES.map((s) => ({ key: s, label: `${LEAD_STATUS_LABELS[s]} ${counts[s]}`, pressed: search.status === s, onToggle: () => setSearch({ status: search.status === s ? undefined : s }) })),
        ]
      : [];
  const resultTotal = view === "table" ? list.data?.total : board.data?.columns.reduce((n, c) => n + c.total, 0);

  const emptyView =
    filterCount > 0 ? (
      <EmptyState title="Tidak ada hasil untuk filter ini">Ubah atau hapus filter di atas.</EmptyState>
    ) : search.q ? (
      <FilteredEmptyState onClearFilter={clearFilters} />
    ) : (
      <EmptyState title="Belum ada lead">Calon pelanggan dari form sales, website, dan CS akan muncul di sini.</EmptyState>
    );

  return (
    <Page>
      <PageHeader
        title="Lead & Sales"
        description={
          scope === "own"
            ? "Calon pelanggan yang Anda input. Lead bisa diubah selama masih berstatus Baru."
            : "Calon pelanggan dari form sales/AE, website, dan CS. Pengganti sheet F. Pem Baru & Form AE."
        }
        actions={
          <>
            <ViewToggle value={view} onChange={(v) => setSearch({ view: v, status: undefined })} />
            <Link to="/leads/new" className={buttonClass("outline", "sm")}>
              {/* Smartphone: form satu kolom untuk sales di lapangan */}
              <Smartphone className="size-4" aria-hidden /> Form cepat
            </Link>
            <Button size="sm" onClick={() => setCreating(true)} className="max-sm:hidden">
              <Plus className="size-4" aria-hidden /> Tambah lead
            </Button>
          </>
        }
      />

      <FilterBar
        search={{ label: "Cari lead", value: q, onChange: setQ, placeholder: "Cari nama, alamat, no. WA…" }}
        chips={chips}
        activeCount={filterCount}
        onClear={clearFilters}
        resultCount={resultTotal === undefined ? undefined : `${resultTotal} lead`}
        filters={
          <>
            <Field label="Sumber" className="w-full sm:w-40">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.source ?? ""} onChange={(e) => setSearch({ source: (e.target.value || undefined) as LeadSearch["source"] })}>
                  <option value="">Semua sumber</option>
                  {LEAD_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {LEAD_SOURCE_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {scope === "all" && (
              <Field label="Sales" className="w-full sm:w-44">
                {(id) => (
                  <QuerySelect
                    id={id}
                    controlSize="sm"
                    query={salesQuery}
                    placeholder="Semua sales"
                    emptyLabel="Belum ada pegawai sales"
                    optionValue={(s) => s.id}
                    optionLabel={(s) => s.name}
                    value={search.sales ?? ""}
                    onChange={(e) => setSearch({ sales: e.target.value || undefined })}
                  />
                )}
              </Field>
            )}
            <Field label="Jenis tanggal" className="w-full sm:w-40">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.dateField ?? "submitted"} onChange={(e) => setSearch({ dateField: e.target.value === "install" ? "install" : undefined })}>
                  <option value="submitted">Tanggal masuk</option>
                  <option value="install">Rencana pasang</option>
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
          <LoadingState label="Memuat papan lead…" rows={4} />
        ) : board.isError ? (
          <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />
        ) : (
          <Board
            label="Papan lead"
            lanes={board.data.columns.map((c) => ({ key: c.status, meta: { ...LEAD_STATUS[c.status]!, label: LEAD_STATUS_LABELS[c.status] }, total: c.total, items: c.items }))}
            itemKey={(l) => l.id}
            renderItem={(lead) => (
              <Link to="/leads/$leadId" params={{ leadId: lead.id }} className={BOARD_CARD_CLASS}>
                <LeadCardBody lead={lead} />
              </Link>
            )}
            onShowMore={(status) => setSearch({ view: "table", status: status as LeadSearch["status"] })}
            busy={board.isFetching}
            empty={emptyView}
          />
        )
      ) : (
        <div aria-busy={list.isFetching || undefined} className={cn("transition-opacity", list.isFetching && !list.isPending && "opacity-70")}>
          <DataTable
            label="Daftar lead"
            columns={LEAD_COLUMNS}
            rows={list.data?.items}
            rowKey={(l) => l.id}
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
      {creating && <LeadCreateDialog scope={scope} onClose={() => setCreating(false)} />}
    </Page>
  );
}
