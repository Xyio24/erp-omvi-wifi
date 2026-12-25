/**
 * Cetak kartu voucher (route /voucher-hotspot/cetak): grid A4 berisi nama perusahaan, SSID hotspot, kode, harga,
 * durasi, dan QR tautan login (bila URL login hotspot diisi di Pengaturan). Dicetak lewat dialog cetak browser.
 * Kode voucher hanya ada di halaman ini (diaudit di server) dan tidak disimpan di cache.
 *
 * Cetak hanya teks tinta dan garis: harga bergaris tepi (bukan isian hitam berteks putih, yang hilang bila
 * "Grafik latar" di dialog cetak tidak dicentang). Garis potong putus-putus abu. Teks kartu 8-11px semuanya tinta
 * (bukan abu): huruf sekecil itu memudar di printer laser hemat toner; hierarki dibawa ukuran dan tebal huruf.
 */
import { formatRupiah, hotspotPermissions } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { PrintPage } from "../../components/print/print-page";
import { Button, EmptyState, ErrorBlock, ForbiddenState, LoadingState, StatusGlyph } from "../../components/ui";
import { printSheetQuery, type PrintSheet, type VoucherCard } from "../../lib/hotspot";
import { meQuery } from "../../lib/queries";
import { paginateCards, printCss } from "./print-layout";
import { hasPrintTarget, type HotspotPrintSearch } from "./print-search";
import { QrCode } from "./qr";

/** Judul tab persis (spec 11), juga nama berkas saat disimpan sebagai PDF. */
export const HOTSPOT_PRINT_TITLE = "Cetak voucher hotspot";

function Card({ card, sheet }: { card: VoucherCard; sheet: PrintSheet }) {
  return (
    <div className="voucher-card flex flex-col justify-between overflow-hidden rounded-chip border border-dashed border-outline-strong bg-surface p-2 text-[10px] leading-tight text-ink">
      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-bold">{sheet.company}</p>
          <p className="truncate">
            WiFi: <span className="font-semibold">{sheet.ssid}</span>
          </p>
          {sheet.dnsName && <p className="truncate">Login: {sheet.dnsName}</p>}
        </div>
        <p className="shrink-0 rounded-chip border border-ink px-1.5 py-0.5 text-[11px] font-bold tabular-nums">{formatRupiah(card.price)}</p>
      </div>
      <div className="flex items-center justify-between gap-1">
        <div className="min-w-0">
          <p className="text-[9px]">Kode voucher</p>
          <p className="font-mono text-[15px] font-bold tracking-wider">{card.codeGrouped}</p>
          <p className="mt-0.5 text-[9px]">
            {card.profileName} · {card.duration}
            {card.quota !== "Tanpa batas" ? ` · ${card.quota}` : ""}
          </p>
        </div>
        {card.loginLink && <QrCode text={card.loginLink} size={58} label={`QR login voucher nomor ${card.seq}`} />}
      </div>
      <p className="flex justify-between text-[8px]">
        <span className="truncate">{sheet.note || card.validity}</span>
        <span className="shrink-0">
          {card.batchCode} #{card.seq}
        </span>
      </p>
    </div>
  );
}

function StatePage({ children }: { children: ReactNode }) {
  return <main className="mx-auto max-w-lg space-y-3 p-6">{children}</main>;
}

