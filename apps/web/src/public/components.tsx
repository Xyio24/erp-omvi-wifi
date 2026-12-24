/**
 * Bagian bersama halaman publik (isolir, cek tagihan) dan portal pelanggan. Paket kecil: hanya kit UI,
 * @omvi/core/public, dan lib kecil (status, merek, judul); tidak pernah mesin kaca (kaca dibatasi ke CSS di entry).
 *
 * Dial (rencana 1): portal ENERGY 2 / RHYTHM 1 / MOTION 1, isolir ENERGY 1. Satu titik fokus per layar: angka
 * tagihan di BillCard (32px tabular, tinta) dengan StatusTag di bawahnya. Kontrol 48px dengan teks 16px (Q1a):
 * pelanggan membuka halaman ini di HP murah, sering di luar ruangan.
 */
import { formatDateId, formatRupiah } from "@omvi/core/public";
import { Check, Copy, MessageCircle, QrCode } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { BrandLogo } from "../components/brand/brand-logo";
// Impor langsung per berkas, bukan lewat barrel ../components/ui: paket publik hanya membawa kit yang dipakainya
// (tabel, menu, bilah, tab, FiberPath, dan kawan-kawannya tidak ikut terunduh di /isolir, /cek-tagihan, /portal).
import { buttonClass } from "../components/ui/button";
import { GlassSurface } from "../components/ui/glass";
import { StatusGlyph, StatusTag } from "../components/ui/status-tag";
import { useBrand } from "../lib/brand";
import { cn } from "../lib/cn";
import { usePageTitle } from "../lib/page-title";
import type { StatusMeta } from "../lib/status";
import type { PaymentInstructions, PublicBill, PublicBillingData } from "./client";

/** Kontrol 48px dan teks 16px (Q1a). Juga di layar sentuh, menimpa 44px bawaan kit. */
export const TOUCH = "h-12 pointer-coarse:h-12 text-base";
/** Sama, untuk tombol berlabel panjang yang boleh turun ke baris kedua di layar 360px (tinggi minimal 48px). */
export const TOUCH_WRAP = "h-auto min-h-12 py-2 pointer-coarse:h-auto text-base whitespace-normal text-center";

/** Nama cadangan sebelum nama perusahaan diketahui. */
export const FALLBACK_COMPANY = "Layanan internet";

/**
 * Kerangka halaman publik: kepala kaca CSS terang (logo + nama perusahaan), satu kolom isi dengan h1, kaki.
 * `title` mengisi judul tab ("<title> · <perusahaan>"); `heading` (bawaan = title) menjadi h1.
 */
export function PublicLayout({
  companyName,
  title,
  heading,
  intro,
  nav,
  bottomBar,
  width = "narrow",
  children,
}: {
  /** Nama dari data halaman; bila belum ada dipakai nama dari GET /api/public/brand. */
  companyName?: string | null;
  title: string;
  heading?: ReactNode;
  /** Kalimat di bawah h1. */
  intro?: ReactNode;
  /** Navigasi portal (satu elemen, lihat portal/layout.tsx). */
  nav?: ReactNode;
  /** `nav` menjadi bilah bawah tetap di HP (di bawah 640px): halaman diberi ruang dan scroll-padding bawah. */
  bottomBar?: boolean;
  width?: "narrow" | "wide";
  children: ReactNode;
}) {
  const brand = useBrand();
  const name = companyName?.trim() || brand?.companyName || FALLBACK_COMPANY;
  usePageTitle(title, name);
  const column = width === "wide" ? "max-w-2xl" : "max-w-lg";
  return (
    <div className={cn("flex min-h-full flex-col bg-surface-raised text-ink", bottomBar && "pb-[calc(3.5rem+env(safe-area-inset-bottom))] sm:pb-0")}>
      {/* Fokus papan ketik tidak boleh tertutup bilah lengket: kepala 64px (+ menu portal 48px di layar lebar),
          bilah bawah portal 56px + area aman di HP (aturan kaca 6) */}
      <style>
        {bottomBar
          ? "html{scroll-padding-top:8rem}@media (max-width:639.98px){html{scroll-padding-top:5rem;scroll-padding-bottom:calc(4.5rem + env(safe-area-inset-bottom))}}"
          : "html{scroll-padding-top:5rem}"}
      </style>
      {/* Kaca di bilah navigasi saja (2.8); halaman publik dibatasi ke renderer css oleh entry.tsx */}
      <GlassSurface as="header" variant="bar" className="sticky top-0 z-20 border-b border-outline print:static">
        <div className={cn("mx-auto flex h-16 items-center px-4", column)}>
          <BrandLogo variant="header" logoUrl={brand?.logoUrl ?? null} name={name} className="min-w-0" />
        </div>
      </GlassSurface>
      {nav}
      <main className={cn("mx-auto w-full flex-1 space-y-4 px-4 pt-6 pb-8", column)}>
        <div className="space-y-1.5 pb-1">
          <h1 className="text-2xl font-semibold text-ink sm:text-3xl">{heading ?? title}</h1>
          {intro && <div className="text-base text-ink-muted">{intro}</div>}
        </div>
        {children}
      </main>
      <footer className={cn("mx-auto w-full px-4 pb-8 text-center text-xs text-ink-muted", column)}>{name}</footer>
    </div>
  );
}

