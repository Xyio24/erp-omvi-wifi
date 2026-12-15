/** Daftar pelanggan (menggantikan sheet "DB Pelanggan Active"). Filter disimpan di URL. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, MapPin, Plus, Search, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Button, buttonClass, Card, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Select, Spinner } from "../../components/ui";
import { areasQuery, customersQuery, type CustomerListParams } from "../../lib/queries";
import type { SubscriptionStatus } from "../../lib/types";
import { formatNumber, formatPhone } from "../../lib/utils";
import { DueDate, STATUS_LABELS, SubscriptionStatusBadge, useCustomerPermissions } from "./shared";

const PAGE_SIZE = 25;

type SortKey = NonNullable<CustomerListParams["sort"]>;
const SORT_KEYS: readonly SortKey[] = ["code", "name", "createdAt", "nextDueDate", "status"];
const STATUS_FILTERS: readonly (SubscriptionStatus | "none")[] = ["pending_install", "active", "isolated", "suspended", "terminated", "none"];

const SORT_OPTIONS: { value: `${SortKey}:${"asc" | "desc"}`; label: string }[] = [
  { value: "createdAt:desc", label: "Terbaru ditambahkan" },
  { value: "createdAt:asc", label: "Terlama ditambahkan" },
  { value: "code:asc", label: "ID pelanggan" },
  { value: "name:asc", label: "Nama A–Z" },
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

export function CustomersPage({ search }: { search: CustomerListSearch }) {
  const navigate = useNavigate({ from: "/customers" });
  const perms = useCustomerPermissions();
  const areas = useQuery(areasQuery);
  const [q, setQ] = useState(search.q ?? "");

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
  const list = useQuery({ ...customersQuery(params), enabled: perms.canRead });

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
        <EmptyState icon={<Users className="size-8" />} title="Tidak punya akses">
          Data pelanggan hanya untuk admin, kasir, NOC, teknisi, sales, super admin & owner.
        </EmptyState>
      </Page>
    );
  }

  const filtered = Boolean(search.q || search.status || search.areaId || search.due || search.fasum);
  const data = list.data;
  const page = params.page!;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const from = data && data.total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = data ? Math.min(page * PAGE_SIZE, data.total) : 0;

  return (
    <Page>
      <PageHeader
        title="Pelanggan"
        description="Data pelanggan & layanan. Klik baris untuk membuka profil lengkap."
        actions={
          perms.canWrite && (
            <Link to="/customers/new" className={buttonClass()}>
              <Plus className="size-4" /> Tambah pelanggan
            </Link>
          )
        }
      />

      <Card className="mb-4">
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6">
          <div className="relative sm:col-span-2 lg:col-span-4 2xl:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cari ID, nama, no. HP, alamat…"
              className="pl-9"
              aria-label="Cari pelanggan"
            />
          </div>
          <Select
            aria-label="Status layanan"
            value={search.status ?? ""}
            onChange={(e) => update({ status: STATUS_FILTERS.find((s) => s === e.target.value) })}
          >
            <option value="">Semua status</option>
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === "none" ? "Tanpa layanan" : STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
          <Select aria-label="Area" value={search.areaId ?? ""} onChange={(e) => update({ areaId: e.target.value || undefined })}>
            <option value="">Semua area</option>
            {(areas.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Jatuh tempo"
            value={search.due ?? ""}
            onChange={(e) => update({ due: e.target.value === "overdue" || e.target.value === "soon" ? e.target.value : undefined })}
          >
            <option value="">Semua jatuh tempo</option>
            <option value="overdue">Lewat jatuh tempo</option>
            <option value="soon">Segera jatuh tempo (≤ 3 hari)</option>
          </Select>
          <Select
            aria-label="Fasum"
            value={search.fasum ?? ""}
            onChange={(e) => update({ fasum: e.target.value === "only" || e.target.value === "exclude" ? e.target.value : undefined })}
          >
            <option value="">Fasum & reguler</option>
            <option value="only">Hanya fasum</option>
            <option value="exclude">Tanpa fasum</option>
          </Select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm text-slate-500">
            {list.isFetching && <Spinner className="size-4" />}
            {data && (
              <span>
                {data.total === 0 ? "Tidak ada data" : `${formatNumber(from)}–${formatNumber(to)} dari ${formatNumber(data.total)} pelanggan`}
              </span>
            )}
            {filtered && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setQ("");
                  void navigate({ search: {}, replace: true });
                }}
              >
                <X className="size-3.5" /> Reset filter
              </Button>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Urutkan
            <Select
              className="h-8 w-auto"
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
          </label>
        </div>
      </Card>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<Users className="size-8" />} title={filtered ? "Tidak ada pelanggan yang cocok" : "Belum ada pelanggan"}>
          {filtered ? "Ubah kata kunci atau filter." : perms.canWrite ? "Tambahkan pelanggan pertama lewat tombol Tambah pelanggan." : null}
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">ID</th>
                <th className="px-4 py-2.5">Pelanggan</th>
                <th className="hidden px-4 py-2.5 md:table-cell">Paket</th>
                <th className="hidden px-4 py-2.5 lg:table-cell">ODP · port</th>
                <th className="hidden px-4 py-2.5 sm:table-cell">Status</th>
                <th className="hidden px-4 py-2.5 sm:table-cell">Jatuh tempo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((c) => (
                <tr
                  key={c.id}
                  className="cursor-pointer hover:bg-slate-50"
                  onClick={() => void navigate({ to: "/customers/$customerId", params: { customerId: c.id } })}
                >
                  <td className="whitespace-nowrap px-4 py-3 align-top">
                    <Link
                      to="/customers/$customerId"
                      params={{ customerId: c.id }}
                      className="font-mono font-semibold text-brand-700 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {c.code}
                    </Link>
                  </td>
                  <td className="max-w-[16rem] px-4 py-3 align-top sm:max-w-xs">
                    <p className="flex items-center gap-1 font-medium text-slate-900">
                      {c.name}
                      {!c.hasLocation && (
                        <span title="Belum ada titik lokasi rumah">
                          <MapPin className="size-3 text-amber-500" aria-label="Belum ada titik lokasi rumah" />
                        </span>
                      )}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {c.phone ? formatPhone(c.phone) : "Tanpa no. HP"}
                      {c.address ? ` · ${c.address}` : ""}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 sm:hidden">
                      <SubscriptionStatusBadge status={c.main?.status} isFasum={c.main?.isFasum} deferredUntil={c.main?.isolationDeferred ? c.main.isolationDeferredUntil : null} />
                      {c.main && <DueDate date={c.main.nextDueDate} state={c.main.dueState} today={list.data.today} compact />}
                    </div>
                  </td>
                  <td className="hidden whitespace-nowrap px-4 py-3 align-top md:table-cell">{c.main?.packageName ?? "–"}</td>
                  <td className="hidden whitespace-nowrap px-4 py-3 align-top lg:table-cell">
                    {c.main?.odpCode ? (
                      <>
                        <span className="font-mono text-xs">
                          {c.main.odpCode} · {c.main.odpPortNo}
                        </span>
                        <span className="block text-xs text-slate-500">{c.main.areaName}</span>
                      </>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="hidden px-4 py-3 align-top sm:table-cell">
                    <SubscriptionStatusBadge status={c.main?.status} isFasum={c.main?.isFasum} deferredUntil={c.main?.isolationDeferred ? c.main.isolationDeferredUntil : null} />
                    {c.liveSubscriptionCount > 1 && (
                      <span className="mt-0.5 block text-xs text-slate-500">{c.liveSubscriptionCount} layanan aktif</span>
                    )}
                  </td>
                  <td className="hidden whitespace-nowrap px-4 py-3 align-top sm:table-cell">
                    {c.main ? <DueDate date={c.main.nextDueDate} state={c.main.dueState} today={list.data.today} compact /> : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-2.5 text-sm text-slate-600">
              <span>
                Halaman {page} dari {pages}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => update({ page: page - 1 > 1 ? page - 1 : undefined })}>
                  <ChevronLeft className="size-4" /> Sebelumnya
                </Button>
                <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => update({ page: page + 1 })}>
                  Berikutnya <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </Page>
  );
}
