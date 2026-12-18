/**
 * Halaman "Menunggu validasi": WO yang hasilnya sudah dikirim teknisi, terlama dulu, dengan filter jenis,
 * area & teknisi. Validasi dilakukan dari detail WO (panel Validasi).
 * Tata letak "List" (rencana 6): h1 ringkas, FilterBar kaca, DataTable penuh dengan baris yang bisa diklik
 * (tautan membentang di judul), tanpa rail atau angka besar.
 */
import { WO_TYPE_LABELS, WO_TYPES, type WoType } from "@omvi/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { mapQuery } from "../../components/board/query-helpers";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import { DataTable, EmptyState, Field, FilterBar, ForbiddenState, LoadingState, PageHeader, QuerySelect, Select, StatusTag, STRETCHED_LINK, type Column } from "../../components/ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { areasQuery, woOptionsQuery } from "../../lib/queries";
import type { WoPendingValidationItem } from "../../lib/types";
import { formatDateTime } from "../../lib/utils";
import { useWoPermissions, WoPriorityBadge } from "./shared";

interface Filters {
  type: WoType | "";
  areaId: string;
  technicianId: string;
}

const NO_FILTERS: Filters = { type: "", areaId: "", technicianId: "" };

export const pendingValidationQuery = (f: Filters) => {
  const params = new URLSearchParams();
  if (f.type) params.set("type", f.type);
  if (f.areaId) params.set("areaId", f.areaId);
  if (f.technicianId) params.set("technicianId", f.technicianId);
  return queryOptions({
    queryKey: ["work-orders", "pending-validation", f.type, f.areaId, f.technicianId],
    queryFn: () => api<{ items: WoPendingValidationItem[] }>(`/work-orders/pending-validation?${params}`),
    refetchInterval: 60_000,
  });
};

/** Lama menunggu, mis. "2 hari" / "5 jam". */
function waitingFor(iso: string | null): string {
  if (!iso) return "–";
  const ms = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "kurang dari 1 jam";
  if (hours < 48) return `${hours} jam`;
  return `${Math.floor(hours / 24)} hari`;
}

const COLUMNS: readonly Column<WoPendingValidationItem>[] = [
  {
    key: "title",
    header: "Pekerjaan",
    mobile: "title",
    cell: (wo) => (
      <div className="min-w-0">
        <Link to="/work-orders/$woId" params={{ woId: wo.id }} className={cn("inline-flex items-center font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:min-h-11", STRETCHED_LINK)}>
          {wo.title}
        </Link>
        <p className="text-xs font-normal text-ink-muted">
          <span className="font-mono">{wo.code}</span> · {WO_TYPE_LABELS[wo.type]}
        </p>
      </div>
    ),
  },
  {
    key: "state",
    header: "Kelengkapan",
    mobile: "title",
    cell: (wo) => (
      <div className="flex flex-wrap items-center gap-1.5">
        {wo.missing > 0 ? <StatusTag meta={{ family: "danger", label: `${wo.missing} isian belum lengkap` }} /> : <StatusTag meta={{ family: "success", label: "Lengkap" }} />}
        <WoPriorityBadge priority={wo.priority} />
      </div>
    ),
  },
  { key: "tech", header: "Teknisi", cell: (wo) => (wo.assignees.length ? wo.assignees.map((a) => a.name).join(", ") : "–") },
  {
    key: "where",
    header: "Pelanggan / area",
    cell: (wo) =>
      wo.customerCode ? (
        <span>
          <span className="font-mono">{wo.customerCode}</span> · {wo.customerName}
        </span>
      ) : (
        (wo.areaName ?? "–")
      ),
  },
  {
    key: "waiting",
    header: "Menunggu",
    cell: (wo) => (
      <span>
        <span className="whitespace-nowrap">{waitingFor(wo.submittedAt)}</span>
        <span className="block text-xs text-ink-muted">dikirim {formatDateTime(wo.submittedAt)}</span>
      </span>
    ),
  },
];

export function ValidationQueuePage() {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // Antrean hanya untuk owner, super admin dan admin (API: workAll atau validator, keduanya bagian dari workAll):
  // role lain melihat ForbiddenState tanpa permintaan 403
  const { perms } = useWoPermissions();
  const allowed = perms?.workAll === true;
  const list = useQuery({ ...pendingValidationQuery(filters), enabled: allowed });
  const areas = useQuery({ ...areasQuery, enabled: allowed });
  // Ulang seperti daftar (403 tidak diulang): galat pilihan teknisi tidak muncul lebih dulu dari galat daftar
  const options = useQuery({ ...woOptionsQuery, enabled: allowed });
  const activeCount = [filters.type, filters.areaId, filters.technicianId].filter(Boolean).length;

  if (!perms) {
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  }
  if (!allowed) {
    return (
      <Page>
        <PageHeader title="Menunggu validasi" />
        <ForbiddenState message="Antrean validasi hanya untuk admin, super admin, dan owner." />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title="Menunggu validasi" description="Hasil kerja teknisi yang menunggu pemeriksaan. Yang terlama ada di atas." actions={<HelpLink target="validasi" />} />

      <FilterBar
        activeCount={activeCount}
        onClear={() => setFilters(NO_FILTERS)}
        resultCount={list.data ? `${list.data.items.length} work order` : undefined}
        filters={
          <>
            <Field label="Jenis WO" className="w-full sm:w-44">
              {(id) => (
                <Select id={id} controlSize="sm" value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value as WoType | "" })}>
                  <option value="">Semua jenis</option>
                  {WO_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {WO_TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Area" className="w-full sm:w-44">
              {(id) => (
                <QuerySelect
                  id={id}
                  controlSize="sm"
                  query={areas}
                  placeholder="Semua area"
                  emptyLabel="Belum ada area"
                  optionValue={(a) => a.id}
                  optionLabel={(a) => a.name}
                  value={filters.areaId}
                  onChange={(e) => setFilters({ ...filters, areaId: e.target.value })}
                />
              )}
            </Field>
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
                  value={filters.technicianId}
                  onChange={(e) => setFilters({ ...filters, technicianId: e.target.value })}
                />
              )}
            </Field>
          </>
        }
      />

      <DataTable
        label="Work order menunggu validasi"
        columns={COLUMNS}
        rows={list.data?.items}
        rowKey={(wo) => wo.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        interactiveRows
        empty={
          activeCount > 0 ? (
            <EmptyState title="Tidak ada hasil untuk filter ini" onClearFilter={() => setFilters(NO_FILTERS)}>
              Tidak ada work order menunggu validasi yang cocok dengan filter.
            </EmptyState>
          ) : (
            <EmptyState title="Tidak ada yang menunggu validasi">Semua hasil kerja teknisi sudah diperiksa.</EmptyState>
          )
        }
      />
    </Page>
  );
}