/** Kartu isi: putih padat, tepi 1px, radius 18px (lembar portal). */
export function Panel({ title, children, className, labelledBy }: { title?: ReactNode; children: ReactNode; className?: string; labelledBy?: string }) {
  const autoId = useId();
  const id = labelledBy ?? `${autoId}-h`;
  return (
    <section aria-labelledby={title ? id : undefined} className={cn("rounded-sheet border border-outline bg-surface p-4 sm:p-5", className)}>
      {title && (
        <h2 id={id} className="mb-3 text-base font-semibold text-ink">
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}

/** Status tagihan publik (glyph + label + warna). Lokal karena labelnya khusus halaman pelanggan. */
export const BILL_STATE: Record<PublicBill["state"], StatusMeta> = {
  paid: { label: "Lunas / aktif", family: "success" },
  due_soon: { label: "Segera jatuh tempo", family: "warning" },
  overdue: { label: "Belum dibayar", family: "danger" },
  fasum: { label: "Layanan fasilitas umum", family: "neutral" },
  unknown: { label: "Status belum diketahui", family: "neutral" },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-base font-medium break-words text-ink">{children}</dd>
    </div>
  );
}

/**
 * Tagihan: titik fokus halaman. Angka 32px tabular tinta (bukan merah/hijau: warna hanya di tag status),
 * tag status di bawahnya, rincian sesudahnya.
 */
export function BillCard({ bill, customer }: { bill: PublicBill; customer: PublicBillingData["customer"] }) {
  const headingId = useId();
  const owes = bill.amountDue > 0;
  return (
    <section aria-labelledby={headingId} className="rounded-sheet border border-outline bg-surface p-4 sm:p-5">
      <h2 id={headingId} className="text-base font-semibold text-ink">
        {bill.isolated ? "Layanan sedang diisolir" : "Tagihan internet"}
      </h2>
      {bill.state === "fasum" ? (
        <StatusTag meta={BILL_STATE.fasum} size="md" className="mt-3" />
      ) : (
        <div className="mt-3">
          <p className="text-sm text-ink-muted">{owes ? "Yang harus dibayar" : "Tagihan berikutnya"}</p>
          <p className="text-display text-ink tabular-nums">{formatRupiah(owes ? bill.amountDue : bill.price)}</p>
          <StatusTag meta={BILL_STATE[bill.state]} size="md" className="mt-2" />
          {!owes && <p className="mt-2 text-sm text-ink-muted">Belum ada tagihan yang harus dibayar sekarang.</p>}
        </div>
      )}
      <dl className="mt-4 divide-y divide-outline border-t border-outline">
        {customer && <Row label="Nama">{customer.name}</Row>}
        {customer && (
          <Row label="ID pelanggan">
            <CustomerIdChip code={customer.code} />
          </Row>
        )}
        <Row label="Paket">{bill.packageName}</Row>
        {bill.dueDate && <Row label="Jatuh tempo">{formatDateId(bill.dueDate)}</Row>}
        {bill.daysOverdue > 0 && <Row label="Terlambat">{bill.daysOverdue} hari</Row>}
        {bill.state === "due_soon" && <Row label="Sisa waktu">{bill.daysLeft} hari</Row>}
      </dl>
    </section>
  );
}

/**
 * Tombol salin. Teks terlihat "Salin" ada di awal nama aksesibel (WCAG 2.5.3); nama lengkapnya menyebut apa
 * yang disalin. Setelah berhasil, teks dan nama berubah menjadi "Tersalin" selama 1,5 detik.
 */
export function CopyButton({
  value,
  label = "Salin",
  name,
  compact,
  className,
}: {
  value: string;
  /** Teks terlihat. */
  label?: string;
  /** Nama aksesibel lengkap, harus diawali `label`; bawaan sama dengan `label`. */
  name?: string;
  /** 44px di pointer halus (di dalam baris rincian), tetap 48px di layar sentuh. */
  compact?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Tersalin" : (name ?? label)}
      className={buttonClass("outline", "sm", cn("shrink-0 gap-1.5 px-3", compact ? "h-11 pointer-coarse:h-12" : TOUCH, className))}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value.replace(/\s/g, ""))
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => setCopied(false));
      }}
    >
      {copied ? <Check className="size-4 text-success" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      {copied ? "Tersalin" : label}
    </button>
  );
}

