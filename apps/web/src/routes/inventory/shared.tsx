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
import { useRef, useState } from "react";
import { Button, focusWhenLost, Input, Pagination, QuerySelect, Spinner, StatusTag, type QueryLike } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { customersQuery, meQuery, staffQuery } from "../../lib/queries";
import type { AuditEntry } from "../../lib/inventory";
import type { StaffRole } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDateTime } from "../../lib/utils";
import { ONU_ASSET_STATUS, PURCHASE_STATUS, signedMovementQty, signPrefix, STOCK_LEVEL } from "./model";

export { formatQty };

/** Teks tombol ghost yang merusak/membatalkan: merah tua (6,47:1 di putih), tetap merah saat hover. */
export const DANGER_TEXT = "text-danger-strong not-disabled:hover:text-danger-deep";

/** Tombol hapus di kaki dialog, terpisah ke kiri dari tombol simpan. */
export const DANGER_GHOST = `mr-auto ${DANGER_TEXT}`;

/** Tautan teks di sel tabel: 44px di layar sentuh tanpa mengubah kepadatan desktop. */
export const CELL_LINK =
  "font-medium text-primary-ink underline-offset-2 hover:underline hover:text-primary-active pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center";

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
    isError: me.isError,
    error: me.error,
    refetch: me.refetch,
  };
}

export function StockLevelBadge({ level }: { level: StockLevel }) {
  return <StatusTag meta={STOCK_LEVEL[level]} />;
}

/** Jenis mutasi sebagai kata biasa (bukan status berwarna). */
export function MovementTypeText({ type }: { type: StockMovementType }) {
  return <span className="font-medium text-ink">{STOCK_MOVEMENT_LABELS[type]}</span>;
}

/** Jumlah bertanda sesuai pengaruhnya ke saldo (+5 / −3), di ink: arah dibaca dari tandanya, bukan warnanya. */
export function SignedQty({ type, qty, unit }: { type: StockMovementType; qty: number; unit?: string | null }) {
  const signed = signedMovementQty(type, qty);
  return (
    <span className="font-medium text-ink tabular-nums">
      {signPrefix(signed)}
      {formatQty(Math.abs(signed))}
      {unit ? ` ${unit}` : ""}
    </span>
  );
}

export function OnuStatusBadge({ status }: { status: OnuStatus }) {
  return <StatusTag meta={ONU_ASSET_STATUS[status]} />;
}

export function PurchaseStatusBadge({ status }: { status: PurchaseRequestStatus }) {
  return <StatusTag meta={PURCHASE_STATUS[status]} />;
}

/** Query turunan untuk QuerySelect (daftar yang sudah disaring, keadaan memuat/galat dari query aslinya). */
export function derived<T>(q: Omit<QueryLike<unknown>, "data">, items: T[] | undefined): QueryLike<T[]> {
  return { data: items, error: q.error, isPending: q.isPending, isError: q.isError, refetch: q.refetch };
}

/** Pilihan pegawai aktif (opsional: hanya role tertentu). Memuat, galat dengan "Coba lagi", dan kosong terlihat. */
export function StaffSelect({
  value,
  onChange,
  roles,
  placeholder = "Pilih pegawai",
  id,
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  roles?: StaffRole[];
  placeholder?: string;
  id?: string;
  className?: string;
}) {
  const staff = useQuery(staffQuery);
  const list = staff.data?.filter((s) => s.active !== false && (!roles || s.roles.some((r) => roles.includes(r)) || s.id === value));
  return (
    <QuerySelect
      id={id}
      className={className}
      aria-label={id ? undefined : placeholder}
      query={derived(staff, list)}
      placeholder={placeholder}
      emptyLabel="Belum ada pegawai"
      optionValue={(s) => s.id}
      optionLabel={(s) => s.name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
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
  const searching = debounced.length >= 2;
  const result = useQuery({ ...customersQuery({ q: debounced, pageSize: 8, sort: "code", dir: "asc" }), enabled: searching });
  // Memilih dan "Ganti" saling menukar daftar hasil dengan label terpilih, jadi kontrol yang diaktifkan hilang:
  // fokus pindah ke "Ganti" setelah memilih, dan ke kolom cari setelah "Ganti"
  const changeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-control border border-outline-strong bg-surface-raised py-1 pr-1 pl-3 text-sm text-ink">
        <span className="min-w-0 truncate">{value.label}</span>
        <Button
          ref={changeRef}
          size="sm"
          variant="ghost"
          onClick={() => {
            onChange(null);
            focusWhenLost(() => inputRef.current);
          }}
        >
          Ganti
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Input ref={inputRef} id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ketik ID atau nama pelanggan (min. 2 huruf)" />
      {searching && result.isPending && (
        <p role="status" className="flex items-center gap-2 text-xs text-ink-muted">
          <Spinner decorative className="size-4" /> Mencari pelanggan…
        </p>
      )}
      {searching && result.isError && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
          {errorMessage(result.error)}
          <button
            type="button"
            className="font-semibold text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11"
            onClick={() => void result.refetch()}
          >
            Coba lagi
          </button>
        </p>
      )}
      {searching && result.data && result.data.items.length === 0 && <p className="text-xs text-ink-muted">Tidak ada pelanggan cocok.</p>}
      {searching && result.data && result.data.items.length > 0 && (
        <ul aria-label="Hasil pencarian pelanggan" className="max-h-48 overflow-y-auto rounded-control border border-outline bg-surface text-sm">
          {result.data.items.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="block min-h-10 w-full px-3 py-2 text-left text-ink hover:bg-surface-raised active:bg-surface-sunken pointer-coarse:min-h-11"
                onClick={() => {
                  onChange({ id: c.id, label: `${c.code} · ${c.name}` });
                  focusWhenLost(() => changeRef.current);
                }}
              >
                <span className="font-mono font-medium">{c.code}</span> · {c.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Pembagian halaman kit, disembunyikan bila semua baris muat di satu halaman. */
export function TablePagination({ page, pageSize, total, onPage, className }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; className?: string }) {
  if (total <= pageSize) return null;
  return <Pagination page={page} pageSize={pageSize} total={total} onPageChange={onPage} className={className} />;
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
    parts.push(`Dari ${label(before.status)} menjadi ${label(after.status)}`);
  }
  for (const key of ["note", "reason", "label", "notes"] as const) {
    if (typeof after[key] === "string" && after[key]) parts.push(String(after[key]));
  }
  return parts.length ? parts.join(" · ") : null;
}

/** Riwayat sebagai garis waktu netral (titik dan garis abu, tanpa warna status). */
export function HistoryList({ entries, className }: { entries: AuditEntry[]; className?: string }) {
  if (!entries.length) return <p className={cn("text-sm text-ink-muted", className)}>Belum ada riwayat.</p>;
  return (
    <ol className={cn("space-y-3 text-sm", className)}>
      {entries.map((e) => {
        const detail = summarize(e);
        return (
          <li key={e.id} className="relative pl-5 before:absolute before:top-1.5 before:left-0.5 before:size-2 before:rounded-full before:bg-ink-muted after:absolute after:top-4 after:bottom-[-0.75rem] after:left-[0.4rem] after:w-px after:bg-outline last:after:hidden">
            <p className="font-medium text-ink">{ACTION_LABELS[e.action] ?? e.action}</p>
            <p className="text-xs text-ink-muted">
              {formatDateTime(e.at)} · {e.actorLabel ?? "Sistem"}
            </p>
            {detail && <p className="text-xs text-ink">{detail}</p>}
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
