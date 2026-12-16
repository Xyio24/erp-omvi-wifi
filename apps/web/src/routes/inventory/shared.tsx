/** Komponen & helper bersama halaman Inventaris. */
import {
  formatQty,
  ONU_STATUS_LABELS,
  PURCHASE_REQUEST_STATUS_LABELS,
  STOCK_MOVEMENT_LABELS,
  type OnuStatus,
  type PurchaseRequestStatus,
  type StockLevel,
  type StockMovementType,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Input, Select } from "../../components/ui";
import { customersQuery, meQuery, staffQuery } from "../../lib/queries";
import type { AuditEntry } from "../../lib/inventory";
import type { StaffRole } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { formatDateTime } from "../../lib/utils";

export { formatQty };

/** Hak akses di sisi UI (server tetap memeriksa ulang). Sama dengan routes/inventory.ts & onu-assets.ts di API. */
export function useInventoryPermissions() {
  const me = useQuery(meQuery);
  const roles: StaffRole[] = me.data?.roles ?? [];
  const isSuper = roles.some((r) => r === "owner" || r === "super_admin");
  const has = (...r: StaffRole[]) => isSuper || roles.some((x) => r.includes(x));
  return {
    staffId: me.data?.staffId ?? null,
    canReadItems: has("admin", "teknisi"),
    canManage: has("admin"),
    canReadOnu: has("admin", "noc"),
    canRevealOnu: has("noc"),
    canApprove: isSuper,
    /** Teknisi (bukan admin): tampilkan tab "Barang saya". */
    showMyItems: Boolean(me.data?.staffId) && roles.includes("teknisi") && !has("admin"),
    isLoading: me.isPending,
  };
}

const LEVEL_META: Record<StockLevel, { label: string; tone: "red" | "amber" | "green" }> = {
  empty: { label: "Habis", tone: "red" },
  low: { label: "Menipis", tone: "amber" },
  ok: { label: "Aman", tone: "green" },
};

