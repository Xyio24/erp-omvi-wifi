import { formatDateId, formatRupiah } from "@omvi/core/public";
import { Check, Copy, MessageCircle, QrCode, Wifi } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "../components/ui";
import type { PaymentInstructions, PublicBill, PublicBillingData } from "./client";

/** Kerangka halaman publik: ramah layar kecil, tanpa menu aplikasi. */
export function PublicLayout({ companyName, title, children }: { companyName: string; title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} - ${companyName}`;
  }, [title, companyName]);
  return (
    <div className="min-h-full bg-slate-50">
      <header className="bg-gradient-to-br from-brand-900 via-brand-800 to-slate-900 px-4 py-6 text-white">
        <div className="mx-auto flex max-w-lg items-center gap-3">
          <Wifi className="size-8 shrink-0 text-brand-200" aria-hidden />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold leading-tight">{companyName}</p>
            <p className="text-sm text-brand-200">{title}</p>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-lg space-y-4 px-4 py-5">{children}</main>
      <footer className="mx-auto max-w-lg px-4 pb-8 text-center text-xs text-slate-400">{companyName}</footer>
    </div>
  );
}

const STATE_BADGE: Record<PublicBill["state"], { tone: "green" | "amber" | "red" | "slate" | "blue"; label: string }> = {
  paid: { tone: "green", label: "Lunas / aktif" },
  due_soon: { tone: "amber", label: "Segera jatuh tempo" },
  overdue: { tone: "red", label: "Belum dibayar" },
  fasum: { tone: "blue", label: "Layanan fasilitas umum" },
  unknown: { tone: "slate", label: "Status belum diketahui" },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-900">{children}</dd>
    </div>
  );
}

export function BillCard({ bill, customer }: { bill: PublicBill; customer: PublicBillingData["customer"] }) {
  const badge = STATE_BADGE[bill.state];
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{bill.isolated ? "Layanan sedang diisolir" : "Tagihan internet"}</h2>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <dl className="mt-3 divide-y divide-slate-100">
        {customer && <Row label="Nama">{customer.name}</Row>}
        {customer && <Row label="ID pelanggan">{customer.code}</Row>}
        <Row label="Paket">{bill.packageName}</Row>
        {bill.dueDate && <Row label="Jatuh tempo">{formatDateId(bill.dueDate)}</Row>}
        {bill.daysOverdue > 0 && <Row label="Terlambat">{bill.daysOverdue} hari</Row>}
        {bill.state === "due_soon" && <Row label="Sisa waktu">{bill.daysLeft} hari</Row>}
      </dl>
      {bill.state !== "fasum" && (
        <div className={`mt-3 rounded-lg px-4 py-3 text-center ${bill.amountDue > 0 ? "bg-red-50" : "bg-green-50"}`}>
          <p className="text-xs text-slate-600">{bill.amountDue > 0 ? "Yang harus dibayar" : "Tagihan berikutnya"}</p>
          <p className={`text-2xl font-bold ${bill.amountDue > 0 ? "text-red-700" : "text-green-700"}`}>
            {formatRupiah(bill.amountDue > 0 ? bill.amountDue : bill.price)}
          </p>
          {bill.amountDue === 0 && <p className="text-xs text-slate-500">Belum ada tagihan yang harus dibayar sekarang.</p>}
        </div>
      )}
    </section>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Salin ${value}`}
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
      onClick={() => {
        void navigator.clipboard?.writeText(value.replace(/\s/g, "")).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-3.5 text-green-600" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {copied ? "Tersalin" : "Salin"}
    </button>
  );
}

export function PaymentCard({ payment }: { payment: PaymentInstructions }) {
  const empty = !payment.bankAccounts.length && !payment.ewallets.length;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <h2 className="text-sm font-semibold text-slate-900">Cara pembayaran</h2>
      {empty ? (
        <p className="mt-2 text-sm text-slate-600">Hubungi admin untuk informasi rekening pembayaran.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {payment.bankAccounts.map((a, i) => (
            <li key={`b${i}`} className="flex items-center justify-between gap-2 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-slate-900">{a.bank}</p>
                <p className="font-mono text-base text-slate-800">{a.number}</p>
                <p className="truncate text-xs text-slate-500">a.n. {a.holder}</p>
              </div>
              <CopyButton value={a.number} />
            </li>
          ))}
          {payment.ewallets.map((a, i) => (
            <li key={`e${i}`} className="flex items-center justify-between gap-2 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-slate-900">{a.name}</p>
                <p className="font-mono text-base text-slate-800">{a.number}</p>
                <p className="truncate text-xs text-slate-500">a.n. {a.holder}</p>
              </div>
              <CopyButton value={a.number} />
            </li>
          ))}
        </ul>
      )}
      {payment.note && <p className="mt-2 whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">{payment.note}</p>}
    </section>
  );
}

/** Tombol "Bayar online" (QRIS / VA) ke portal pelanggan; hanya tampil bila gateway & portal aktif. */
export function OnlinePayButton({ url }: { url: string | null }) {
  if (!url || !url.startsWith("/")) return null;
  return (
    <a
      href={url}
      className="flex h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
    >
      <QrCode className="size-5" aria-hidden /> Bayar online (QRIS / virtual account)
    </a>
  );
}

export function WhatsappButton({ url, label = "Konfirmasi pembayaran via WhatsApp" }: { url: string | null; label?: string }) {
  if (!url) return null;
  return (
    <a
      href={url}
      rel="noopener noreferrer"
      className="flex h-11 items-center justify-center gap-2 rounded-lg bg-green-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-green-700"
    >
      <MessageCircle className="size-5" aria-hidden /> {label}
    </a>
  );
}
