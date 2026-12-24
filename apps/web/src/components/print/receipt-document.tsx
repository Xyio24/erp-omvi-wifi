/**
 * Dokumen kuitansi bersama (kasir /kuitansi/:id dan portal /portal/kuitansi/:id). Murni presentasi: tanpa router,
 * query client, atau @omvi/core penuh, supaya paket portal yang kecil juga bisa memakainya.
 *
 * Aturan cetak (rencana 2.6, R-31): label abu tua (token mark-neutral) dan isi hampir hitam di A5; struk thermal 58 mm
 * seluruhnya hitam karena printer 1-bit membuat abu-abu muda menjadi bintik. Hanya garis dan teks, tanpa isian
 * latar: Chrome tidak mencetak warna latar kecuali "Grafik latar" dicentang, jadi tidak ada informasi yang boleh
 * bergantung pada latar. Stempel "Kuitansi" dan "Dibatalkan" tetap huruf kapital (fungsi stempel dokumen).
 */
import { formatRupiah } from "@omvi/core/public";
import type { ReactNode } from "react";
import { BrandLogo } from "../brand/brand-logo";

export interface ReceiptCompany {
  name: string;
  address?: string | null;
  phone?: string | null;
  /** Logo unggahan; null = tanda prototipe (owner A4). */
  logoUrl?: string | null;
}

export interface ReceiptVoid {
  dateText: string;
  reason?: string | null;
}

export interface ReceiptA5Data {
  code: string;
  paidAtText: string;
  company: ReceiptCompany;
  /** Rincian [label, nilai] sesuai urutan tampil. */
  rows: readonly (readonly [string, string])[];
  amount: number;
  /** "seratus dua puluh ribu rupiah"; dilewati bila pemanggil tidak punya fungsi terbilang. */
  terbilang?: string | null;
  /** Mis. "Nominal normal Rp 150.000; diubah admin: ..." */
  amountNote?: string | null;
  notes?: string | null;
  thanks: string;
  /** Tanda tangan penerima, mis. { role: "Kasir", name: "..." }. */
  signer?: { role: string; name: string } | null;
  voided?: ReceiptVoid | null;
}

export interface ReceiptThermalData {
  code: string;
  paidAtText: string;
  company: ReceiptCompany;
  /** Baris kepala (No, Tanggal, Kasir). */
  meta: readonly (readonly [string, string])[];
  /** Nama pelanggan (tebal) lalu ID dan akun layanan. */
  party: readonly string[];
  /** Rincian singkat [label, nilai]. */
  rows: readonly (readonly [string, string])[];
  amount: number;
  terbilang?: string | null;
  voided?: boolean;
}

/** Stempel pembatalan: garis tebal dan teks hitam (tanpa merah: printer laser hitam-putih dan thermal 1-bit). */
function VoidStamp({ v }: { v: ReceiptVoid }) {
  return (
    <p className="my-2 border-2 border-ink px-2 py-1 text-center font-bold tracking-widest text-ink uppercase">
      Dibatalkan {v.dateText}
      {v.reason && <span className="block text-[0.7em] font-normal tracking-normal normal-case">{v.reason}</span>}
    </p>
  );
}