export function StockLevelBadge({ level }: { level: StockLevel }) {
  const m = LEVEL_META[level];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

const MOVEMENT_TONES: Record<StockMovementType, "green" | "red" | "blue" | "purple"> = {
  in: "green",
  out: "red",
  return: "blue",
  adjust: "purple",
};

export function MovementTypeBadge({ type }: { type: StockMovementType }) {
  return <Badge tone={MOVEMENT_TONES[type]}>{STOCK_MOVEMENT_LABELS[type]}</Badge>;
}

/** Jumlah bertanda sesuai pengaruhnya ke saldo (+5 / −3). */
export function SignedQty({ type, qty, unit }: { type: StockMovementType; qty: number; unit?: string | null }) {
  const signed = type === "out" ? -qty : qty;
  return (
    <span className={signed < 0 ? "font-medium tabular-nums text-red-700" : "font-medium tabular-nums text-green-700"}>
      {signed > 0 ? "+" : "−"}
      {formatQty(Math.abs(signed))}
      {unit ? ` ${unit}` : ""}
    </span>
  );
}

const ONU_TONES: Record<OnuStatus, "slate" | "green" | "amber" | "red" | "purple"> = {
  stock: "green",
  installed: "slate",
  returned: "amber",
  faulty: "red",
  lost: "purple",
};

export function OnuStatusBadge({ status }: { status: OnuStatus }) {
  return <Badge tone={ONU_TONES[status]}>{ONU_STATUS_LABELS[status]}</Badge>;
}

const PURCHASE_TONES: Record<PurchaseRequestStatus, "slate" | "blue" | "brand" | "amber" | "green" | "red"> = {
  draft: "slate",
  submitted: "blue",
  approved: "brand",
  ordered: "amber",
  received: "green",
  cancelled: "red",
};

export function PurchaseStatusBadge({ status }: { status: PurchaseRequestStatus }) {
  return <Badge tone={PURCHASE_TONES[status]}>{PURCHASE_REQUEST_STATUS_LABELS[status]}</Badge>;
}

/** Pilihan pegawai aktif (opsional: hanya role tertentu). */
export function StaffSelect({
  value,
  onChange,
  roles,
  placeholder = "– Pilih pegawai –",
  id,
}: {
  value: string;
  onChange: (id: string) => void;
  roles?: StaffRole[];
  placeholder?: string;
  id?: string;
}) {
  const staff = useQuery(staffQuery);
  const list = (staff.data ?? []).filter((s) => s.active !== false && (!roles || s.roles.some((r) => roles.includes(r)) || s.id === value));
  return (
    <Select id={id} aria-label={id ? undefined : placeholder} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {list.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </Select>
  );
}

/** Cari pelanggan (kode/nama) lalu pilih. Nilai = id pelanggan. */
export function CustomerPicker({
  value,
  onChange,
  id,
}: {
  value: { id: string; label: string } | null;
  onChange: (c: { id: string; label: string } | null) => void;
  id?: string;
}) {
  const [q, setQ] = useState("");
  const debounced = useDebounced(q.trim(), 300);
  const result = useQuery({ ...customersQuery({ q: debounced, pageSize: 8, sort: "code", dir: "asc" }), enabled: debounced.length >= 2 });
  if (value) {
    return (
      <div className="flex h-9 items-center justify-between gap-2 rounded-md border border-slate-300 bg-slate-50 px-3 text-sm">
        <span className="truncate">{value.label}</span>
        <button type="button" className="text-xs text-brand-700 hover:underline" onClick={() => onChange(null)}>
          Ganti
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ketik ID / nama pelanggan (min. 2 huruf)" />
      {debounced.length >= 2 && (
        <ul className="max-h-40 overflow-y-auto rounded-md border border-slate-200 bg-white text-sm">
          {result.isPending ? (
            <li className="px-3 py-2 text-slate-400">Mencari…</li>
          ) : (result.data?.items ?? []).length === 0 ? (
            <li className="px-3 py-2 text-slate-400">Tidak ada pelanggan cocok</li>
          ) : (
            result.data!.items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-slate-50"
                  onClick={() => onChange({ id: c.id, label: `${c.code} · ${c.name}` })}
                >
                  <span className="font-mono text-xs text-brand-700">{c.code}</span> {c.name}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2 text-sm text-slate-600">
      <span>
        Halaman {page} dari {pages} · {total} data
      </span>
      <div className="flex gap-1">
        <Button size="icon" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Sebelumnya">
          <ChevronLeft className="size-4" />
        </Button>
        <Button size="icon" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Berikutnya">
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

/** Label aksi audit log modul inventaris. */
const ACTION_LABELS: Record<string, string> = {
  "onu_device.create": "Didaftarkan",
  "onu.create": "Didaftarkan (migrasi)",
  "onu.update": "Diperbarui (migrasi)",
  "onu_device.update": "Data diubah",
  "onu_device.qc": "QC",
  "onu_device.status": "Status diubah",
  "onu_device.install": "Dipasang",
  "onu_device.release": "Dilepas dari layanan",
  "onu_device.reveal": "Kredensial dibuka",
  "purchase_request.create": "Dibuat",
  "purchase_request.update": "Diubah",
  "purchase_request.submitted": "Diajukan",
  "purchase_request.approved": "Disetujui",
  "purchase_request.draft": "Dikembalikan ke draft",
  "purchase_request.ordered": "Dipesan",
  "purchase_request.cancelled": "Dibatalkan",
  "purchase_request.receive": "Barang diterima",
};

function summarize(e: AuditEntry): string | null {
  const after = (e.after ?? {}) as Record<string, unknown>;
  const before = (e.before ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof after.status === "string" && typeof before.status === "string" && after.status !== before.status) {
    const label = (s: string) => ONU_STATUS_LABELS[s as OnuStatus] ?? PURCHASE_REQUEST_STATUS_LABELS[s as PurchaseRequestStatus] ?? s;
    parts.push(`${label(before.status)} → ${label(after.status)}`);
  }
  for (const key of ["note", "reason", "label", "notes"] as const) {
    if (typeof after[key] === "string" && after[key]) parts.push(String(after[key]));
  }
  return parts.length ? parts.join(" · ") : null;
}

export function HistoryList({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <p className="text-sm text-slate-400">Belum ada riwayat.</p>;
  return (
    <ol className="space-y-2 text-sm">
      {entries.map((e) => {
        const detail = summarize(e);
        return (
          <li key={e.id} className="border-l-2 border-slate-200 pl-3">
            <p className="font-medium text-slate-800">{ACTION_LABELS[e.action] ?? e.action}</p>
            <p className="text-xs text-slate-500">
              {formatDateTime(e.at)} · {e.actorLabel ?? "Sistem"}
            </p>
            {detail && <p className="text-xs text-slate-600">{detail}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** Angka dari input teks (menerima koma desimal). NaN bila kosong/tidak valid. */
export function parseNumberInput(s: string): number {
  const t = s.trim().replace(",", ".");
  return t === "" ? Number.NaN : Number(t);
}

/** Tanggal hari ini (zona waktu bisnis) untuk nilai bawaan input tanggal. */
export { todayLocal } from "@omvi/core";
