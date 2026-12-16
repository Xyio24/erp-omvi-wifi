/**
 * Cetak kartu voucher (route /voucher-hotspot/cetak): grid A4 berisi nama perusahaan, SSID hotspot, kode, harga,
 * durasi, dan QR tautan login (bila URL login hotspot diisi di Pengaturan). Dicetak lewat dialog cetak browser.
 * Kode voucher hanya ada di halaman ini (diaudit di server) dan tidak disimpan di cache.
 */
import { formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { useEffect } from "react";
import { Button, ErrorBlock, LoadingBlock } from "../../components/ui";
import { printSheetQuery, type PrintSheet, type VoucherCard } from "../../lib/hotspot";
import { paginateCards, printCss } from "./print-layout";
import { hasPrintTarget, type HotspotPrintSearch } from "./print-search";
import { QrCode } from "./qr";

function Card({ card, sheet }: { card: VoucherCard; sheet: PrintSheet }) {
  return (
    <div className="voucher-card flex flex-col justify-between overflow-hidden rounded border border-dashed border-slate-400 bg-white p-2 text-[10px] leading-tight text-slate-900">
      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-bold">{sheet.company}</p>
          <p className="truncate">WiFi: <span className="font-semibold">{sheet.ssid}</span></p>
          {sheet.dnsName && <p className="truncate">Login: {sheet.dnsName}</p>}
        </div>
        <p className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold text-white">{formatRupiah(card.price)}</p>
      </div>
      <div className="flex items-center justify-between gap-1">
        <div className="min-w-0">
          <p className="text-[9px] uppercase text-slate-500">Kode voucher</p>
          <p className="font-mono text-[15px] font-bold tracking-wider">{card.codeGrouped}</p>
          <p className="mt-0.5 text-[9px]">
            {card.profileName} · {card.duration}
            {card.quota !== "Tanpa batas" ? ` · ${card.quota}` : ""}
          </p>
        </div>
        {card.loginLink && <QrCode text={card.loginLink} size={58} label={`QR login voucher nomor ${card.seq}`} />}
      </div>
      <p className="flex justify-between text-[8px] text-slate-500">
        <span className="truncate">{sheet.note || card.validity}</span>
        <span className="shrink-0">{card.batchCode} #{card.seq}</span>
      </p>
    </div>
  );
}

export function HotspotPrintPage({ search, onBack }: { search: HotspotPrintSearch; onBack: () => void }) {
  // Tanpa batch atau daftar voucher, server menolak (400): tampilkan petunjuk, jangan kirim permintaan
  const hasTarget = hasPrintTarget(search);
  const sheet = useQuery({ ...printSheetQuery(search), enabled: hasTarget });

  useEffect(() => {
    document.title = "Cetak voucher hotspot";
  }, []);

  // ?print=1: buka dialog cetak sekali setelah kartu tampil
  useEffect(() => {
    if (!search.print || !sheet.data) return;
    const t = window.setTimeout(() => window.print(), 400);
    return () => window.clearTimeout(t);
  }, [search.print, sheet.data]);

  if (!hasTarget) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-6">
        <p className="rounded border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">Pilih batch voucher dari halaman Voucher Hotspot, lalu tekan Cetak untuk membuka lembar kartu.</p>
        <Button variant="outline" onClick={onBack}>Kembali</Button>
      </div>
    );
  }
  if (sheet.isPending) return <div className="p-6"><LoadingBlock /></div>;
  if (sheet.isError) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-6">
        <ErrorBlock error={sheet.error} onRetry={() => void sheet.refetch()} />
        <Button variant="outline" onClick={onBack}>Kembali</Button>
      </div>
    );
  }
  const data = sheet.data;
  const pages = paginateCards(data.cards);

  return (
    <div className="bg-slate-100 py-4 print:bg-white print:py-0">
      <style>{printCss()}</style>
      <div className="no-print mx-auto mb-4 flex max-w-[194mm] flex-wrap items-center justify-between gap-2 px-2">
        <div>
          <Button variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" /> Kembali
          </Button>
          <span className="ml-3 text-sm text-slate-600">{data.cards.length} kartu · {pages.length} halaman A4</span>
        </div>
        <Button onClick={() => window.print()}>
          <Printer className="size-4" /> Cetak
        </Button>
      </div>
      {data.ssidWarnings.length > 0 && (
        <p className="no-print mx-auto mb-3 max-w-[194mm] rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{data.ssidWarnings.join(" ")}</p>
      )}
      {!data.hasQr && <p className="no-print mx-auto mb-3 max-w-[194mm] text-xs text-slate-500">QR tidak dicetak karena URL login hotspot belum diisi di Pengaturan › Voucher hotspot.</p>}
      {pages.map((page) => (
        <section key={page.index} className="sheet bg-white shadow">
          {page.cards.map((card) => (
            <Card key={card.id} card={card} sheet={data} />
          ))}
        </section>
      ))}
    </div>
  );
}
