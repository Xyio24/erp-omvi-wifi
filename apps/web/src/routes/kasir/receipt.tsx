/**
 * Kuitansi pembayaran yang bisa dicetak (route /kuitansi/:id). Dua ukuran: A5 dan struk thermal 58 mm.
 * Dicetak lewat window.print() di browser (tanpa PDF dari server); menu & tombol disembunyikan saat cetak.
 */
import { formatRupiah, terbilangRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, ErrorBlock, LoadingBlock } from "../../components/ui";
import { paymentQuery } from "../../lib/queries";
import type { PaymentDetail } from "../../lib/types";
import { cn, formatDate, formatDateTime } from "../../lib/utils";
import { methodLabel, sourceLabel } from "./shared";
import type { ReceiptLayout } from "./search";

const LAYOUTS: { key: ReceiptLayout; label: string }[] = [
  { key: "a5", label: "A5" },
  { key: "58mm", label: "Thermal 58 mm" },
];

/** Ukuran kertas untuk dialog cetak browser. */
const PAGE_CSS: Record<ReceiptLayout, string> = {
  a5: "@page { size: A5 portrait; margin: 10mm; }",
  "58mm": "@page { size: 58mm auto; margin: 2mm; }",
};

export function ReceiptPage() {
  const { paymentId } = useParams({ strict: false }) as { paymentId: string };
  const search = useSearch({ strict: false }) as { layout?: ReceiptLayout; print?: boolean };
  const navigate = useNavigate();
  const layout: ReceiptLayout = search.layout ?? "a5";
  const payment = useQuery(paymentQuery(paymentId));
  const autoPrinted = useRef(false);

  // ?print=1 (dari tombol "Kuitansi" kasir): buka dialog cetak sekali setelah data tampil
  useEffect(() => {
    if (!search.print || !payment.data || autoPrinted.current) return;
    autoPrinted.current = true;
    let timer: number | undefined;
    const printSoon = () => {
      timer = window.setTimeout(() => window.print(), 300);
    };
    // Tunggu logo selesai dimuat (atau gagal) supaya tidak tercetak tanpa logo
    const logoUrl = payment.data.company.logoUrl;
    if (logoUrl) {
      const img = new Image();
      img.onload = printSoon;
      img.onerror = printSoon;
      img.src = logoUrl;
    } else {
      printSoon();
    }
    return () => window.clearTimeout(timer);
  }, [search.print, payment.data]);

  useEffect(() => {
    if (payment.data) document.title = `Kuitansi ${payment.data.code}`;
  }, [payment.data]);

  const setLayout = (l: ReceiptLayout) =>
    void navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, layout: l, print: undefined }), replace: true });

  if (payment.isPending) return <div className="p-6"><LoadingBlock /></div>;
  if (payment.isError) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorBlock error={payment.error} onRetry={() => void payment.refetch()} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <style>{PAGE_CSS[layout]}</style>
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-4 py-3 print:hidden">
        <Button variant="outline" size="sm" onClick={() => (window.history.length > 1 ? window.history.back() : window.close())}>
          <ArrowLeft className="size-4" /> Kembali
        </Button>
        <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label="Ukuran kertas">
          {LAYOUTS.map((l) => (
            <button
              key={l.key}
              type="button"
              aria-pressed={layout === l.key}
              onClick={() => setLayout(l.key)}
              className={cn(
                "rounded px-3 py-1 text-sm font-medium transition-colors",
                layout === l.key ? "bg-brand-700 text-white" : "text-slate-600 hover:bg-slate-100",
              )}
            >
              {l.label}
            </button>
          ))}
        </div>
        <Button size="sm" className="ml-auto" onClick={() => window.print()}>
          <Printer className="size-4" /> Cetak
        </Button>
      </div>

      <div className={cn("mx-auto bg-white shadow-sm print:shadow-none", layout === "a5" ? "w-[148mm] max-w-full" : "w-[58mm]")}>
        {layout === "a5" ? <ReceiptA5 p={payment.data} /> : <ReceiptThermal p={payment.data} />}
      </div>
    </div>
  );
}

function methodText(p: PaymentDetail): string {
  const label = methodLabel(p.method);
  return p.cashAccountName && p.method !== "cash" ? `${label} · ${p.cashAccountName}` : label;
}

function VoidMark({ p }: { p: PaymentDetail }) {
  if (!p.voidedAt) return null;
  return (
    <p className="my-2 border-2 border-red-600 px-2 py-1 text-center font-bold uppercase tracking-widest text-red-600">
      Dibatalkan {formatDate(p.voidedAt.slice(0, 10))}
      {p.voidReason && <span className="block text-[0.7em] font-normal normal-case tracking-normal">{p.voidReason}</span>}
    </p>
  );
}

