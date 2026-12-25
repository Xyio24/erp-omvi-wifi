/** Daftar pelanggan (menggantikan sheet "DB Pelanggan Active"). Filter disimpan di URL. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { MapPin, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  buttonClass,
  DataTable,
  EmptyState,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  PageHeader,
  Pagination,
  paginationRange,
  QuerySelect,
  Select,
  Spinner,
  STRETCHED_LINK,
  type Column,
} from "../../components/ui";
import { areasQuery, customersQuery, type CustomerListParams } from "../../lib/queries";
import type { SubscriptionStatus } from "../../lib/types";
import { cn, formatPhone } from "../../lib/utils";
import { useStickyScrollPadding } from "./sticky-padding";
import { DueDate, STATUS_LABELS, SubscriptionStatusBadge, useCustomerPermissions } from "./shared";

const PAGE_SIZE = 25;

type SortKey = NonNullable<CustomerListParams["sort"]>;
const SORT_KEYS: readonly SortKey[] = ["code", "name", "createdAt", "nextDueDate", "status"];
const STATUS_FILTERS: readonly (SubscriptionStatus | "none")[] = ["pending_install", "active", "isolated", "suspended", "terminated", "none"];

const SORT_OPTIONS: { value: `${SortKey}:${"asc" | "desc"}`; label: string }[] = [
  { value: "createdAt:desc", label: "Terbaru ditambahkan" },
  { value: "createdAt:asc", label: "Terlama ditambahkan" },
  { value: "code:asc", label: "ID pelanggan" },
  { value: "name:asc", label: "Nama A-Z" },
  { value: "nextDueDate:asc", label: "Jatuh tempo terdekat" },
  { value: "nextDueDate:desc", label: "Jatuh tempo terjauh" },
  { value: "status:asc", label: "Status" },
];

export interface CustomerListSearch {
  q?: string;
  status?: SubscriptionStatus | "none";
  areaId?: string;
  due?: "overdue" | "soon";
  fasum?: "only" | "exclude";
  sort?: SortKey;
  dir?: "asc" | "desc";
  page?: number;
}

/** validateSearch untuk route /customers: nilai asing dibuang. */
export function parseCustomerListSearch(s: Record<string, unknown>): CustomerListSearch {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
  const page = Number(s.page);
  return {
    q: str(s.q),
    status: STATUS_FILTERS.find((x) => x === s.status),
    areaId: str(s.areaId),
    due: s.due === "overdue" || s.due === "soon" ? s.due : undefined,
    fasum: s.fasum === "only" || s.fasum === "exclude" ? s.fasum : undefined,
    sort: SORT_KEYS.find((x) => x === s.sort),
    dir: s.dir === "asc" || s.dir === "desc" ? s.dir : undefined,
    page: Number.isInteger(page) && page > 1 ? page : undefined,
  };
}

type CustomerRow = NonNullable<ReturnType<typeof useCustomerList>["data"]>["items"][number];

function useCustomerList(params: CustomerListParams, enabled: boolean) {
  return useQuery({ ...customersQuery(params), enabled });
}