/**
 * ID pelanggan sebagai chip huruf mono (suara motif "jalur serat" di sisi pelanggan): 0/O dan 1/l jelas beda.
 * ID lama tidak pernah dipecah menjadi kelompok angka.
 */
export function CustomerIdChip({ code, copy = true }: { code: string; copy?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      <span className="rounded-chip bg-surface-sunken px-2 py-1 font-mono text-base font-semibold tracking-normal text-ink">{code}</span>
      {copy && <CopyButton value={code} name={`Salin ID ${code}`} compact />}
    </span>
  );
}

function AccountRow({ title, number, holder }: { title: string; number: string; holder: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium text-ink">{title}</p>
        <p className="font-mono text-lg break-all text-ink">{number}</p>
        {/* Nama pemilik rekening dibungkus (bukan dipotong): pelanggan perlu membaca nama lengkapnya */}
        <p className="text-sm break-words text-ink-muted">a.n. {holder}</p>
      </div>
      <CopyButton value={number} name={`Salin nomor ${title} ${number}`} />
    </li>
  );
}

export function PaymentCard({ payment }: { payment: PaymentInstructions }) {
  const empty = !payment.bankAccounts.length && !payment.ewallets.length;
  return (
    <Panel title="Cara pembayaran">
      {empty ? (
        <p className="text-base text-ink">Hubungi admin untuk informasi rekening pembayaran.</p>
      ) : (
        <ul className="divide-y divide-outline border-y border-outline">
          {payment.bankAccounts.map((a, i) => (
            <AccountRow key={`b${i}`} title={a.bank} number={a.number} holder={a.holder} />
          ))}
          {payment.ewallets.map((a, i) => (
            <AccountRow key={`e${i}`} title={a.name} number={a.number} holder={a.holder} />
          ))}
        </ul>
      )}
      {payment.note && <p className="mt-3 rounded-control bg-surface-raised px-3 py-2 text-sm whitespace-pre-line text-ink">{payment.note}</p>}
    </Panel>
  );
}

/** Tombol "Bayar online" (QRIS / VA) ke portal pelanggan; hanya tampil bila gateway & portal aktif (null di :8082, D18). */
export function OnlinePayButton({ url }: { url: string | null }) {
  if (!url || !url.startsWith("/")) return null;
  return (
    <a href={url} className={buttonClass("primary", "md", cn("w-full", TOUCH_WRAP))}>
      <QrCode className="size-5 shrink-0" aria-hidden /> Bayar online (QRIS / virtual account)
    </a>
  );
}

/** WhatsApp admin: pil outline (bukan putih di atas hijau, 3,30:1). Tautan luar wa.me. */
export function WhatsappButton({ url, label = "Konfirmasi pembayaran via WhatsApp" }: { url: string | null; label?: string }) {
  if (!url) return null;
  return (
    <a href={url} rel="noopener noreferrer" className={buttonClass("outline", "md", cn("w-full", TOUCH_WRAP))}>
      <MessageCircle className="size-5 shrink-0" aria-hidden /> {label}
    </a>
  );
}

const NOTICE: Record<"success" | "warning" | "info", { box: string; glyph: "dot" | "triangle" | "square"; mark: string }> = {
  success: { box: "bg-success-tint", glyph: "dot", mark: "text-success" },
  warning: { box: "bg-warning-tint", glyph: "triangle", mark: "text-warning-ink" },
  info: { box: "bg-surface-sunken", glyph: "square", mark: "text-mark-neutral" },
};

/**
 * Pemberitahuan sopan (role=status): berhasil, peringatan isian, atau info fitur. Teks tinta di atas tint;
 * arti dibawa teks dan bentuk glyph, bukan warna saja.
 */
export function Notice({ tone, children, live = true }: { tone: keyof typeof NOTICE; children: ReactNode; live?: boolean }) {
  const t = NOTICE[tone];
  return (
    <p role={live ? "status" : undefined} className={cn("flex items-start gap-2 rounded-control px-3 py-2 text-base text-ink", t.box)}>
      <StatusGlyph shape={t.glyph} className={cn("mt-1.5", t.mark)} />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Pesan galat formulir: satu role=alert berisi teks pesan saja (spec 06 mencocokkan teksnya persis). */
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-control bg-danger-tint px-3 py-2 text-base text-danger-strong">
      {children}
    </p>
  );
}
