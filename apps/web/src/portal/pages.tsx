/** Halaman-halaman portal pelanggan (selain beranda dan masuk). */
import {
  PORTAL_TICKET_CATEGORIES,
  PORTAL_TICKET_LIMITS,
  TICKET_CATEGORY_LABELS,
  formatDateId,
  formatDateTimeId,
  formatRupiah,
  portalWifiProblems,
  type TicketCategory,
} from "@omvi/core/public";
import { Check, Copy, ExternalLink, Eye, EyeOff, FileText, LifeBuoy, LogOut, Printer, QrCode, Send, Wifi } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Badge, Button, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { cn } from "../lib/cn";
import { PaymentCard, WhatsappButton } from "../public/components";
import { portalApi, type GatewayCheckout, type PortalHome, type PortalWifiRun } from "./client";
import { LOGIN_PATH, errorText, linkProps, navigate, useLoad } from "./hooks";

const dateTime = (iso: string) => formatDateTimeId(new Date(iso));

function Section({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-slate-200 bg-white p-4 shadow-xs", className)}>
      {title && <h2 className="mb-2 text-sm font-semibold text-slate-900">{title}</h2>}
      {children}
    </section>
  );
}

function Alert({ tone, children }: { tone: "red" | "green" | "amber"; children: ReactNode }) {
  const cls = { red: "bg-red-50 text-red-700", green: "bg-green-50 text-green-800", amber: "bg-amber-50 text-amber-800" }[tone];
  return (
    <p className={cn("rounded-md px-3 py-2 text-sm", cls)} role={tone === "red" ? "alert" : "status"}>
      {children}
    </p>
  );
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-3.5 text-green-600" aria-hidden /> : <Copy className="size-3.5" aria-hidden />} {copied ? "Tersalin" : label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Cara bayar + bayar online
// ---------------------------------------------------------------------------
export function PayPage({ home }: { home: PortalHome }) {
  const payable = home.services.filter((s) => !s.isFasum);
  return (
    <>
      {home.gateway.enabled && payable.length > 0 && <OnlinePay home={home} />}
      <PaymentCard payment={home.payment} />
      <WhatsappButton url={home.whatsappUrl} />
    </>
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
    <Section title="Bayar online">
      <form onSubmit={submit} className="space-y-3">
        {payable.length > 1 && (
          <Field label="Layanan">
            {(id) => (
              <Select id={id} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                {payable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.packageName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jumlah bulan">
            {(id) => (
              <Select id={id} value={periods} onChange={(e) => setPeriods(Number(e.target.value))}>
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
              <Select id={id} value={channel} onChange={(e) => setChannel(e.target.value as "qris" | "va")}>
                {channels.includes("qris") && <option value="qris">QRIS</option>}
                {channels.includes("va") && <option value="va">Virtual account</option>}
              </Select>
            )}
          </Field>
        </div>
        {channel === "va" && (
          <Field label="Bank">
            {(id) => (
              <Select id={id} value={bankCode} onChange={(e) => setBankCode(e.target.value)}>
                {banks.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {service && <p className="text-xs text-slate-500">Harga paket per bulan {formatRupiah(service.bill.price)}. Nominal akhir ditentukan saat pembayaran dibuat.</p>}
        {error && <Alert tone="red">{error}</Alert>}
        <Button type="submit" className="w-full" loading={busy} disabled={!subscriptionId || (channel === "va" && !bankCode)}>
          <QrCode className="size-4" aria-hidden /> Buat pembayaran
        </Button>
      </form>
      {result && <CheckoutResult r={result} />}
    </Section>
  );
}

function CheckoutResult({ r }: { r: GatewayCheckout }) {
  const safePayUrl = r.payUrl && /^https:\/\//i.test(r.payUrl) ? r.payUrl : null;
  return (
    <div className="mt-4 space-y-2 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm">
      <p className="font-semibold text-slate-900">Total {formatRupiah(r.amount)}</p>
      <p className="text-xs text-slate-600">Bayar sebelum {dateTime(r.expiresAt)}. Layanan diperpanjang otomatis setelah pembayaran diterima.</p>
      {r.vaNumber && (
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-base">
            {r.bankCode ? `${r.bankCode} ` : ""}
            {r.vaNumber}
          </p>
          <CopyValue value={r.vaNumber} label="Salin" />
        </div>
      )}
      {r.qrString && (
        <div className="space-y-1">
          <p className="break-all rounded bg-white px-2 py-1 font-mono text-[11px] text-slate-600">{r.qrString.slice(0, 120)}…</p>
          <CopyValue value={r.qrString} label="Salin kode QRIS" />
        </div>
      )}
      {safePayUrl && (
        <a href={safePayUrl} rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-700 underline">
          <ExternalLink className="size-4" aria-hidden /> Buka halaman pembayaran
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
  if (list.loading) return <LoadingBlock />;
  if (list.error || !list.data) return <ErrorBlock error={new Error(list.error ?? "")} onRetry={list.reload} />;
  if (!list.data.items.length) {
    return (
      <EmptyState icon={<FileText className="size-8" />} title="Belum ada pembayaran">
        Pembayaran Anda akan muncul di sini setelah dicatat.
      </EmptyState>
    );
  }
  return (
    <Section title="Riwayat pembayaran">
      <ul className="divide-y divide-slate-100">
        {list.data.items.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0 text-sm">
              <p className="font-semibold text-slate-900">{formatRupiah(p.amount)}</p>
              <p className="text-xs text-slate-500">
                {dateTime(p.paidAt)} · {p.methodLabel}
              </p>
              <p className="text-xs text-slate-500">
                {p.packageName ?? "Layanan"} · {p.periods} bulan{p.periodEnd ? ` · s/d ${formatDateId(p.periodEnd)}` : ""}
              </p>
            </div>
            <a
              {...linkProps(`/portal/kuitansi/${p.id}`)}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <FileText className="size-3.5" aria-hidden /> Kuitansi
            </a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function ReceiptPage({ id }: { id: string }) {
  const r = useLoad(() => portalApi.receipt(id), [id]);
  useEffect(() => {
    if (r.data) document.title = `Kuitansi ${r.data.code}`;
  }, [r.data]);
  if (r.loading) {
    return (
      <div className="p-6">
        <LoadingBlock />
      </div>
    );
  }
  if (r.error || !r.data) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-6">
        <Alert tone="red">{r.error ?? "Kuitansi tidak ditemukan"}</Alert>
        <Button variant="outline" onClick={() => navigate("/portal/pembayaran")}>
          Kembali
        </Button>
      </div>
    );
  }
  const p = r.data;
  const rows: [string, string][] = [
    ["ID pelanggan", p.customerCode],
    ["Nama", p.customerName],
    ["Paket", `${p.packageName ?? "-"}${p.speedMbps ? ` (${p.speedMbps} Mbps)` : ""}`],
    ["Jumlah periode", `${p.periods} bulan`],
    ["Jatuh tempo sebelumnya", p.periodStart ? formatDateId(p.periodStart) : "-"],
    ["Jatuh tempo baru", p.periodEnd ? formatDateId(p.periodEnd) : "-"],
    ["Metode bayar", p.methodLabel],
  ];
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <style>{"@page { size: A5 portrait; margin: 10mm; }"}</style>
      <div className="mx-auto flex max-w-xl items-center gap-2 px-4 py-3 print:hidden">
        <Button variant="outline" size="sm" onClick={() => navigate("/portal/pembayaran")}>
          Kembali
        </Button>
        <Button size="sm" className="ml-auto" onClick={() => window.print()}>
          <Printer className="size-4" aria-hidden /> Cetak / simpan PDF
        </Button>
      </div>
      <article className="mx-auto w-[148mm] max-w-full bg-white p-6 text-[13px] leading-snug text-slate-900 shadow-sm print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b-2 border-slate-800 pb-3">
          <div>
            <h1 className="text-lg font-bold">{p.company.name}</h1>
            {p.company.phone && <p className="text-xs text-slate-600">Telp/WA {p.company.phone}</p>}
          </div>
          <div className="text-right">
            <p className="text-base font-bold tracking-wide">KUITANSI</p>
            <p className="font-mono text-xs">{p.code}</p>
            <p className="text-xs text-slate-600">{dateTime(p.paidAt)}</p>
          </div>
        </header>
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
        </div>
        <p className="mt-6 text-xs text-slate-600">Terima kasih atas pembayaran Anda. Simpan kuitansi ini sebagai bukti pembayaran.</p>
      </article>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lapor gangguan
// ---------------------------------------------------------------------------
const STATUS_TONE: Record<string, "green" | "amber" | "blue" | "slate"> = {
  open: "amber",
  in_progress: "blue",
  waiting_customer: "amber",
  resolved: "green",
  closed: "slate",
  cancelled: "slate",
};

export function TicketsPage({ home, ticketId }: { home: PortalHome; ticketId: string | null }) {
  if (!home.features.ticket) return <Alert tone="amber">Lapor gangguan lewat portal sedang tidak tersedia. Silakan hubungi admin.</Alert>;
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
    <>
      <Section title="Lapor gangguan">
        <form onSubmit={submit} className="space-y-3">
          {services.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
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
              <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
                {PORTAL_TICKET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {TICKET_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Ceritakan masalahnya" hint={`Minimal ${PORTAL_TICKET_LIMITS.descriptionMin} karakter. Sebutkan sejak kapan dan lampu ONT yang menyala.`}>
            {(id) => <Textarea id={id} rows={4} required maxLength={PORTAL_TICKET_LIMITS.descriptionMax} value={description} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
          {error && <Alert tone="red">{error}</Alert>}
          {notice && <Alert tone="green">{notice}</Alert>}
          <Button type="submit" className="w-full" loading={busy} disabled={!subscriptionId || description.trim().length < PORTAL_TICKET_LIMITS.descriptionMin}>
            <LifeBuoy className="size-4" aria-hidden /> Kirim laporan
          </Button>
        </form>
      </Section>

      <Section title="Laporan saya">
        {list.loading ? (
          <LoadingBlock />
        ) : list.error || !list.data ? (
          <ErrorBlock error={new Error(list.error ?? "")} onRetry={list.reload} />
        ) : !list.data.items.length ? (
          <p className="text-sm text-slate-500">Belum ada laporan.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.items.map((t) => (
              <li key={t.id}>
                <a {...linkProps(`/portal/gangguan/${t.id}`)} className="flex items-center justify-between gap-3 py-3 hover:bg-slate-50">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-slate-900">{t.categoryLabel}</p>
                    <p className="text-xs text-slate-500">
                      {t.code} · {dateTime(t.createdAt)}
                    </p>
                  </div>
                  <Badge tone={STATUS_TONE[t.status] ?? "slate"}>{t.statusLabel}</Badge>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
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

  if (t.loading) return <LoadingBlock />;
  if (t.error || !t.data) {
    return (
      <>
        <Alert tone="red">{t.error ?? "Laporan tidak ditemukan"}</Alert>
        <a {...linkProps("/portal/gangguan")} className="text-sm font-medium text-brand-700 underline">
          Kembali ke daftar laporan
        </a>
      </>
    );
  }
  const d = t.data;
  return (
    <>
      <a {...linkProps("/portal/gangguan")} className="text-sm text-slate-500 hover:text-slate-800">
        ← Semua laporan
      </a>
      <Section>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{d.categoryLabel}</h2>
            <p className="text-xs text-slate-500">
              {d.code} · {dateTime(d.createdAt)}
            </p>
          </div>
          <Badge tone={STATUS_TONE[d.status] ?? "slate"}>{d.statusLabel}</Badge>
        </div>
        {d.description && <p className="mt-3 whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">{d.description}</p>}
      </Section>
      <Section title="Perkembangan">
        <ol className="space-y-3">
          {d.timeline.map((e) => (
            <li
              key={e.id}
              className={cn("rounded-lg px-3 py-2 text-sm", e.by === "customer" ? "ml-6 bg-brand-50" : e.by === "staff" ? "mr-6 bg-slate-100" : "bg-white ring-1 ring-slate-200")}
            >
              <p className="whitespace-pre-line text-slate-800">{e.text}</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {e.by === "customer" ? "Anda" : e.by === "staff" ? "Tim kami" : "Status"} · {dateTime(e.at)}
              </p>
            </li>
          ))}
        </ol>
      </Section>
      {d.active && (
        <Section title="Tambah keterangan">
          <form onSubmit={send} className="space-y-2">
            <Textarea rows={3} required maxLength={PORTAL_TICKET_LIMITS.commentMax} value={text} onChange={(e) => setText(e.target.value)} aria-label="Keterangan tambahan" />
            {error && <Alert tone="red">{error}</Alert>}
            <Button type="submit" loading={busy} disabled={!text.trim()}>
              <Send className="size-4" aria-hidden /> Kirim
            </Button>
          </form>
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// WiFi
// ---------------------------------------------------------------------------
const WIFI_TONE: Record<PortalWifiRun["state"], "amber" | "green" | "blue" | "red"> = { pending: "amber", applied: "green", recorded: "blue", failed: "red" };
const WIFI_SHORT: Record<PortalWifiRun["state"], string> = { pending: "Diproses", applied: "Berhasil", recorded: "Diterima", failed: "Gagal" };

export function WifiPage({ home }: { home: PortalHome }) {
  const runs = useLoad(() => portalApi.wifiRuns(), [], { refreshMs: (d) => (d?.items.some((r) => r.state === "pending") ? 5000 : null) });
  const [subscriptionId, setSubscriptionId] = useState(home.services.find((s) => s.status === "active")?.id ?? home.services[0]?.id ?? "");
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!home.features.wifi) return <Alert tone="amber">Ganti WiFi lewat portal sedang tidak tersedia. Silakan hubungi admin.</Alert>;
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
    <>
      <Section title="Ganti nama / password WiFi">
        <form onSubmit={submit} className="space-y-3">
          {home.services.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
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
            {(id) => <Input id={id} maxLength={32} autoComplete="off" value={ssid} onChange={(e) => setSsid(e.target.value)} />}
          </Field>
          <Field label="Password WiFi baru (opsional)" hint="8 sampai 63 karakter, tanpa spasi.">
            {(id) => (
              <div className="flex gap-2">
                <Input id={id} type={show ? "text" : "password"} maxLength={63} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <Button type="button" variant="outline" size="icon" aria-label={show ? "Sembunyikan password" : "Tampilkan password"} onClick={() => setShow((v) => !v)}>
                  {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
              </div>
            )}
          </Field>
          {problems.length > 0 && <Alert tone="amber">{problems[0]}</Alert>}
          {error && <Alert tone="red">{error}</Alert>}
          {notice && <Alert tone="green">{notice}</Alert>}
          <p className="text-xs text-slate-500">Perangkat yang tersambung ke WiFi lama perlu disambungkan ulang setelah perubahan diterapkan.</p>
          <Button type="submit" className="w-full" loading={busy} disabled={!subscriptionId || (!ssid.trim() && !password) || problems.length > 0}>
            <Wifi className="size-4" aria-hidden /> Kirim permintaan
          </Button>
        </form>
      </Section>
      <Section title="Permintaan terakhir">
        {runs.loading ? (
          <LoadingBlock />
        ) : !runs.data?.items.length ? (
          <p className="text-sm text-slate-500">Belum ada permintaan.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {runs.data.items.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="text-slate-800">
                    {r.ssid ? `Nama WiFi: ${r.ssid}` : "Nama WiFi tetap"}
                    {r.passwordChanged ? " · password diganti" : ""}
                  </p>
                  <p className="text-xs text-slate-500">{dateTime(r.requestedAt)}</p>
                </div>
                <Badge tone={WIFI_TONE[r.state]} title={r.label}>
                  {WIFI_SHORT[r.state]}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {runs.data?.items[0] && <p className="mt-2 text-xs text-slate-500">{runs.data.items[0].label}</p>}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Profil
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

  if (p.loading) return <LoadingBlock />;
  if (p.error || !p.data) return <ErrorBlock error={new Error(p.error ?? "")} onRetry={p.reload} />;
  const d = p.data;
  const rows: [string, string][] = [
    ["ID pelanggan", d.code],
    ["Nama", d.name],
    ["Alamat", d.address ?? "-"],
    ["Nomor WhatsApp", d.phoneMasked ?? "-"],
  ];
  return (
    <>
      <Section title="Profil saya">
        <dl className="divide-y divide-slate-100 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-3 py-2">
              <dt className="text-slate-500">{k}</dt>
              <dd className="text-right font-medium text-slate-900">{v}</dd>
            </div>
          ))}
          {d.services.map((s) => (
            <div key={s.id} className="flex items-baseline justify-between gap-3 py-2">
              <dt className="text-slate-500">Layanan</dt>
              <dd className="text-right font-medium text-slate-900">
                {s.packageName}
                {s.speedMbps ? ` (${s.speedMbps} Mbps)` : ""} · {s.statusLabel}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">Untuk mengubah nama, alamat, atau nomor WhatsApp, hubungi admin. Nomor disamarkan demi keamanan.</p>
      </Section>
      <WhatsappButton url={d.whatsappUrl} label="Hubungi admin lewat WhatsApp" />
      {error && <Alert tone="red">{error}</Alert>}
      <div className="flex flex-wrap justify-center gap-2 print:hidden">
        <Button variant="outline" loading={busy} onClick={() => void leave(false)}>
          <LogOut className="size-4" aria-hidden /> Keluar
        </Button>
        <Button variant="outline" loading={busy} onClick={() => void leave(true)}>
          Keluar dari semua perangkat
        </Button>
      </div>
    </>
  );
}
