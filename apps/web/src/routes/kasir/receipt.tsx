/**
 * Kuitansi pembayaran yang bisa dicetak (route /kuitansi/:id). Dua ukuran: A5 dan struk thermal 58 mm.
 * Dicetak lewat window.print() di browser (tanpa PDF dari server); bilah kontrol disembunyikan saat cetak.
 * Dokumen digambar oleh components/print/receipt-document.tsx (dipakai juga oleh kuitansi portal).
 *
 * Ukuran kertas (components/print/page-css.ts): A5 tegak margin 10mm; struk 58 mm memakai lebar 58mm dan tinggi
 * yang dihitung dari isi struk, karena "58mm auto" tidak sah dan membuat Chrome memakai kertas A4 bawaan.
 */
import { PAYMENT_METHOD_LABELS, PAYMENT_SOURCE_LABELS, formatRupiah, terbilangRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Printer } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { receiptPageCss } from "../../components/print/page-css";
import { PrintPage, useContentHeight } from "../../components/print/print-page";
import { ReceiptA5Document, ReceiptThermalDocument, type ReceiptA5Data, type ReceiptThermalData } from "../../components/print/receipt-document";
import { Button, ErrorBlock, ForbiddenState, LoadingState, SegmentedControl } from "../../components/ui";
import { meQuery, paymentQuery } from "../../lib/queries";
import type { PaymentDetail } from "../../lib/types";
import { formatDate, formatDateTime } from "../../lib/utils";
import type { ReceiptLayout } from "./search";

const LAYOUTS = [
  { value: "a5", label: "A5" },
  { value: "58mm", label: "Thermal 58 mm" },
] as const satisfies readonly { value: ReceiptLayout; label: string }[];

/** Role yang boleh membuka detail pembayaran (API: kasir dan admin; owner dan super admin selalu). */
const RECEIPT_ROLES = new Set(["owner", "super_admin", "admin", "kasir"]);

const goBack = () => (window.history.length > 1 ? window.history.back() : window.close());

/** Keadaan sebelum kuitansi tampil (memuat, galat, tanpa akses): tetap punya h1 halaman. */
function StatePage({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-lg space-y-3 p-6">
      <h1 className="text-2xl font-semibold text-ink">Kuitansi</h1>
      {children}
    </main>
  );
}

export function ReceiptPage() {
  const { paymentId } = useParams({ strict: false }) as { paymentId: string };
  const search = useSearch({ strict: false }) as { layout?: ReceiptLayout; print?: boolean };
  const navigate = useNavigate();
  const layout: ReceiptLayout = search.layout ?? "a5";
  const me = useQuery(meQuery);
  // Role tanpa akses kasir melihat ForbiddenState tanpa permintaan 403 ke API
  const allowed = me.data ? me.data.roles.some((r) => RECEIPT_ROLES.has(r)) : false;
  const payment = useQuery({ ...paymentQuery(paymentId), enabled: allowed });
  const autoPrinted = useRef(false);
  const thermalRef = useRef<HTMLDivElement>(null);
  const thermalHeight = useContentHeight(thermalRef, layout === "58mm" && Boolean(payment.data));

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
    document.title = payment.data ? `Kuitansi ${payment.data.code}` : "Kuitansi";
  }, [payment.data]);

  const setLayout = (l: ReceiptLayout) =>
    void navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, layout: l, print: undefined }), replace: true });

  if (me.data && !allowed) {
    return (
      <StatePage>
        <ForbiddenState message="Kuitansi hanya bisa dibuka kasir, admin, super admin, dan owner." />
        <Button variant="outline" onClick={goBack}>
          Kembali
        </Button>
      </StatePage>
    );
  }
  if (me.isError) {
    return (
      <StatePage>
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      </StatePage>
    );
  }
  if (!me.data || payment.isPending) {
    return (
      <StatePage>
        <LoadingState label="Memuat kuitansi…" />
      </StatePage>
    );
  }
  if (payment.isError) {
    return (
      <StatePage>
        <ErrorBlock error={payment.error} onRetry={() => void payment.refetch()} />
        <Button variant="outline" onClick={goBack}>
          Kembali
        </Button>
      </StatePage>
    );
  }

  const p = payment.data;
  return (
    <PrintPage
      pageCss={receiptPageCss(layout, thermalHeight)}
      paperClassName={layout === "a5" ? "w-[148mm] max-w-full" : "w-[58mm] print:w-auto"}
      toolbar={
        <>
          <Button variant="outline" size="sm" onClick={goBack}>
            <ArrowLeft className="size-4" aria-hidden /> Kembali
          </Button>
          <SegmentedControl label="Ukuran kertas" size="sm" options={LAYOUTS} value={layout} onChange={setLayout} />
          <Button size="sm" className="ml-auto" onClick={() => window.print()}>
            <Printer className="size-4" aria-hidden /> Cetak
          </Button>
        </>
      }
    >
      {layout === "a5" ? (
        <ReceiptA5 p={p} />
      ) : (
        <div ref={thermalRef}>
          <ReceiptThermal p={p} />
        </div>
      )}
    </PrintPage>
  );
}

