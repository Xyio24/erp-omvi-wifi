/**
 * Halaman-halaman portal pelanggan (selain beranda dan masuk). Setiap halaman memanggil PortalPage sekali:
 * judul tab sendiri, satu h1, menu portal. Setiap muatan data punya status memuat, kosong, dan galat dengan
 * "Coba lagi"; kontrol 48px dengan teks 16px (Q1a).
 */
import {
  PORTAL_TICKET_CATEGORIES,
  PORTAL_TICKET_LIMITS,
  TICKET_CATEGORY_LABELS,
  formatDateId,
  formatDateTimeId,
  formatRupiah,
  portalWifiProblems,
  terbilangRupiah,
  type TicketCategory,
} from "@omvi/core/public";
import { ArrowLeft, ExternalLink, Eye, EyeOff, FileText, LifeBuoy, LogOut, MessageSquare, Printer, QrCode as QrCodeIcon, Send, Wifi } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { PrintPage } from "../components/print/print-page";
import { receiptPageCss } from "../components/print/page-css";
import { ReceiptA5Document, type ReceiptA5Data } from "../components/print/receipt-document";
import { Button, buttonClass } from "../components/ui/button";
import { Field, Input, Select, Textarea } from "../components/ui/form";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/states";
import { StatusTag } from "../components/ui/status-tag";
import { useConfirm } from "../components/ui/confirm-dialog";
import { useBrand } from "../lib/brand";
import { cn } from "../lib/cn";
import { TICKET_STATUS, type StatusMeta } from "../lib/status";
import { CopyButton, FormAlert, Notice, Panel, PaymentCard, TOUCH, TOUCH_WRAP, WhatsappButton } from "../public/components";
import { portalApi, type GatewayCheckout, type PortalHome, type PortalReceipt, type PortalWifiRun } from "./client";
import { LOGIN_PATH, errorText, linkProps, navigate, useLoad } from "./hooks";
import { PortalPage } from "./layout";

const dateTime = (iso: string) => formatDateTimeId(new Date(iso));

/** Gambar QR dimuat terpisah (hanya sesudah pembayaran QRIS dibuat), supaya paket portal tetap kecil. */
const QrCode = lazy(() =>
  import("../routes/online-payments/qr-code")
    .then((m) => ({ default: m.QrCode }))
    .catch(() => ({ default: QrUnavailable })),
);

function QrUnavailable() {
  return <p className="text-base text-ink">Gambar QR tidak dapat dimuat. Salin kode QRIS lalu tempel di aplikasi pembayaran.</p>;
}

/** Tautan kembali 48px (ikon panah, bukan karakter "←"). */
function BackLink({ to, children }: { to: string; children: string }) {
  return (
    <a {...linkProps(to)} className="inline-flex min-h-12 items-center gap-2 rounded-chip text-base font-medium text-primary-ink underline-offset-4 hover:underline">
      <ArrowLeft className="size-5" aria-hidden /> {children}
    </a>
  );
}

// ---------------------------------------------------------------------------
// Cara bayar + bayar online
// ---------------------------------------------------------------------------
export function PayPage({ home }: { home: PortalHome }) {
  const payable = home.services.filter((s) => !s.isFasum);
  const online = home.gateway.enabled && payable.length > 0;
  return (
    <PortalPage
      title="Bayar tagihan"
      intro={online ? "Bayar online dengan QRIS atau virtual account, atau transfer ke rekening di bawah." : "Transfer ke salah satu rekening di bawah, lalu konfirmasi lewat WhatsApp."}
    >
      {online && <OnlinePay home={home} />}
      <PaymentCard payment={home.payment} />
      <WhatsappButton url={home.whatsappUrl} />
    </PortalPage>
  );
}

