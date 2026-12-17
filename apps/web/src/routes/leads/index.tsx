/**
 * Menu Lead & Sales (pengganti sheet "F. Pem Baru" / Form AE): papan kanban per status,
 * tampilan tabel, filter, dan dialog tambah lead dengan cek coverage ODP.
 * Sales hanya melihat lead miliknya (dibatasi API).
 */
import { defaultLeadSource, LEAD_SOURCE_LABELS, LEAD_SOURCES, LEAD_STATUS_LABELS, LEAD_STATUSES, type LeadScope, type LeadStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, FilterX, Handshake, Kanban, MapPin, Plus, Search, Smartphone, Table2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Button, Card, Dialog, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { leadBoardQuery, leadListQuery, staffQuery, useApiMutation, type LeadQueryFilters } from "../../lib/queries";
import type { Lead, LeadSaved } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn } from "../../lib/utils";
import { CoveragePanel } from "./coverage-panel";
import { canSubmitLead, coverageToast, emptyLeadForm, LeadContactFields, LeadDetailFields, leadPayload } from "./lead-fields";
import { closingLabel, formatDate, formatDateTime, formatPhone, LeadSourceBadge, LeadStatusBadge, useLeadScope, type LeadSearch } from "./shared";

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

/** Isi kartu lead (papan & daftar HP). Ikon pin biru = titik rumah sudah diisi. */
function LeadCardBody({ lead }: { lead: Lead }) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate font-medium text-slate-900">{lead.name}</p>
        {lead.location ? (
          <MapPin className="size-3.5 shrink-0 text-primary-strong" aria-label="Titik rumah sudah diisi" />
        ) : (
          <MapPin className="size-3.5 shrink-0 text-ink-muted" aria-label="Titik rumah belum diisi" />
        )}
      </div>
      <p className="text-xs text-slate-500">{formatPhone(lead.phone)}</p>
      <p className="mt-1 truncate text-xs text-slate-700">{lead.packageName ?? lead.packageInterest ?? <span className="text-slate-400">Paket belum dipilih</span>}</p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-slate-500">
        <span className="truncate">{closingLabel(lead)}</span>
        <span>{lead.requestedInstallDate ? `Pasang ${formatDate(lead.requestedInstallDate)}` : formatDateTime(lead.submittedAt)}</span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------