/** Label kecil di atas kontrol filter (di bilah kaca: ink-soft). */
function FilterField({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = `filter-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <div className="grid min-w-40 gap-1">
      <label htmlFor={id} className="text-xs font-medium text-ink-soft">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

export function CustomersPage({ search }: { search: CustomerListSearch }) {
  const navigate = useNavigate({ from: "/customers" });
  const perms = useCustomerPermissions();
  const areas = useQuery({ ...areasQuery, enabled: perms.canRead });
  const [q, setQ] = useState(search.q ?? "");
  const contentRef = useRef<HTMLDivElement>(null);
  // FilterBar lengket di bawah bilah atas: baris yang difokus lewat Tab tidak boleh tersembunyi di belakangnya
  useStickyScrollPadding(contentRef, (el) => el.querySelector(":scope > .sticky"), "top", perms.canRead);

  const params: CustomerListParams = {
    q: search.q,
    status: search.status,
    areaId: search.areaId,
    due: search.due,
    fasum: search.fasum === "only" ? "1" : search.fasum === "exclude" ? "0" : undefined,
    sort: search.sort ?? "createdAt",
    dir: search.dir ?? "desc",
    page: search.page ?? 1,
    pageSize: PAGE_SIZE,
  };
  const list = useCustomerList(params, perms.canRead);

  function update(patch: Partial<CustomerListSearch>) {
    void navigate({ search: (prev) => ({ ...prev, page: undefined, ...patch }), replace: true });
  }

  // Ketik untuk mencari (jeda 300 ms supaya tidak memanggil API tiap huruf)
  useEffect(() => {
    const t = setTimeout(() => {
      if ((search.q ?? "") !== q.trim()) update({ q: q.trim() || undefined });
    }, 300);
    return () => clearTimeout(t);
  }, [q]); // hanya bereaksi pada teks pencarian

  if (!perms.canRead) {
    return (
      <Page>
        <PageHeader title="Pelanggan" />
        <ForbiddenState message="Data pelanggan hanya untuk admin, kasir, NOC, teknisi, sales, super admin dan owner." />
      </Page>
    );
  }

  const activeCount = [search.status, search.areaId, search.due, search.fasum].filter(Boolean).length;
  const filtered = Boolean(search.q) || activeCount > 0;
  const page = params.page!;
  const today = list.data?.today ?? "";

  function clearFilters() {
    setQ("");
    void navigate({ search: (prev) => ({ sort: prev.sort, dir: prev.dir }), replace: true });
  }

  const columns: Column<CustomerRow>[] = [
    {
      key: "name",
      header: "Pelanggan",
      mobile: "title",
      className: "max-w-[18rem] py-2.5 sm:max-w-xs",
      cell: (c) => (
        <div className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2">
            <Link
              to="/customers/$customerId"
              params={{ customerId: c.id }}
              className={cn(STRETCHED_LINK, "inline-flex items-center rounded-chip font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:min-h-11")}
            >
              {c.name}
            </Link>
            {!c.hasLocation && (
              <span className="inline-flex items-center gap-0.5 text-xs font-normal text-ink-soft">
                <MapPin className="size-3.5 text-warning-ink" aria-hidden /> Tanpa titik lokasi
              </span>
            )}
          </span>
          <span className="block truncate text-xs font-normal text-ink-muted">
            {c.phone ? formatPhone(c.phone) : "Tanpa no. HP"}
            {c.address ? ` · ${c.address}` : ""}
          </span>
        </div>
      ),
    },
    {
      key: "code",
      header: "ID",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (c) => <span className="font-mono text-xs font-medium text-ink">{c.code}</span>,
    },
    {
      key: "package",
      header: "Paket",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (c) => c.main?.packageName ?? <span className="text-ink-muted">Tanpa paket</span>,
    },
    {
      key: "odp",
      header: "ODP · port",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (c) =>
        c.main?.odpCode ? (
          <span>
            <span className="font-mono text-xs">
              {c.main.odpCode} · {c.main.odpPortNo}
            </span>
            {c.main.areaName && <span className="block text-xs text-ink-muted max-md:inline max-md:before:content-['_·_']">{c.main.areaName}</span>}
          </span>
        ) : (
          <span className="text-ink-muted">Tanpa port</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      mobile: "title",
      cell: (c) => (
        <span className="inline-flex flex-col items-start gap-0.5">
          <SubscriptionStatusBadge status={c.main?.status} isFasum={c.main?.isFasum} deferredUntil={c.main?.isolationDeferred ? c.main.isolationDeferredUntil : null} />
          {c.liveSubscriptionCount > 1 && <span className="text-xs font-normal text-ink-muted">{c.liveSubscriptionCount} layanan aktif</span>}
        </span>
      ),
    },
    {
      key: "due",
      header: "Jatuh tempo",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (c) => (c.main ? <DueDate date={c.main.nextDueDate} state={c.main.dueState} today={today} compact /> : <span className="text-ink-muted">Tanpa layanan</span>),
    },
  ];

  const total = list.data?.total;

  return (
    <Page>
      <PageHeader
        title="Pelanggan"
        description="Data pelanggan dan layanan. Pilih nama untuk membuka profil lengkap."
        actions={
          perms.canWrite && (
            <Link to="/customers/new" className={buttonClass()}>
              <Plus className="size-4" aria-hidden /> Tambah pelanggan
            </Link>
          )
        }
      />

      <div ref={contentRef}>
      <FilterBar
        sticky
        search={{ label: "Cari pelanggan", value: q, onChange: setQ, placeholder: "Cari ID, nama, HP" }}
        activeCount={activeCount}
        onClear={clearFilters}
        resultCount={
          total !== undefined ? (
            <span className="inline-flex items-center gap-2">
              {list.isFetching && <Spinner decorative className="size-4" />}
              {total === 0 ? "0 pelanggan" : `${paginationRange(page, PAGE_SIZE, total)} pelanggan`}
            </span>
          ) : undefined
        }
        filters={
          <>
            <FilterField label="Status layanan">
              {(id) => (
                <Select id={id} value={search.status ?? ""} onChange={(e) => update({ status: STATUS_FILTERS.find((s) => s === e.target.value) })}>
                  <option value="">Semua status</option>
                  {STATUS_FILTERS.map((s) => (
                    <option key={s} value={s}>
                      {s === "none" ? "Tanpa layanan" : STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </FilterField>
            <FilterField label="Area">
              {(id) => (
                <QuerySelect
                  id={id}
                  // Lebar tetap: teks pilihan ("Memuat pilihan…", "Semua area", "Pilihan gagal dimuat") dan nama area
                  // tidak mengubah lebar kolom, jadi baris filter tidak membungkus ulang saat data atau galat tiba
                  className="w-48"
                  query={areas}
                  placeholder="Semua area"
                  emptyLabel="Belum ada area"
                  optionValue={(a) => a.id}
                  optionLabel={(a) => a.name}
                  value={search.areaId ?? ""}
                  onChange={(e) => update({ areaId: e.target.value || undefined })}
                />
              )}
            </FilterField>
            <FilterField label="Jatuh tempo">
              {(id) => (
                <Select
                  id={id}
                  value={search.due ?? ""}
                  onChange={(e) => update({ due: e.target.value === "overdue" || e.target.value === "soon" ? e.target.value : undefined })}
                >
                  <option value="">Semua jatuh tempo</option>
                  <option value="overdue">Lewat jatuh tempo</option>
                  <option value="soon">Segera jatuh tempo (≤ 3 hari)</option>
                </Select>
              )}
            </FilterField>
            <FilterField label="Fasum">
              {(id) => (
                <Select
                  id={id}
                  value={search.fasum ?? ""}
                  onChange={(e) => update({ fasum: e.target.value === "only" || e.target.value === "exclude" ? e.target.value : undefined })}
                >
                  <option value="">Fasum dan reguler</option>
                  <option value="only">Hanya fasum</option>
                  <option value="exclude">Tanpa fasum</option>
                </Select>
              )}
            </FilterField>
            <FilterField label="Urutkan">
              {(id) => (
                <Select
                  id={id}
                  value={`${params.sort}:${params.dir}`}
                  onChange={(e) => {
                    const [sort, dir] = e.target.value.split(":") as [SortKey, "asc" | "desc"];
                    update({ sort, dir });
                  }}
                >
                  {SORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </FilterField>
          </>
        }
      />

      <DataTable
        label="Daftar pelanggan"
        columns={columns}
        rows={list.data?.items}
        rowKey={(c) => c.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        interactiveRows
        empty={
          filtered ? (
            <FilteredEmptyState onClearFilter={clearFilters} />
          ) : (
            <EmptyState
              title="Belum ada pelanggan"
              action={
                perms.canWrite && (
                  <Link to="/customers/new" className={buttonClass()}>
                    <Plus className="size-4" aria-hidden /> Tambah pelanggan
                  </Link>
                )
              }
            >
              {perms.canWrite ? "Pelanggan pertama dibuat lewat formulir pendaftaran." : "Data pelanggan muncul di sini setelah admin mendaftarkannya."}
            </EmptyState>
          )
        }
        pagination={
          total !== undefined && total > PAGE_SIZE ? (
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={(p) => update({ page: p > 1 ? p : undefined })} />
          ) : undefined
        }
      />
      </div>
    </Page>
  );
}