function OnlinePay({ home }: { home: PortalHome }) {
  const payable = home.services.filter((s) => !s.isFasum);
  const { channels, banks } = home.gateway;
  const [subscriptionId, setSubscriptionId] = useState(payable[0]?.id ?? "");
  const [periods, setPeriods] = useState(1);
  const [channel, setChannel] = useState<"qris" | "va">(channels.includes("qris") ? "qris" : "va");
  const [bankCode, setBankCode] = useState(banks[0]?.code ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GatewayCheckout | null>(null);
  const service = payable.find((s) => s.id === subscriptionId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      setResult(await portalApi.checkout({ subscriptionId, periods, channel, ...(channel === "va" ? { bankCode } : {}) }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Bayar online">
      <form onSubmit={submit} className="space-y-4">
        {payable.length > 1 && (
          <Field label="Layanan">
            {(id) => (
              <Select id={id} className={TOUCH} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                {payable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.packageName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="grid gap-4 min-[400px]:grid-cols-2">
          <Field label="Jumlah bulan">
            {(id) => (
              <Select id={id} className={TOUCH} value={periods} onChange={(e) => setPeriods(Number(e.target.value))}>
                {[1, 2, 3, 6, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} bulan
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Metode">
            {(id) => (
              <Select id={id} className={TOUCH} value={channel} onChange={(e) => setChannel(e.target.value as "qris" | "va")}>
                {channels.includes("qris") && <option value="qris">QRIS</option>}
                {channels.includes("va") && <option value="va">Virtual account</option>}
              </Select>
            )}
          </Field>
        </div>
        {channel === "va" && (
          <Field label="Bank">
            {(id) => (
              <Select id={id} className={TOUCH} value={bankCode} onChange={(e) => setBankCode(e.target.value)}>
                {banks.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {service && <p className="text-sm text-ink-muted">Harga paket per bulan {formatRupiah(service.bill.price)}. Nominal akhir ditentukan saat pembayaran dibuat.</p>}
        {error && <FormAlert>{error}</FormAlert>}
        <Button type="submit" className={cn("w-full", TOUCH)} loading={busy} disabled={!subscriptionId || (channel === "va" && !bankCode)}>
          <QrCodeIcon className="size-5" aria-hidden /> Buat pembayaran
        </Button>
      </form>
      {result && <CheckoutResult r={result} />}
    </Panel>
  );
}

function CheckoutResult({ r }: { r: GatewayCheckout }) {
  const safePayUrl = r.payUrl && /^https:\/\//i.test(r.payUrl) ? r.payUrl : null;
  return (
    <div className="mt-4 space-y-3 rounded-control bg-primary-subtle p-4">
      <p className="text-lg font-semibold text-ink tabular-nums">Total {formatRupiah(r.amount)}</p>
      <p className="text-sm text-ink-soft">Bayar sebelum {dateTime(r.expiresAt)}. Layanan diperpanjang otomatis setelah pembayaran diterima.</p>
      {r.vaNumber && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 font-mono text-lg break-all text-ink">
            {r.bankCode ? `${r.bankCode} ` : ""}
            {r.vaNumber}
          </p>
          <CopyButton value={r.vaNumber} name={`Salin nomor virtual account ${r.vaNumber}`} />
        </div>
      )}
      {r.qrString && (
        <div className="space-y-3">
          <Suspense fallback={<LoadingState label="Menyiapkan kode QR…" className="py-6" />}>
            <div className="flex justify-center">
              <QrCode text={r.qrString} size={224} />
            </div>
          </Suspense>
          <p className="text-sm text-ink-soft">Pindai dengan aplikasi bank atau dompet digital, atau salin kodenya.</p>
          <CopyButton value={r.qrString} label="Salin kode QRIS" className="w-full" />
        </div>
      )}
      {safePayUrl && (
        <a href={safePayUrl} rel="noopener noreferrer" className="inline-flex min-h-12 items-center gap-2 text-base font-medium text-primary-ink underline">
          <ExternalLink className="size-5" aria-hidden /> Buka halaman pembayaran
        </a>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Riwayat pembayaran + kuitansi
// ---------------------------------------------------------------------------
export function PaymentsPage() {
  const list = useLoad(() => portalApi.payments(), []);
  return (
    <PortalPage title="Riwayat pembayaran">
      {list.error ? (
        <ErrorState title="Riwayat tidak dapat dimuat" error={new Error(list.error)} onRetry={list.reload} />
      ) : list.loading || !list.data ? (
        <LoadingState label="Memuat riwayat pembayaran…" />
      ) : !list.data.items.length ? (
        <EmptyState icon={<FileText className="size-8" />} title="Belum ada pembayaran">
          Pembayaran Anda akan muncul di sini setelah dicatat.
        </EmptyState>
      ) : (
        <Panel>
          <ul className="-my-3 divide-y divide-outline">
            {list.data.items.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-lg font-semibold text-ink tabular-nums">{formatRupiah(p.amount)}</p>
                  <p className="text-sm text-ink-muted">
                    {dateTime(p.paidAt)} · {p.methodLabel}
                  </p>
                  <p className="text-sm text-ink-muted">
                    {p.packageName ?? "Layanan"} · {p.periods} bulan{p.periodEnd ? ` · s/d ${formatDateId(p.periodEnd)}` : ""}
                  </p>
                </div>
                <a {...linkProps(`/portal/kuitansi/${p.id}`)} aria-label={`Kuitansi ${p.code}`} className={buttonClass("outline", "sm", cn("px-4", TOUCH))}>
                  <FileText className="size-4" aria-hidden /> Kuitansi
                </a>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </PortalPage>
  );
}

/** Kuitansi portal: dokumen A5 yang sama dengan kuitansi kasir (logo, label abu tua mark-neutral, tanpa isian latar). */
export function portalReceiptData(p: PortalReceipt, logoUrl: string | null): ReceiptA5Data {
  return {
    code: p.code,
    paidAtText: dateTime(p.paidAt),
    company: { name: p.company.name, phone: p.company.phone, logoUrl },
    rows: [
      ["ID pelanggan", p.customerCode],
      ["Nama", p.customerName],
      ["Paket", `${p.packageName ?? "-"}${p.speedMbps ? ` (${p.speedMbps} Mbps)` : ""}`],
      ["Jumlah periode", `${p.periods} bulan`],
      ["Jatuh tempo sebelumnya", p.periodStart ? formatDateId(p.periodStart) : "-"],
      ["Jatuh tempo baru", p.periodEnd ? formatDateId(p.periodEnd) : "-"],
      ["Metode bayar", p.methodLabel],
    ],
    amount: p.amount,
    terbilang: terbilangRupiah(p.amount),
    thanks: "Terima kasih atas pembayaran Anda. Simpan kuitansi ini sebagai bukti pembayaran.",
  };
}

export function ReceiptPage({ id }: { id: string }) {
  const r = useLoad(() => portalApi.receipt(id), [id]);
  const brand = useBrand();
  useEffect(() => {
    document.title = r.data ? `Kuitansi ${r.data.code}` : "Kuitansi";
  }, [r.data]);

  const toolbar = (
    <>
      <a {...linkProps("/portal/pembayaran")} className={buttonClass("outline", "sm", cn("px-4", TOUCH))}>
        <ArrowLeft className="size-4" aria-hidden /> Kembali
      </a>
      {r.data && (
        <Button className={cn("ml-auto", TOUCH)} onClick={() => window.print()}>
          <Printer className="size-5" aria-hidden /> Cetak atau simpan PDF
        </Button>
      )}
    </>
  );

  return (
    <PrintPage pageCss={receiptPageCss("a5")} toolbar={toolbar} paperClassName={r.data ? "w-[148mm] max-w-full" : undefined}>
      {r.error ? (
        <div className="mx-auto max-w-lg space-y-3 px-4">
          <h1 className="text-2xl font-semibold text-ink">Kuitansi</h1>
          <ErrorState title="Kuitansi tidak dapat dimuat" error={new Error(r.error)} onRetry={r.reload} />
        </div>
      ) : r.loading || !r.data ? (
        <div className="mx-auto max-w-lg px-4">
          <h1 className="text-2xl font-semibold text-ink">Kuitansi</h1>
          <LoadingState label="Memuat kuitansi…" />
        </div>
      ) : (
        <ReceiptA5Document d={portalReceiptData(r.data, brand?.logoUrl ?? null)} />
      )}
    </PrintPage>
  );
}

// ---------------------------------------------------------------------------
// Lapor gangguan
// ---------------------------------------------------------------------------
function FeatureOff({ title, what, home }: { title: string; what: string; home: PortalHome }) {
  return (
    <PortalPage title={title}>
      <Notice tone="info" live={false}>
        {what} lewat portal sedang tidak tersedia. Silakan hubungi admin.
      </Notice>
      <WhatsappButton url={home.whatsappUrl} label="Hubungi admin lewat WhatsApp" />
    </PortalPage>
  );
}

export function TicketsPage({ home, ticketId }: { home: PortalHome; ticketId: string | null }) {
  if (!home.features.ticket) return <FeatureOff title="Lapor gangguan" what="Lapor gangguan" home={home} />;
  return ticketId ? <TicketDetail id={ticketId} /> : <TicketList home={home} />;
}

function TicketList({ home }: { home: PortalHome }) {
  const list = useLoad(() => portalApi.tickets(), []);
  const services = home.services;
  const [subscriptionId, setSubscriptionId] = useState(services[0]?.id ?? "");
  const [category, setCategory] = useState<TicketCategory>("internet_mati");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const r = await portalApi.report({ subscriptionId, category, description: description.trim() });
      setDescription("");
      setNotice(r.deduped ? "Laporan Anda sudah kami tambahkan ke laporan sebelumnya yang sedang ditangani." : "Laporan diterima. Tim kami akan segera menanganinya.");
      list.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PortalPage title="Lapor gangguan" intro="Ceritakan masalahnya, tim kami akan menghubungi Anda lewat WhatsApp.">
      <Panel title="Laporan baru">
        <form onSubmit={submit} className="space-y-4">
          {services.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} className={TOUCH} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.packageName}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Jenis masalah">
            {(id) => (
              <Select id={id} className={TOUCH} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
                {PORTAL_TICKET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {TICKET_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Ceritakan masalahnya" hint={`Minimal ${PORTAL_TICKET_LIMITS.descriptionMin} karakter. Sebutkan sejak kapan dan lampu ONT yang menyala.`}>
            {(id, describedBy) => (
              <Textarea
                id={id}
                aria-describedby={describedBy}
                rows={4}
                required
                className="text-base"
                maxLength={PORTAL_TICKET_LIMITS.descriptionMax}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          {notice && <Notice tone="success">{notice}</Notice>}
          <Button type="submit" className={cn("w-full", TOUCH)} loading={busy} disabled={!subscriptionId || description.trim().length < PORTAL_TICKET_LIMITS.descriptionMin}>
            <LifeBuoy className="size-5" aria-hidden /> Kirim laporan
          </Button>
        </form>
      </Panel>

      <Panel title="Laporan saya">
        {list.error ? (
          <ErrorState title="Daftar laporan tidak dapat dimuat" error={new Error(list.error)} onRetry={list.reload} />
        ) : list.loading || !list.data ? (
          <LoadingState label="Memuat laporan…" />
        ) : !list.data.items.length ? (
          <p className="text-base text-ink-muted">Belum ada laporan.</p>
        ) : (
          <ul className="-mx-2 divide-y divide-outline">
            {list.data.items.map((t) => (
              <li key={t.id}>
                <a {...linkProps(`/portal/gangguan/${t.id}`)} className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-chip px-2 py-3 hover:bg-surface-raised">
                  <span className="min-w-0">
                    <span className="block text-base font-medium text-ink">{t.categoryLabel}</span>
                    <span className="block text-sm text-ink-muted">
                      {t.code} · {dateTime(t.createdAt)}
                    </span>
                  </span>
                  <StatusTag map={TICKET_STATUS} value={t.status} label={t.statusLabel} />
                </a>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </PortalPage>
  );
}

function TicketDetail({ id }: { id: string }) {
  const t = useLoad(() => portalApi.ticket(id), [id]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await portalApi.comment(id, text.trim());
      setText("");
      t.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!t.data) {
    return (
      <PortalPage title="Detail laporan">
        <BackLink to="/portal/gangguan">Semua laporan</BackLink>
        {t.error ? <ErrorState title="Laporan tidak dapat dimuat" error={new Error(t.error)} onRetry={t.reload} /> : <LoadingState label="Memuat laporan…" />}
      </PortalPage>
    );
  }
  const d = t.data;
  return (
    <PortalPage
      title={`Laporan ${d.code}`}
      heading={d.categoryLabel}
      intro={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {d.code} · {dateTime(d.createdAt)}
          </span>
          <StatusTag map={TICKET_STATUS} value={d.status} label={d.statusLabel} size="md" />
        </span>
      }
    >
      <BackLink to="/portal/gangguan">Semua laporan</BackLink>
      {d.description && (
        <Panel title="Cerita Anda">
          <p className="text-base whitespace-pre-line text-ink">{d.description}</p>
        </Panel>
      )}
      <Panel title="Perkembangan">
        <ol className="space-y-3">
          {d.timeline.map((e) => (
            <li
              key={e.id}
              className={cn(
                "rounded-control px-3 py-2",
                e.by === "customer" ? "ml-6 bg-primary-subtle" : e.by === "staff" ? "mr-6 bg-surface-sunken" : "border border-outline bg-surface",
              )}
            >
              <p className="text-base whitespace-pre-line text-ink">{e.text}</p>
              <p className={cn("mt-0.5 text-xs", e.by === "system" ? "text-ink-muted" : "text-ink-soft")}>
                {e.by === "customer" ? "Anda" : e.by === "staff" ? "Tim kami" : "Status"} · {dateTime(e.at)}
              </p>
            </li>
          ))}
        </ol>
      </Panel>
      {d.active && (
        <Panel title="Tambah keterangan" labelledBy="portal-keterangan-judul">
          <form onSubmit={send} className="space-y-3">
            {/* Nama kolom = judul panel yang terlihat (bukan hanya aria-label) */}
            <Textarea
              rows={3}
              required
              className="text-base"
              maxLength={PORTAL_TICKET_LIMITS.commentMax}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-labelledby="portal-keterangan-judul"
            />
            {error && <FormAlert>{error}</FormAlert>}
            <Button type="submit" className={TOUCH} loading={busy} disabled={!text.trim()}>
              <Send className="size-5" aria-hidden /> Kirim
            </Button>
          </form>
        </Panel>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------------------
// WiFi
// ---------------------------------------------------------------------------
/** Status permintaan ganti WiFi. "Diproses" memakai jam (menunggu), bukan warna saja. */
const WIFI_RUN: Record<PortalWifiRun["state"], StatusMeta> = {
  pending: { label: "Diproses", family: "neutral", glyph: "clock" },
  applied: { label: "Berhasil", family: "success" },
  recorded: { label: "Diterima", family: "neutral" },
  failed: { label: "Gagal", family: "danger" },
};

export function WifiPage({ home }: { home: PortalHome }) {
  if (!home.features.wifi) return <FeatureOff title="Ganti WiFi" what="Ganti WiFi" home={home} />;
  return <WifiForm home={home} />;
}

function WifiForm({ home }: { home: PortalHome }) {
  const runs = useLoad(() => portalApi.wifiRuns(), [], { refreshMs: (d) => (d?.items.some((r) => r.state === "pending") ? 5000 : null) });
  const [subscriptionId, setSubscriptionId] = useState(home.services.find((s) => s.status === "active")?.id ?? home.services[0]?.id ?? "");
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const problems = ssid || password ? portalWifiProblems({ ssid, password }) : [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const run = await portalApi.changeWifi({ subscriptionId, ...(ssid.trim() ? { ssid: ssid.trim() } : {}), ...(password ? { password } : {}) });
      setPassword("");
      setSsid("");
      setNotice(run.label);
      runs.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PortalPage title="Ganti WiFi" intro="Ganti nama atau password WiFi di rumah Anda.">
      <Panel title="Nama dan password WiFi">
        <form onSubmit={submit} className="space-y-4">
          {home.services.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} className={TOUCH} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                  {home.services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.packageName}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Nama WiFi baru (opsional)" hint="Huruf, angka, dan tanda _ . - @ + tanpa spasi, maksimal 32 karakter.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} className={TOUCH} maxLength={32} autoComplete="off" value={ssid} onChange={(e) => setSsid(e.target.value)} />
            )}
          </Field>
          <Field label="Password WiFi baru (opsional)" hint="8 sampai 63 karakter, tanpa spasi.">
            {(id, describedBy) => (
              <div className="flex gap-2">
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  className={TOUCH}
                  type={show ? "text" : "password"}
                  maxLength={63}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-12 pointer-coarse:size-12"
                  aria-label={show ? "Sembunyikan password" : "Tampilkan password"}
                  aria-pressed={show}
                  onClick={() => setShow((v) => !v)}
                >
                  {show ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
                </Button>
              </div>
            )}
          </Field>
          {problems.length > 0 && <Notice tone="warning">{problems[0]}</Notice>}
          {error && <FormAlert>{error}</FormAlert>}
          {notice && <Notice tone="success">{notice}</Notice>}
          <p className="text-sm text-ink-muted">Perangkat yang tersambung ke WiFi lama perlu disambungkan ulang setelah perubahan diterapkan.</p>
          <Button type="submit" className={cn("w-full", TOUCH)} loading={busy} disabled={!subscriptionId || (!ssid.trim() && !password) || problems.length > 0}>
            <Wifi className="size-5" aria-hidden /> Kirim permintaan
          </Button>
        </form>
      </Panel>
      <Panel title="Permintaan terakhir">
        {runs.error ? (
          <ErrorState title="Riwayat permintaan tidak dapat dimuat" error={new Error(runs.error)} onRetry={runs.reload} />
        ) : runs.loading || !runs.data ? (
          <LoadingState label="Memuat permintaan…" />
        ) : !runs.data.items.length ? (
          <p className="text-base text-ink-muted">Belum ada permintaan.</p>
        ) : (
          <>
            <ul className="-my-2 divide-y divide-outline">
              {runs.data.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3">
                  <div className="min-w-0">
                    <p className="text-base break-words text-ink">
                      {r.ssid ? `Nama WiFi: ${r.ssid}` : "Nama WiFi tetap"}
                      {r.passwordChanged ? " · password diganti" : ""}
                    </p>
                    <p className="text-sm text-ink-muted">{dateTime(r.requestedAt)}</p>
                  </div>
                  <StatusTag meta={WIFI_RUN[r.state]} title={r.label} />
                </li>
              ))}
            </ul>
            {runs.data.items[0] && <p className="mt-3 text-sm text-ink-muted">{runs.data.items[0].label}</p>}
          </>
        )}
      </Panel>
    </PortalPage>
  );
}

// ---------------------------------------------------------------------------
// Akun
// ---------------------------------------------------------------------------
export function ProfilePage() {
  const p = useLoad(() => portalApi.profile(), []);
  const { confirm } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function leave(all: boolean) {
    if (all && !(await confirm({ title: "Keluar dari semua perangkat?", message: "Anda perlu masuk lagi di setiap perangkat.", confirmLabel: "Keluar dari semua perangkat", destructive: true }))) return;
    setBusy(true);
    setError(null);
    try {
      await (all ? portalApi.logoutAll() : portalApi.logout());
      navigate(LOGIN_PATH, true);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  const leaveButtons = (
    <div className="flex flex-col gap-3 sm:flex-row print:hidden">
      <Button variant="outline" className={TOUCH} loading={busy} onClick={() => void leave(false)}>
        <LogOut className="size-5" aria-hidden /> Keluar
      </Button>
      <Button variant="outline" className={TOUCH_WRAP} loading={busy} onClick={() => void leave(true)}>
        Keluar dari semua perangkat
      </Button>
    </div>
  );

  if (!p.data) {
    return (
      <PortalPage title="Akun saya">
        {p.error ? <ErrorState title="Profil tidak dapat dimuat" error={new Error(p.error)} onRetry={p.reload} /> : <LoadingState label="Memuat profil…" />}
        {/* Keluar tetap bisa walau profil gagal dimuat */}
        {p.error && leaveButtons}
      </PortalPage>
    );
  }
  const d = p.data;
  const rows: [string, string][] = [
    ["ID pelanggan", d.code],
    ["Nama", d.name],
    ["Alamat", d.address ?? "-"],
    ["Nomor WhatsApp", d.phoneMasked ?? "-"],
  ];
  return (
    <PortalPage title="Akun saya">
      <Panel title="Profil">
        <dl className="-my-2 divide-y divide-outline">
          {rows.map(([k, v]) => (
            <div key={k} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5">
              <dt className="text-sm text-ink-muted">{k}</dt>
              <dd className="min-w-0 text-right text-base font-medium break-words text-ink">{v}</dd>
            </div>
          ))}
          {d.services.map((s) => (
            <div key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5">
              <dt className="text-sm text-ink-muted">Layanan</dt>
              <dd className="min-w-0 text-right text-base font-medium break-words text-ink">
                {s.packageName}
                {s.speedMbps ? ` (${s.speedMbps} Mbps)` : ""} · {s.statusLabel}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 flex items-start gap-2 rounded-control bg-surface-raised px-3 py-2 text-sm text-ink-soft">
          <MessageSquare className="mt-0.5 size-4 shrink-0" aria-hidden />
          Untuk mengubah nama, alamat, atau nomor WhatsApp, hubungi admin. Nomor disamarkan demi keamanan.
        </p>
      </Panel>
      <WhatsappButton url={d.whatsappUrl} label="Hubungi admin lewat WhatsApp" />
      {error && <FormAlert>{error}</FormAlert>}
      {leaveButtons}
    </PortalPage>
  );
}