function LeadFilters({ search, scope, view }: { search: LeadSearch; scope: LeadScope; view: "board" | "table" }) {
  const setSearch = useSetSearch(search);
  const staffList = useQuery({ ...staffQuery, enabled: scope === "all" });
  const [q, setQ] = useState(search.q ?? "");
  const debouncedQ = useDebounced(q.trim(), 400);

  useEffect(() => {
    if ((debouncedQ || undefined) !== search.q) setSearch({ q: debouncedQ || undefined });
    // hanya saat teks pencarian (yang sudah ditunda) berubah
  }, [debouncedQ]);

  const salesOptions = (staffList.data ?? []).filter((s) => s.roles.includes("sales") || s.id === search.sales);
  const hasFilter = Boolean(search.q || search.source || search.sales || search.from || search.to || (view === "table" && search.status));

  return (
    <Card className="mb-4 flex flex-wrap items-end gap-2 p-3">
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama, alamat, no. WA…" className="pl-8" aria-label="Cari lead" />
      </div>
      <Select
        className="w-full sm:w-40"
        aria-label="Sumber lead"
        value={search.source ?? ""}
        onChange={(e) => setSearch({ source: (e.target.value || undefined) as LeadSearch["source"] })}
      >
        <option value="">Semua sumber</option>
        {LEAD_SOURCES.map((s) => (
          <option key={s} value={s}>
            {LEAD_SOURCE_LABELS[s]}
          </option>
        ))}
      </Select>
      {scope === "all" && (
        <Select className="w-full sm:w-44" aria-label="Sales" value={search.sales ?? ""} onChange={(e) => setSearch({ sales: e.target.value || undefined })}>
          <option value="">Semua sales</option>
          {salesOptions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      )}
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <Select
          className="w-full sm:w-40"
          aria-label="Jenis tanggal"
          value={search.dateField ?? "submitted"}
          onChange={(e) => setSearch({ dateField: e.target.value === "install" ? "install" : undefined })}
        >
          <option value="submitted">Tanggal masuk</option>
          <option value="install">Rencana pasang</option>
        </Select>
        <Input
          type="date"
          className="w-[calc(50%-0.25rem)] sm:w-36"
          aria-label="Dari tanggal"
          value={search.from ?? ""}
          max={search.to}
          onChange={(e) => setSearch({ from: e.target.value || undefined })}
        />
        <Input
          type="date"
          className="w-[calc(50%-0.25rem)] sm:w-36"
          aria-label="Sampai tanggal"
          value={search.to ?? ""}
          min={search.from}
          onChange={(e) => setSearch({ to: e.target.value || undefined })}
        />
      </div>
      {hasFilter && (
        <Button
          variant="ghost"
          size="sm"
          className="h-9"
          onClick={() => {
            setQ("");
            setSearch({ q: undefined, source: undefined, sales: undefined, dateField: undefined, from: undefined, to: undefined, status: undefined });
          }}
        >
          <FilterX className="size-4" /> Reset
        </Button>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Papan kanban
// ---------------------------------------------------------------------------
function LeadBoardView({ search }: { search: LeadSearch }) {
  const setSearch = useSetSearch(search);
  const board = useQuery(leadBoardQuery(baseFilters(search)));

  if (board.isPending) return <LoadingBlock />;
  if (board.isError) return <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />;

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 lg:-mx-8 lg:px-8">
      <div className={cn("flex min-w-max gap-3", board.isFetching && "opacity-70")}>
        {board.data.columns.map((col) => (
          <section key={col.status} className="flex w-72 shrink-0 flex-col rounded-xl bg-slate-100/80" aria-label={LEAD_STATUS_LABELS[col.status]}>
            <header className="flex items-center justify-between px-3 py-2.5">
              <LeadStatusBadge status={col.status} />
              <span className="text-xs font-medium tabular-nums text-slate-500">{col.total}</span>
            </header>
            <div className="flex max-h-[calc(100vh-17rem)] min-h-24 flex-col gap-2 overflow-y-auto px-2 pb-2">
              {col.items.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-slate-400">Kosong</p>
              ) : (
                col.items.map((lead) => (
                  <Link
                    key={lead.id}
                    to="/leads/$leadId"
                    params={{ leadId: lead.id }}
                    className="block rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-xs transition-colors hover:border-brand-300"
                  >
                    <LeadCardBody lead={lead} />
                  </Link>
                ))
              )}
              {col.total > col.items.length && (
                <button
                  className="rounded-md px-2 py-1.5 text-xs font-medium text-brand-700 hover:bg-white"
                  onClick={() => setSearch({ view: "table", status: col.status })}
                >
                  +{col.total - col.items.length} lainnya, buka tampilan tabel
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tabel
// ---------------------------------------------------------------------------
function LeadTableView({ search }: { search: LeadSearch }) {
  const setSearch = useSetSearch(search);
  const page = search.page ?? 1;
  const list = useQuery(leadListQuery({ ...baseFilters(search), status: search.status, page, pageSize: PAGE_SIZE }));

  if (list.isPending) return <LoadingBlock />;
  if (list.isError) return <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />;

  const { items, total, counts } = list.data;
  const all = LEAD_STATUSES.reduce((n, s) => n + counts[s], 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const chip = (status: LeadStatus | undefined, label: string, n: number) => (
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
        {LEAD_STATUSES.map((s) => chip(s, LEAD_STATUS_LABELS[s], counts[s]))}
      </div>

      {items.length === 0 ? (
        <EmptyState icon={<Handshake className="size-8" />} title="Tidak ada lead">
          Tidak ada lead yang cocok dengan filter ini.
        </EmptyState>
      ) : (
        <>
          {/* Layar lebar: tabel */}
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Masuk</th>
                  <th className="px-4 py-2.5">Calon pelanggan</th>
                  <th className="px-4 py-2.5">Paket</th>
                  <th className="px-4 py-2.5">Rencana pasang</th>
                  <th className="px-4 py-2.5">Sales</th>
                  <th className="px-4 py-2.5">Sumber</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((lead) => (
                  <tr key={lead.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{formatDateTime(lead.submittedAt)}</td>
                    <td className="px-4 py-2.5">
                      <Link to="/leads/$leadId" params={{ leadId: lead.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {lead.name}
                      </Link>
                      <p className="text-xs text-slate-500">{formatPhone(lead.phone)}</p>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{lead.packageName ?? lead.packageInterest ?? "–"}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{formatDate(lead.requestedInstallDate)}</td>
                    <td className="px-4 py-2.5 text-slate-700">{closingLabel(lead)}</td>
                    <td className="px-4 py-2.5">
                      <LeadSourceBadge source={lead.source} />
                    </td>
                    <td className="px-4 py-2.5">
                      <LeadStatusBadge status={lead.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {/* Layar HP: daftar kartu */}
          <div className="space-y-2 md:hidden">
            {items.map((lead) => (
              <Link
                key={lead.id}
                to="/leads/$leadId"
                params={{ leadId: lead.id }}
                className="block rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-xs"
              >
                <div className="mb-1.5">
                  <LeadStatusBadge status={lead.status} />
                </div>
                <LeadCardBody lead={lead} />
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
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <LeadContactFields form={form} setForm={setForm} columns={2} />
        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
          <p className="mb-2 text-sm font-medium text-slate-700">Cek coverage</p>
          <CoveragePanel point={form.location.point} />
        </div>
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
  const view = search.view ?? "board";

  if (scope === undefined) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (scope === null) {
    return (
      <Page>
        <EmptyState icon={<Handshake className="size-8" />} title="Tidak punya akses">
          Menu Lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner.
        </EmptyState>
      </Page>
    );
  }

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
            <Link
              to="/leads/new"
              className="inline-flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              <Smartphone className="size-4" /> Form cepat
            </Link>
            <Button onClick={() => setCreating(true)} className="hidden sm:inline-flex">
              <Plus className="size-4" /> Tambah lead
            </Button>
          </>
        }
      />

      <div className="mb-3">
        <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="tablist" aria-label="Tampilan">
          {(
            [
              ["board", "Papan", Kanban],
              ["table", "Tabel", Table2],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              role="tab"
              aria-selected={view === key}
              onClick={() => setSearch({ view: key === "board" ? undefined : key, status: undefined })}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium",
                view === key ? "bg-brand-700 text-white" : "text-slate-600 hover:bg-slate-100",
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
      </div>

      <LeadFilters search={search} scope={scope} view={view} />
      {view === "board" ? <LeadBoardView search={search} /> : <LeadTableView search={search} />}
      {creating && <LeadCreateDialog scope={scope} onClose={() => setCreating(false)} />}
    </Page>
  );
}