function methodText(p: PaymentDetail): string {
  const label = PAYMENT_METHOD_LABELS[p.method];
  return p.cashAccountName && p.method !== "cash" ? `${label} · ${p.cashAccountName}` : label;
}

function voidOf(p: PaymentDetail) {
  return p.voidedAt ? { dateText: formatDate(p.voidedAt.slice(0, 10)), reason: p.voidReason } : null;
}

/** Data kuitansi A5 dari detail pembayaran kasir (murni; diuji lewat ReceiptA5). */
export function receiptA5Data(p: PaymentDetail): ReceiptA5Data {
  const rows: [string, string][] = [
    ["ID pelanggan", p.customerCode],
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
  return {
    code: p.code,
    paidAtText: formatDateTime(p.paidAt),
    company: { name: p.company.name, address: p.company.address, phone: p.company.phone, logoUrl: p.company.logoUrl },
    rows,
    amount: p.amount,
    terbilang: terbilangRupiah(p.amount),
    amountNote:
      p.normalAmount !== null ? `Nominal normal ${formatRupiah(p.normalAmount)}; diubah admin${p.amountOverrideReason ? `: ${p.amountOverrideReason}` : ""}` : null,
    notes: p.notes,
    thanks: `Terima kasih atas pembayaran Anda.${p.source === "psb" ? " Pembayaran pasang baru." : ""} Simpan kuitansi ini sebagai bukti pembayaran.`,
    signer: { role: "Kasir", name: p.cashierName ?? PAYMENT_SOURCE_LABELS[p.source] },
    voided: voidOf(p),
  };
}

/** Data struk 58 mm dari detail pembayaran kasir. */
export function receiptThermalData(p: PaymentDetail): ReceiptThermalData {
  return {
    code: p.code,
    paidAtText: formatDateTime(p.paidAt),
    company: { name: p.company.name, address: p.company.address, phone: p.company.phone, logoUrl: p.company.logoUrl },
    meta: [
      ["No", p.code],
      ["Tanggal", formatDateTime(p.paidAt)],
      ["Kasir", p.cashierName ?? "-"],
    ],
    party: [p.customerName, p.customerCode, ...(p.pppoeUsername ? [p.pppoeUsername] : [])],
    rows: [
      ["Paket", p.packageName ?? "-"],
      ["Periode", `${p.periods} bln`],
      ["JT lama", formatDate(p.periodStart)],
      ["JT baru", formatDate(p.periodEnd)],
      ["Metode", methodText(p)],
    ],
    amount: p.amount,
    terbilang: terbilangRupiah(p.amount),
    voided: Boolean(p.voidedAt),
  };
}

export function ReceiptA5({ p }: { p: PaymentDetail }) {
  return <ReceiptA5Document d={receiptA5Data(p)} />;
}

export function ReceiptThermal({ p }: { p: PaymentDetail }) {
  return <ReceiptThermalDocument d={receiptThermalData(p)} />;
}
