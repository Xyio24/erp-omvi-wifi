/**
 * Halaman "Menunggu validasi": WO yang hasilnya sudah dikirim teknisi, terlama dulu, dengan filter jenis,
 * area & teknisi. Validasi dilakukan dari detail WO (panel Validasi). Juga memuat badge jumlah untuk menu samping.
 */
import { WO_TYPE_LABELS, WO_TYPES, type WoType } from "@omvi/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck, FilterX } from "lucide-react";
import { useState } from "react";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import { Badge, Button, Card, EmptyState, ErrorBlock, LoadingBlock, PageHeader, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { areasQuery, woOptionsQuery } from "../../lib/queries";
import type { WoPendingValidationItem } from "../../lib/types";
import { formatDateTime } from "../../lib/utils";
import { WoPriorityBadge, WoTypeBadge } from "./shared";

interface Filters {
  type: WoType | "";
  areaId: string;
  technicianId: string;
}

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

export function ValidationQueuePage() {
  const [filters, setFilters] = useState<Filters>({ type: "", areaId: "", technicianId: "" });
  const list = useQuery(pendingValidationQuery(filters));
  const areas = useQuery(areasQuery);
  const options = useQuery({ ...woOptionsQuery, retry: false });
  const filtered = Boolean(filters.type || filters.areaId || filters.technicianId);

  return (
    <Page>
      <PageHeader title="Menunggu validasi" description="Hasil kerja teknisi yang menunggu pemeriksaan. Yang terlama ada di atas." actions={<HelpLink target="validasi" />} />

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Select aria-label="Jenis WO" value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value as WoType | "" })}>
          <option value="">Semua jenis</option>
          {WO_TYPES.map((t) => (
            <option key={t} value={t}>
              {WO_TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
        <Select aria-label="Area" value={filters.areaId} onChange={(e) => setFilters({ ...filters, areaId: e.target.value })}>
          <option value="">Semua area</option>
          {(areas.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Teknisi" value={filters.technicianId} onChange={(e) => setFilters({ ...filters, technicianId: e.target.value })}>
          <option value="">Semua teknisi</option>
          {(options.data?.technicians ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
        {filtered && (
          <Button variant="outline" onClick={() => setFilters({ type: "", areaId: "", technicianId: "" })}>
            <FilterX className="size-4" /> Reset filter
          </Button>
        )}
      </div>

      {list.isPending && <LoadingBlock />}
      {list.isError && <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && list.data.items.length === 0 && (
        <EmptyState icon={<ClipboardCheck className="size-8" />} title="Tidak ada yang menunggu validasi">
          {filtered ? "Tidak ada work order yang cocok dengan filter." : "Semua hasil kerja teknisi sudah diperiksa."}
        </EmptyState>
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="space-y-3">
          {list.data.items.map((wo) => (
            <li key={wo.id}>
              <Link to="/work-orders/$woId" params={{ woId: wo.id }} className="block">
                <Card className="p-4 transition-colors hover:border-brand-300">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-semibold text-slate-600">{wo.code}</p>
                      <p className="font-medium text-slate-900">{wo.title}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <WoTypeBadge type={wo.type} />
                      <WoPriorityBadge priority={wo.priority} />
                      {wo.missing > 0 && <Badge tone="red">{wo.missing} isian belum lengkap</Badge>}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
                    <span>Teknisi: {wo.assignees.length ? wo.assignees.map((a) => a.name).join(", ") : "–"}</span>
                    {wo.areaName && <span>Area: {wo.areaName}</span>}
                    {wo.customerCode && (
                      <span>
                        Pelanggan: {wo.customerCode} · {wo.customerName}
                      </span>
                    )}
                    <span>
                      Dikirim {formatDateTime(wo.submittedAt)} · menunggu {waitingFor(wo.submittedAt)}
                    </span>
                  </div>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