/** Logo perusahaan; disembunyikan bila gagal dimuat supaya kuitansi tetap rapi. */
function LogoImage({ src, className }: { src: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={src} alt="Logo perusahaan" className={className} onError={() => setFailed(true)} />;
}

// ---------------------------------------------------------------------------
// A5
// ---------------------------------------------------------------------------
export function ReceiptA5({ p }: { p: PaymentDetail }) {
  const rows: [string, string][] = [
    ["ID Pelanggan", p.customerCode],
    ["Nama", p.customerName],
    ...(p.customerAddress ? ([["Alamat", p.customerAddress]] as [string, string][]) : []),
    ...(p.pppoeUsername ? ([["Layanan", p.pppoeUsername]] as [string, string][]) : []),
    ["Paket", `${p.packageName ?? "–"}${p.packageSpeedMbps ? ` (${p.packageSpeedMbps} Mbps)` : ""}`],
    ["Jumlah periode", `${p.periods} bulan`],
    ["Jatuh tempo sebelumnya", formatDate(p.periodStart)],
    ["Jatuh tempo baru", formatDate(p.periodEnd)],
    ["Metode bayar", methodText(p)],
    ...(p.proofDate ? ([["Tanggal bukti transfer", formatDate(p.proofDate)]] as [string, string][]) : []),
  ];
  return (
    <article className="p-6 text-[13px] leading-snug text-slate-900 print:p-0">
      <header className="flex items-start justify-between gap-4 border-b-2 border-slate-800 pb-3">
        <div className="flex items-start gap-3">
          {p.company.logoUrl && <LogoImage src={p.company.logoUrl} className="max-h-16 max-w-28 shrink-0 object-contain" />}
          <div>
            <h1 className="text-lg font-bold">{p.company.name}</h1>
            {p.company.address && <p className="max-w-[18rem] whitespace-pre-line text-xs text-slate-600">{p.company.address}</p>}
            {p.company.phone && <p className="text-xs text-slate-600">Telp/WA {p.company.phone}</p>}
          </div>
        </div>
        <div className="text-right">
          <p className="text-base font-bold tracking-wide">KUITANSI</p>
          <p className="font-mono text-xs">{p.code}</p>
          <p className="text-xs text-slate-600">{formatDateTime(p.paidAt)}</p>
        </div>
      </header>

      <VoidMark p={p} />

      <dl className="mt-3 grid grid-cols-[9.5rem_1fr] gap-x-3 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-slate-600">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 rounded border border-slate-800 px-3 py-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-semibold">Jumlah dibayar</span>
          <span className="text-xl font-bold tabular-nums">{formatRupiah(p.amount)}</span>
        </div>
        <p className="mt-1 text-xs italic text-slate-700">Terbilang: {terbilangRupiah(p.amount)}</p>
        {p.normalAmount !== null && (
          <p className="mt-1 text-xs text-slate-600">
            Nominal normal {formatRupiah(p.normalAmount)}; diubah admin{p.amountOverrideReason ? `: ${p.amountOverrideReason}` : ""}
          </p>
        )}
      </div>

      {p.notes && <p className="mt-2 text-xs text-slate-600">Catatan: {p.notes}</p>}

      <footer className="mt-8 flex items-end justify-between gap-4 text-xs">
        <p className="max-w-[60%] text-slate-600">
          Terima kasih atas pembayaran Anda.{p.source === "psb" ? " Pembayaran pasang baru." : ""} Simpan kuitansi ini sebagai bukti pembayaran.
        </p>
        <div className="text-center">
          <p className="text-slate-600">Kasir</p>
          <p className="mt-10 border-t border-slate-700 px-4 pt-0.5 font-medium">{p.cashierName ?? sourceLabel(p.source)}</p>
        </div>
      </footer>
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
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

export function ReceiptThermal({ p }: { p: PaymentDetail }) {
  return (
    <article className="px-2 py-2 font-mono text-[10px] leading-tight text-black print:p-0">
      <header className="text-center">
        {/* Struk 58 mm: logo kecil dan hitam-putih (printer thermal tidak mencetak warna) */}
        {p.company.logoUrl && <LogoImage src={p.company.logoUrl} className="mx-auto mb-1 max-h-9 max-w-[30mm] object-contain grayscale contrast-150 print:grayscale" />}
        <h1 className="text-xs font-bold">{p.company.name}</h1>
        {p.company.address && <p className="whitespace-pre-line text-[9px]">{p.company.address}</p>}
        {p.company.phone && <p>{p.company.phone}</p>}
        <p className="mt-1 font-bold">KUITANSI PEMBAYARAN</p>
      </header>
      <hr className="my-1.5 border-dashed border-black" />
      <div className="space-y-0.5">
        <Line k="No" v={p.code} />
        <Line k="Tanggal" v={formatDateTime(p.paidAt)} />
        <Line k="Kasir" v={p.cashierName ?? "-"} />
      </div>
      <hr className="my-1.5 border-dashed border-black" />
      <p className="font-bold">{p.customerName}</p>
      <p>{p.customerCode}</p>
      {p.pppoeUsername && <p>{p.pppoeUsername}</p>}
      <hr className="my-1.5 border-dashed border-black" />
      <div className="space-y-0.5">
        <Line k="Paket" v={p.packageName ?? "-"} />
        <Line k="Periode" v={`${p.periods} bln`} />
        <Line k="JT lama" v={formatDate(p.periodStart)} />
        <Line k="JT baru" v={formatDate(p.periodEnd)} />
        <Line k="Metode" v={methodText(p)} />
      </div>
      <hr className="my-1.5 border-dashed border-black" />
      <div className="flex items-baseline justify-between text-xs font-bold">
        <span>TOTAL</span>
        <span className="tabular-nums">{formatRupiah(p.amount)}</span>
      </div>
      <p className="mt-0.5 text-[9px] italic">{terbilangRupiah(p.amount)}</p>
      {p.voidedAt && (
        <p className="mt-1.5 border border-black px-1 py-0.5 text-center font-bold uppercase">Dibatalkan</p>
      )}
      <hr className="my-1.5 border-dashed border-black" />
      <p className="text-center">Terima kasih</p>
    </article>
  );
}