export function HotspotPrintPage({ search, onBack }: { search: HotspotPrintSearch; onBack: () => void }) {
  // Tanpa batch atau daftar voucher, server menolak (400): tampilkan petunjuk, jangan kirim permintaan
  const hasTarget = hasPrintTarget(search);
  const me = useQuery(meQuery);
  // Role tanpa izin cetak voucher melihat ForbiddenState tanpa permintaan 403 (aturan @omvi/core yang sama dengan API)
  const allowed = me.data ? hotspotPermissions(me.data.roles).print : false;
  const sheet = useQuery({ ...printSheetQuery(search), enabled: hasTarget && allowed });

  useEffect(() => {
    document.title = HOTSPOT_PRINT_TITLE;
  }, []);

  // ?print=1: buka dialog cetak sekali setelah kartu tampil
  useEffect(() => {
    if (!search.print || !sheet.data?.cards.length) return;
    const t = window.setTimeout(() => window.print(), 400);
    return () => window.clearTimeout(t);
  }, [search.print, sheet.data]);

  const back = (
    <Button variant="outline" onClick={onBack}>
      Kembali
    </Button>
  );

  if (me.data && !allowed) {
    return (
      <StatePage>
        <h1 className="text-xl font-semibold text-ink">{HOTSPOT_PRINT_TITLE}</h1>
        <ForbiddenState message="Kartu voucher hanya bisa dicetak kasir, admin, NOC, super admin, dan owner." />
        {back}
      </StatePage>
    );
  }
  if (!hasTarget) {
    return (
      <StatePage>
        <h1 className="text-xl font-semibold text-ink">{HOTSPOT_PRINT_TITLE}</h1>
        <p className="rounded-control border border-outline bg-surface px-4 py-3 text-sm text-ink">
          Pilih batch voucher dari halaman Voucher Hotspot, lalu tekan Cetak untuk membuka lembar kartu.
        </p>
        {back}
      </StatePage>
    );
  }
  if (me.isError) {
    return (
      <StatePage>
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
        {back}
      </StatePage>
    );
  }
  if (!me.data || sheet.isPending) {
    return (
      <StatePage>
        <LoadingState label="Memuat kartu voucher…" />
      </StatePage>
    );
  }
  if (sheet.isError) {
    return (
      <StatePage>
        <ErrorBlock error={sheet.error} onRetry={() => void sheet.refetch()} />
        {back}
      </StatePage>
    );
  }
  const data = sheet.data;
  if (!data.cards.length) {
    return (
      <StatePage>
        <h1 className="text-xl font-semibold text-ink">{HOTSPOT_PRINT_TITLE}</h1>
        <EmptyState title="Tidak ada voucher untuk dicetak">Batch ini belum berisi voucher, atau semua voucher yang dipilih sudah tidak tersedia.</EmptyState>
        {back}
      </StatePage>
    );
  }
  const pages = paginateCards(data.cards);

  return (
    <PrintPage
      pageCss={printCss()}
      toolbar={
        <>
          <Button variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden /> Kembali
          </Button>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-ink">{HOTSPOT_PRINT_TITLE}</h1>
            <p className="text-sm text-ink-muted tabular-nums">
              {data.cards.length} kartu · {pages.length} halaman A4
            </p>
          </div>
          <Button className="ml-auto" onClick={() => window.print()}>
            <Printer className="size-4" aria-hidden /> Cetak
          </Button>
        </>
      }
      notices={
        data.ssidWarnings.length > 0 || !data.hasQr ? (
          <>
            {data.ssidWarnings.length > 0 && (
              <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-warning-strong">
                <StatusGlyph shape="triangle" className="mt-1" /> <span>{data.ssidWarnings.join(" ")}</span>
              </p>
            )}
            {!data.hasQr && <p className="text-sm text-ink-muted">QR tidak dicetak karena URL login hotspot belum diisi di Pengaturan › Voucher hotspot.</p>}
          </>
        ) : undefined
      }
    >
      {/* Lembar selebar A4 (194mm): di HP digulir di wadahnya sendiri, halaman tidak melebar. Cetak dari desktop. */}
      <div tabIndex={0} role="region" aria-label="Lembar kartu voucher" className="overflow-x-auto print:overflow-visible">
        {pages.map((page) => (
          <section key={page.index} aria-label={`Halaman ${page.index} dari ${pages.length}`} className="sheet bg-surface shadow-raised">
            {page.cards.map((card) => (
              <Card key={card.id} card={card} sheet={data} />
            ))}
          </section>
        ))}
      </div>
    </PrintPage>
  );
}