function DefinitionRows({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="mt-3 grid grid-cols-[9.5rem_1fr] gap-x-3 gap-y-1">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-mark-neutral">{k}</dt>
          <dd className="font-medium break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// A5
// ---------------------------------------------------------------------------
export function ReceiptA5Document({ d, children }: { d: ReceiptA5Data; children?: ReactNode }) {
  return (
    <article className="p-6 text-[13px] leading-snug text-ink print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b-2 border-ink pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <BrandLogo variant="receipt-a5" logoUrl={d.company.logoUrl ?? null} name={d.company.name} />
          <div className="min-w-0">
            <p className="text-lg font-bold">{d.company.name}</p>
            {d.company.address && <p className="max-w-[18rem] text-xs whitespace-pre-line text-mark-neutral">{d.company.address}</p>}
            {d.company.phone && <p className="text-xs text-mark-neutral">Telp/WA {d.company.phone}</p>}
          </div>
        </div>
        <div className="ml-auto shrink-0 text-right">
          <h1 className="text-base font-bold tracking-wide uppercase">Kuitansi</h1>
          <p className="font-mono text-xs">{d.code}</p>
          <p className="text-xs text-mark-neutral">{d.paidAtText}</p>
        </div>
      </header>

      {d.voided && <VoidStamp v={d.voided} />}

      <DefinitionRows rows={d.rows} />

      <div className="mt-4 rounded-chip border border-ink px-3 py-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-semibold">Jumlah dibayar</span>
          <span className="text-xl font-bold tabular-nums">{formatRupiah(d.amount)}</span>
        </div>
        {d.terbilang && <p className="mt-1 text-xs italic">Terbilang: {d.terbilang}</p>}
        {d.amountNote && <p className="mt-1 text-xs text-mark-neutral">{d.amountNote}</p>}
      </div>

      {d.notes && <p className="mt-2 text-xs text-mark-neutral">Catatan: {d.notes}</p>}

      <footer className="mt-8 flex items-end justify-between gap-4 text-xs">
        <p className="max-w-[60%] text-mark-neutral">{d.thanks}</p>
        {d.signer && (
          <div className="text-center">
            <p className="text-mark-neutral">{d.signer.role}</p>
            <p className="mt-10 border-t border-ink px-4 pt-0.5 font-medium">{d.signer.name}</p>
          </div>
        )}
      </footer>
      {children}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Thermal 58 mm
// ---------------------------------------------------------------------------
function Line({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span>{k}</span>
      <span className="text-right font-medium break-words">{v}</span>
    </div>
  );
}

function Rule() {
  return <hr className="my-1.5 border-dashed border-black" />;
}

export function ReceiptThermalDocument({ d }: { d: ReceiptThermalData }) {
  const [first, ...rest] = d.party;
  return (
    <article className="px-2 py-2 font-mono text-[10px] leading-tight text-black print:p-0">
      <header className="text-center">
        {/* Logo kecil hitam-putih (varian receipt-58): printer thermal tidak mencetak warna */}
        <BrandLogo variant="receipt-58" logoUrl={d.company.logoUrl ?? null} name={d.company.name} className="mb-1 justify-center" />
        <p className="text-xs font-bold">{d.company.name}</p>
        {d.company.address && <p className="text-[9px] whitespace-pre-line">{d.company.address}</p>}
        {d.company.phone && <p>{d.company.phone}</p>}
        <h1 className="mt-1 font-bold uppercase">Kuitansi pembayaran</h1>
      </header>
      <Rule />
      <div className="space-y-0.5">
        {d.meta.map(([k, v]) => (
          <Line key={k} k={k} v={v} />
        ))}
      </div>
      <Rule />
      {first && <p className="font-bold">{first}</p>}
      {rest.map((line, i) => (
        // ID pelanggan dan akun PPPoE bisa sama persis, jadi kunci memakai urutan
        <p key={i}>{line}</p>
      ))}
      <Rule />
      <div className="space-y-0.5">
        {d.rows.map(([k, v]) => (
          <Line key={k} k={k} v={v} />
        ))}
      </div>
      <Rule />
      <div className="flex items-baseline justify-between text-xs font-bold">
        <span>Total</span>
        <span className="tabular-nums">{formatRupiah(d.amount)}</span>
      </div>
      {d.terbilang && <p className="mt-0.5 text-[9px] italic">{d.terbilang}</p>}
      {d.voided && <p className="mt-1.5 border border-black px-1 py-0.5 text-center font-bold uppercase">Dibatalkan</p>}
      <Rule />
      <p className="text-center">Terima kasih</p>
    </article>
  );
}
