/**
 * Kasir (menggantikan sheet "Kasir Pembayaran"): cari pelanggan, pilih layanan, pilih jumlah
 * periode dengan pratinjau nominal & jatuh tempo baru, metode & akun kas, konfirmasi, lalu panel
 * sukses (cetak kuitansi, kirim/salin konfirmasi WhatsApp, unggah bukti transfer).
 *
 * Tata letak "kasir" (rencana bagian 6): satu titik fokus, yaitu "Total bayar" 32px tabular dengan tombol
 * "Proses Rp X" tepat di bawahnya. Di layar lebar ringkasan itu menempel (sticky atas) di kolom kiri di bawah
 * fakta pelanggan, jadi angka uang tetap terlihat selama form di kanan digulir. Di HP urutannya fakta, form,
 * lalu ringkasan dan tombol. Bilah bawah lengket sengaja tidak dipakai karena ringkasan dan tombol langsung
 * mengikuti form (scroll-pb-24 milik <main> tetap berlaku untuk halaman lain yang memakai bilah itu).
 */
import { formatRupiah, MAX_PAYMENT_PERIODS, todayLocal } from "@omvi/core";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight, Banknote, Paperclip, Printer, RotateCcw, Search, Unlock, X } from "lucide-react";
import { useEffect, useId, useMemo, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  focusWhenLost,
  Input,
  KeyFigure,
  LoadingState,
  ModeChip,
  PageHeader,
  Panel,
  QuerySelect,
  SegmentedControl,
  Select,
  Spinner,
  StatusGlyph,
  StickyActionBar,
  Textarea,
} from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { attachmentsKey, prepareForUpload, uploadAttachment } from "../../lib/attachments";
import { cn } from "../../lib/cn";
import { cashAccountsQuery, cashierCustomerQuery, cashierLookupQuery, PAYMENT_KEYS, useApiMutation } from "../../lib/queries";
import type { CashAccountOption, CashierCustomer, CashierSubscription, PaymentCreated, PaymentPreview } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { formatDate, formatPhone } from "../../lib/utils";
import { DueDate, SubscriptionStatusBadge } from "../customers/shared";
import { subscriptionFacts } from "./facts";
import { paymentBlockedReason } from "./form-state";
import { OnlineChargeNotice } from "../online-payments/pending-warning";
import { CashierForbidden, CashierTabs, confirmationFromDetail, SummaryRow, useCashierPermissions, WhatsappConfirmation } from "./shared";

/** Kunci idempoten per percobaan bayar; cadangan getRandomValues untuk akses http di jaringan lokal. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const PERIOD_PRESETS = ["1", "2", "3", "6", "12"] as const;
const PROOF_ACCEPT = "image/*,.heic,.heif,application/pdf";
const METHOD_OPTIONS = [
  { value: "cash", label: "Tunai" },
  { value: "transfer", label: "Transfer" },
] as const;

/** Tautan teks kecil: target 44px di layar sentuh tanpa mengubah kepadatan desktop. */
const TEXT_LINK = "inline-flex items-center text-sm font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";

interface Selection {
  customer: CashierCustomer;
  subscriptionId: string;
}

export function CashierPage() {
  const search = useSearch({ from: "/app/kasir" });
  const navigate = useNavigate({ from: "/kasir" });
  const perms = useCashierPermissions();
  const searchId = useId();
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 300);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [done, setDone] = useState<{ result: PaymentCreated; proof: File | null } | null>(null);

  // Tombol "Bayar" dari profil pelanggan: ?customer=&subscription=
  const preset = useQuery({ ...cashierCustomerQuery(search.customer ?? ""), enabled: perms.canUse && Boolean(search.customer) });
  useEffect(() => {
    if (!preset.data || selection) return;
    const sub = preset.data.subscriptions.find((s) => s.id === search.subscription) ?? preset.data.subscriptions.find((s) => s.payable) ?? preset.data.subscriptions[0];
    if (sub) setSelection({ customer: preset.data, subscriptionId: sub.id });
  }, [preset.data]); // hanya saat data preset datang

  const lookup = useQuery({ ...cashierLookupQuery(term), enabled: perms.canUse && term.length >= 2 && !selection });

  if (!perms.loaded) {
    return (
      <Page>
        {perms.error ? <ErrorBlock error={perms.error} onRetry={perms.retry} /> : <LoadingState />}
      </Page>
    );
  }
  if (!perms.canUse) {
    return (
      <Page>
        <PageHeader title="Kasir" />
        <CashierForbidden />
      </Page>
    );
  }

  function reset() {
    setSelection(null);
    setDone(null);
    setQ("");
    if (search.customer || search.subscription) void navigate({ search: {}, replace: true });
  }

  return (
    <Page>
      <PageHeader title="Kasir" description="Catat pembayaran pelanggan. Nominal dan jatuh tempo baru dihitung dari harga paket." actions={<HelpLink target="kasir" />} />
      <CashierTabs active="bayar" />

      {done ? (
        <SuccessPanel result={done.result} proof={done.proof} onNew={reset} />
      ) : selection ? (
        <PaymentForm
          customer={selection.customer}
          subscriptionId={selection.subscriptionId}
          onSubscription={(id) => setSelection({ ...selection, subscriptionId: id })}
          onCancel={reset}
          onDone={(result, proof) => setDone({ result, proof })}
        />
      ) : (
        <div className="max-w-form space-y-5">
          <div className="space-y-1.5">
            <label htmlFor={searchId} className="block text-sm font-medium text-ink">
              Cari pelanggan
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-soft" aria-hidden />
              <Input
                id={searchId}
                type="search"
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="ID pelanggan, nama, nomor HP, atau username PPPoE"
                className="h-12 pl-12 text-base"
                autoComplete="off"
              />
            </div>
          </div>
          {search.customer && preset.isPending ? (
            <LoadingState label="Memuat pelanggan…" />
          ) : preset.isError ? (
            <ErrorBlock error={preset.error} onRetry={() => void preset.refetch()} />
          ) : term.length < 2 ? (
            <EmptyState title="Cari pelanggan untuk mulai">Ketik minimal 2 karakter: ID pelanggan, sebagian nama, nomor HP, atau username PPPoE.</EmptyState>
          ) : lookup.isPending ? (
            <LoadingState label="Mencari pelanggan…" rows={2} />
          ) : lookup.isError ? (
            <ErrorBlock error={lookup.error} onRetry={() => void lookup.refetch()} />
          ) : lookup.data.items.length === 0 ? (
            <EmptyState title="Pelanggan tidak ditemukan">Periksa ejaan, atau cari dengan ID pelanggan atau nomor HP.</EmptyState>
          ) : (
            <section aria-label="Hasil pencarian" className="space-y-3">
              <p className="flex min-h-5 items-center gap-2 text-sm text-ink-muted tabular-nums">
                {lookup.data.items.length} pelanggan ditemukan
                {lookup.isFetching && <Spinner className="size-4" label="Memperbarui hasil" />}
              </p>
              <ul className="space-y-3">
                {lookup.data.items.map((c) => (
                  <li key={c.id}>
                    <CustomerResult customer={c} today={lookup.data.today} onPick={(subscriptionId) => setSelection({ customer: c, subscriptionId })} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Hasil pencarian
// ---------------------------------------------------------------------------
function CustomerResult({ customer, today, onPick }: { customer: CashierCustomer; today: string; onPick: (subscriptionId: string) => void }) {
  return (
    <Card>
      <div className="px-4 pt-3 pb-2">
        <p className="font-semibold text-ink">
          <span className="mr-2 font-mono tabular-nums">{customer.code}</span>
          {customer.name}
        </p>
        <p className="mt-0.5 truncate text-sm text-ink-muted">
          {customer.phone ? formatPhone(customer.phone) : "Tanpa nomor HP"}
          {customer.address ? ` · ${customer.address}` : ""}
        </p>
      </div>
      {customer.subscriptions.length === 0 ? (
        <p className="border-t border-outline px-4 py-3 text-sm text-ink-muted">Tidak ada layanan.</p>
      ) : (
        <ul className="divide-y divide-outline border-t border-outline">
          {customer.subscriptions.map((s) => (
            <li key={s.id}>
              {/* Nama tombol memuat username PPPoE (E2E spec 03 memilih layanan lewat nama itu) */}
              <button
                type="button"
                onClick={() => onPick(s.id)}
                className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left text-sm transition-colors last:rounded-b-control hover:bg-surface-raised active:bg-surface-sunken"
              >
                <span className="font-mono text-ink">{s.pppoeUsername}</span>
                <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} />
                <span className="text-ink-muted">{s.package ? `${s.package.name} · ${formatRupiah(s.package.price)}` : "Tanpa paket"}</span>
                <span className="ml-auto flex items-center gap-2">
                  <DueDate date={s.nextDueDate} state={s.dueState} today={today} compact />
                  {s.payable ? (
                    // ArrowRight: baris ini membuka form bayar (satu-satunya panah di halaman, menandai baris yang bisa dibayar)
                    <ArrowRight className="size-4 text-ink-soft" aria-hidden />
                  ) : (
                    <span className="text-xs text-ink-muted">tidak ditagih</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Form pembayaran
// ---------------------------------------------------------------------------
function PaymentForm({
  customer,
  subscriptionId,
  onSubscription,
  onCancel,
  onDone,
}: {
  customer: CashierCustomer;
  subscriptionId: string;
  onSubscription: (id: string) => void;
  onCancel: () => void;
  onDone: (r: PaymentCreated, proof: File | null) => void;
}) {
  const perms = useCashierPermissions();
  const today = todayLocal();
  const sub = customer.subscriptions.find((s) => s.id === subscriptionId) ?? customer.subscriptions[0]!;
  const accounts = useQuery({ ...cashAccountsQuery, enabled: perms.canUse });

  const [periods, setPeriods] = useState(1);
  const [method, setMethod] = useState<"cash" | "transfer">("cash");
  const [accountId, setAccountId] = useState("");
  const [proofDate, setProofDate] = useState(today);
  const [proof, setProof] = useState<File | null>(null);
  const [override, setOverride] = useState(false);
  const [amount, setAmount] = useState("");
  const [amountReason, setAmountReason] = useState("");
  const [notes, setNotes] = useState("");
  const [sendWhatsapp, setSendWhatsapp] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  // Layanan lain dipilih = percobaan bayar baru
  useEffect(() => setIdempotencyKey(newIdempotencyKey()), [subscriptionId]);

  const accountOptions = useMemo(
    () => (accounts.data ?? []).filter((a) => (method === "cash" ? a.type === "cash" : a.type !== "cash")),
    [accounts.data, method],
  );
  useEffect(() => {
    if (!accountOptions.some((a) => a.id === accountId)) setAccountId(accountOptions[0]?.id ?? "");
  }, [accountOptions]); // pilih akun pertama yang cocok saat metode berganti

  const preview = useQuery({
    queryKey: ["cashier", "preview", sub.id, periods],
    queryFn: () => api<PaymentPreview>("/payments/preview", { method: "POST", body: { subscriptionId: sub.id, periods } }),
    enabled: sub.payable,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const manualAmount = override ? Number(amount.replace(/\D/g, "")) : null;
  const finalAmount = manualAmount ?? preview.data?.amount ?? 0;
  const accountName = accountOptions.find((a) => a.id === accountId)?.name ?? null;
  // Pratinjau lama (keepPreviousData) bukan milik jumlah periode yang sekarang: tahan Proses sampai yang baru tiba
  const previewStale = preview.isPlaceholderData;
  const blockedReason = paymentBlockedReason({
    payable: sub.payable,
    hasPreview: Boolean(preview.data),
    previewStale,
    accountId,
    method,
    proofDate,
    today,
    override,
    manualAmount,
    amountReason,
  });
  const formValid = sub.payable && blockedReason === null;
  const blockedId = useId();

  const create = useApiMutation({
    fn: () =>
      api<PaymentCreated>("/payments", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: {
          subscriptionId: sub.id,
          periods,
          method,
          cashAccountId: accountId || null,
          proofDate: method === "transfer" ? proofDate : null,
          notes,
          amount: manualAmount,
          amountReason: override ? amountReason : null,
          sendWhatsapp,
        },
      }),
    invalidate: PAYMENT_KEYS,
    success: (r) => (r.replayed ? `Pembayaran ${r.payment.code} sudah tercatat sebelumnya` : `Pembayaran ${r.payment.code} tersimpan`),
    onSuccess: (r) => {
      setConfirming(false);
      setIdempotencyKey(newIdempotencyKey());
      onDone(r, method === "transfer" ? proof : null);
    },
  });

  // Daftar akun yang sudah disaring metode, dengan keadaan query aslinya (memuat, galat + coba lagi, kosong)
  const accountQuery = { data: accounts.data ? accountOptions : undefined, error: accounts.error, isPending: accounts.isPending, isError: accounts.isError, refetch: accounts.refetch };

  return (
    <div className="grid gap-6 lg:grid-cols-5 lg:items-start">
      {/* Fakta pelanggan dan layanan (kiri di layar lebar) */}
      <Card className="lg:col-span-2 lg:col-start-1 lg:row-start-1">
        <CardHeader>
          <div className="min-w-0">
            <CardTitle>
              <span className="mr-2 font-mono tabular-nums">{customer.code}</span>
              {customer.name}
            </CardTitle>
            <p className="mt-0.5 text-sm text-ink-muted">
              {customer.phone ? formatPhone(customer.phone) : "Tanpa nomor HP"}
              {customer.address ? ` · ${customer.address}` : ""}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Ganti pelanggan
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {customer.subscriptions.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} value={sub.id} onChange={(e) => onSubscription(e.target.value)}>
                  {customer.subscriptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.pppoeUsername} · {s.package?.name ?? "tanpa paket"}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <FactList facts={subscriptionFacts(sub, today)} />
          <Link to="/customers/$customerId" params={{ customerId: customer.id }} search={{ tab: "tagihan" }} className={TEXT_LINK}>
            Lihat riwayat tagihan pelanggan
          </Link>
        </CardContent>
      </Card>

      {/* Form pembayaran (kanan di layar lebar, dua baris tinggi) */}
      <Card className="lg:col-span-3 lg:col-start-3 lg:row-span-2 lg:row-start-1">
        <CardHeader>
          <CardTitle>Pembayaran</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <OnlineChargeNotice subscriptionId={sub.id} payable={sub.payable} unitPrice={sub.package?.price} packageLabel={sub.package?.name} />
          {!sub.payable ? (
            <p className="flex gap-2 rounded-control bg-surface-sunken px-4 py-3 text-sm text-ink">
              <StatusGlyph shape="ring" className="mt-1 text-ink-soft" />
              {sub.blockedReason ?? "Layanan ini tidak bisa dibayar."}
            </p>
          ) : (
            <>
              <Field label="Jumlah periode" hint={`1 periode = ${preview.data?.cycleDays ?? 30} hari, maksimal ${MAX_PAYMENT_PERIODS} periode`}>
                {(id, describedBy) => (
                  <div className="flex flex-wrap items-center gap-3">
                    <SegmentedControl
                      label="Pilihan cepat jumlah periode"
                      options={PERIOD_PRESETS.map((n) => ({ value: n, label: n }))}
                      value={PERIOD_PRESETS.find((n) => Number(n) === periods) ?? null}
                      onChange={(n) => setPeriods(Number(n))}
                    />
                    <Input
                      id={id}
                      aria-describedby={describedBy}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_PAYMENT_PERIODS}
                      value={periods}
                      onChange={(e) => {
                        const n = Math.trunc(Number(e.target.value));
                        if (n >= 1 && n <= MAX_PAYMENT_PERIODS) setPeriods(n);
                      }}
                      className="w-24 tabular-nums"
                    />
                  </div>
                )}
              </Field>

              <div className="grid gap-5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-ink">
                    Metode bayar
                  </p>
                  <SegmentedControl
                    label="Metode bayar"
                    options={METHOD_OPTIONS}
                    value={method}
                    onChange={setMethod}
                    className="w-full [&>button]:flex-1"
                  />
                </div>
                <Field
                  label={method === "cash" ? "Masuk ke kas" : "Rekening tujuan"}
                  error={accounts.isSuccess && accountOptions.length === 0 ? "Belum ada akun kas yang cocok. Minta admin menambahkannya di Keuangan." : undefined}
                >
                  {(id, describedBy) => (
                    <QuerySelect<CashAccountOption>
                      id={id}
                      aria-describedby={describedBy}
                      query={accountQuery}
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      placeholder="Pilih akun"
                      emptyLabel="Tidak ada akun yang cocok"
                      optionValue={(a) => a.id}
                      optionLabel={(a) => `${a.name}${a.accountNumber ? ` · ${a.accountNumber}` : ""}`}
                    />
                  )}
                </Field>
              </div>

              {method === "transfer" && (
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field label="Tanggal bukti transfer" error={proofDate > today ? "Tidak boleh setelah hari ini" : undefined}>
                    {(id, describedBy) => (
                      <Input id={id} aria-describedby={describedBy} aria-invalid={proofDate > today || undefined} type="date" value={proofDate} max={today} onChange={(e) => setProofDate(e.target.value)} />
                    )}
                  </Field>
                  <Field label="Bukti transfer (opsional)" hint="Foto atau PDF; diunggah setelah pembayaran tersimpan.">
                    {(id, describedBy) => (
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {/* Input file tersembunyi visual; labelnya tampil sebagai tombol dan ikut menampilkan cincin fokus */}
                        <input
                          id={id}
                          aria-describedby={describedBy}
                          type="file"
                          accept={PROOF_ACCEPT}
                          className="peer sr-only"
                          onChange={(e: ChangeEvent<HTMLInputElement>) => setProof(e.target.files?.[0] ?? null)}
                        />
                        <label
                          htmlFor={id}
                          className={cn(
                            buttonClass("outline", "sm"),
                            "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary",
                          )}
                        >
                          {/* Paperclip: lampiran berkas */}
                          <Paperclip className="size-4" aria-hidden /> {proof ? "Ganti file" : "Pilih file"}
                        </label>
                        {proof && (
                          <span className="flex min-w-0 items-center gap-1 text-sm text-ink-muted">
                            <span className="truncate">{proof.name}</span>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                setProof(null);
                                // Nilai input dikosongkan supaya file yang sama bisa dipilih lagi; tombol ini hilang,
                                // jadi fokus pindah ke input file (cincin fokus tampil di label "Pilih file")
                                const input = document.getElementById(id) as HTMLInputElement | null;
                                if (input) input.value = "";
                                focusWhenLost(() => document.getElementById(id));
                              }}
                              aria-label="Hapus file"
                            >
                              <X className="size-4" aria-hidden />
                            </Button>
                          </span>
                        )}
                      </div>
                    )}
                  </Field>
                </div>
              )}

              {perms.canOverride && (
                <Panel className="space-y-3">
                  <Checkbox label="Nominal manual (admin)" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                  {override && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Nominal (Rp)">
                        {(id) => (
                          <Input id={id} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} placeholder="100000" className="tabular-nums" />
                        )}
                      </Field>
                      <Field label="Alasan" hint="Wajib, tercatat di kuitansi dan audit log.">
                        {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={amountReason} onChange={(e) => setAmountReason(e.target.value)} maxLength={300} />}
                      </Field>
                    </div>
                  )}
                </Panel>
              )}

              <Field label="Catatan (opsional)">
                {(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />}
              </Field>

              <Checkbox label="Buat pesan konfirmasi WhatsApp ke pelanggan" checked={sendWhatsapp} onChange={(e) => setSendWhatsapp(e.target.checked)} />
            </>
          )}
        </CardContent>
      </Card>

      {/* Titik fokus: total + tombol Proses, menempel di bawah fakta pelanggan di layar lebar */}
      {sub.payable && (
        <section aria-label="Ringkasan pembayaran" className="lg:sticky lg:top-20 lg:col-span-2 lg:col-start-1 lg:row-start-2 lg:self-start">
          <Card>
            <CardContent className="space-y-4 py-5">
              <PaymentSummary preview={preview.data} loading={preview.isFetching} error={preview.error} onRetry={() => void preview.refetch()} manualAmount={manualAmount} />
              <div className="flex flex-col gap-2">
                {/* Di HP tombol Proses ada di bilah kaca bawah (di bawah); di sini hanya dari layar lebar (lg) */}
                <Button className="w-full max-lg:hidden" disabled={!formValid} aria-describedby={blockedReason ? blockedId : undefined} onClick={() => setConfirming(true)}>
                  {/* Banknote: menerima uang (aksi utama kasir) */}
                  <Banknote className="size-5" aria-hidden /> Proses {formatRupiah(finalAmount)}
                </Button>
                {blockedReason && (
                  <p id={blockedId} className="text-center text-sm text-ink-soft">
                    Proses belum aktif. {blockedReason}
                  </p>
                )}
                <Button variant="ghost" className="w-full" onClick={onCancel}>
                  Batal
                </Button>
              </div>
            </CardContent>
          </Card>
        </section>
      )}

      {/* HP (rencana 6, kasir): bilah kaca lengket di bawah memegang total dan tombol Proses, jadi angka kunci dan aksinya
          selalu terlihat tanpa menggulir ke ringkasan. Dari layar lebar (lg) ringkasan di atas yang menempel. */}
      {sub.payable && (
        <StickyActionBar
          className="-mx-4 sm:-mx-6 lg:hidden"
          summary={
            <>
              <span className="block text-xs text-ink-soft">Total bayar</span>
              <span className="block text-xl font-semibold text-ink tabular-nums">{formatRupiah(finalAmount)}</span>
            </>
          }
        >
          <Button disabled={!formValid} aria-describedby={blockedReason ? blockedId : undefined} onClick={() => setConfirming(true)}>
            <Banknote className="size-5" aria-hidden /> Proses {formatRupiah(finalAmount)}
          </Button>
        </StickyActionBar>
      )}

      {confirming && preview.data && !previewStale && (
        <Dialog
          open
          onClose={() => !create.isPending && setConfirming(false)}
          title="Konfirmasi pembayaran"
          description="Periksa sekali lagi sebelum disimpan. Pembayaran yang tersimpan hanya bisa dibatalkan admin."
          footer={
            <>
              <Button variant="outline" disabled={create.isPending} onClick={() => setConfirming(false)}>
                Kembali
              </Button>
              <Button loading={create.isPending} onClick={() => create.mutate(undefined)}>
                Simpan pembayaran
              </Button>
            </>
          }
        >
          <dl className="divide-y divide-outline">
            <SummaryRow label="Pelanggan">
              {customer.code} · {customer.name}
            </SummaryRow>
            <SummaryRow label="Layanan">
              {sub.pppoeUsername} · {sub.package?.name}
            </SummaryRow>
            <SummaryRow label="Periode">
              {periods} × {formatRupiah(preview.data.unitPrice)}
            </SummaryRow>
            <SummaryRow label="Jatuh tempo baru">
              <strong className="font-semibold">{formatDate(preview.data.periodEnd)}</strong>
              <span className="block text-xs text-ink-muted">dihitung dari {formatDate(preview.data.periodStart)}</span>
            </SummaryRow>
            <SummaryRow label="Metode">
              {method === "cash" ? "Tunai" : "Transfer"}
              {accountName ? ` · ${accountName}` : ""}
            </SummaryRow>
            {method === "transfer" && <SummaryRow label="Tanggal bukti">{formatDate(proofDate)}</SummaryRow>}
            {override && <SummaryRow label="Alasan nominal manual">{amountReason}</SummaryRow>}
            <SummaryRow label="Total" strong>
              {formatRupiah(finalAmount)}
            </SummaryRow>
          </dl>
          {preview.data.wasIsolated && (
            <p className="mt-3 flex gap-2 rounded-control bg-primary-subtle px-3 py-2 text-sm text-ink">
              {/* Unlock: isolir akan dibuka */}
              <Unlock className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden /> Layanan sedang isolir dan akan dibuka kembali setelah pembayaran ini.
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}

/** Angka kunci "Total bayar" dan hasil hitung jatuh tempo baru, dengan keadaan memuat dan galat (coba lagi). */
function PaymentSummary({
  preview,
  loading,
  error,
  onRetry,
  manualAmount,
}: {
  preview: PaymentPreview | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  manualAmount: number | null;
}) {
  if (error && !preview) return <ErrorBlock error={error} onRetry={onRetry} />;
  if (!preview) return <LoadingState label="Menghitung total…" className="py-6" />;
  return (
    <div className={cn("space-y-4 transition-opacity", loading && "opacity-60")} aria-busy={loading || undefined}>
      <KeyFigure
        label="Total bayar"
        value={formatRupiah(manualAmount ?? preview.amount)}
        sub={
          <>
            {preview.periods} × {formatRupiah(preview.unitPrice)}
            {manualAmount !== null && <span className="block text-warning-ink">Nominal manual; nominal normal {formatRupiah(preview.amount)}</span>}
          </>
        }
      />
      <dl className="divide-y divide-outline border-t border-outline">
        <SummaryRow label="Jatuh tempo baru">
          <strong className="font-semibold">{formatDate(preview.periodEnd)}</strong>
        </SummaryRow>
        <SummaryRow label="Dihitung dari">{formatDate(preview.periodStart)}</SummaryRow>
      </dl>
      {preview.restartedFromPayment && (
        <p className="text-sm text-ink-muted">
          {preview.wasIsolated ? "Layanan isolir: masa aktif dihitung ulang dari hari ini." : "Jatuh tempo lama sudah lewat: masa aktif dihitung dari hari ini."}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel sukses
// ---------------------------------------------------------------------------
function SuccessPanel({ result, proof, onNew }: { result: PaymentCreated; proof: File | null; onNew: () => void }) {
  const p = result.payment;
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(Boolean(proof));

  // Bukti transfer yang dipilih sebelum konfirmasi diunggah sekali setelah pembayaran tersimpan
  useEffect(() => {
    if (!proof) return;
    let cancelled = false;
    void (async () => {
      try {
        const prepared = await prepareForUpload(proof);
        await uploadAttachment({ ownerType: "payment", ownerId: p.id, kind: "transfer_proof", file: prepared.blob, fileName: prepared.name });
        if (!cancelled) toast.success("Bukti transfer diunggah");
      } catch (e) {
        if (!cancelled) toast.error(`Bukti transfer gagal diunggah: ${errorMessage(e)}. Unggah ulang di bawah.`);
      } finally {
        if (!cancelled) {
          setUploading(false);
          await qc.invalidateQueries({ queryKey: attachmentsKey("payment", p.id) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [p.id]); // sekali per pembayaran

  const receipt = (layout: "a5" | "58mm") => `/kuitansi/${p.id}?layout=${layout}&print=1`;

  return (
    <div className="max-w-form space-y-6">
      <Card>
        <CardContent className="space-y-5 py-5">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-semibold text-ink">
              <StatusGlyph shape="dot" className="size-3 text-success" />
              {result.replayed ? "Pembayaran sudah tercatat" : "Pembayaran berhasil"}
            </h2>
            <p className="mt-1 font-mono text-sm text-ink-muted tabular-nums">{p.code}</p>
          </div>
          <KeyFigure label="Total diterima" value={formatRupiah(p.amount)} sub={`${p.periods} periode · ${p.customerCode} · ${p.customerName}`} />
          <dl className="divide-y divide-outline border-t border-outline">
            <SummaryRow label="Jatuh tempo baru">
              <strong className="font-semibold">{formatDate(p.periodEnd)}</strong>
            </SummaryRow>
            <SummaryRow label="Metode">
              {p.method === "cash" ? "Tunai" : "Transfer"}
              {p.cashAccountName ? ` · ${p.cashAccountName}` : ""}
            </SummaryRow>
          </dl>
          {result.wasIsolated && (
            <div className="space-y-2 rounded-control bg-primary-subtle px-3 py-2 text-sm text-ink">
              <p className="flex gap-2">
                <Unlock className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
                Status isolir dibuka. Perintah buka isolir ke router sudah diantrekan.
              </p>
              {/* Kasir tidak boleh membaca mode perangkat (pelajaran wave-6 f69f427): mode router tidak diketahui di layar ini */}
              <p className="flex flex-wrap items-center gap-2 text-ink-soft">
                Mode router: <ModeChip mode="unknown" />
              </p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {/* Printer pada aksi cetak (rencana 7.4); href kuitansi tetap (E2E spec 03) */}
            <a href={receipt("a5")} target="_blank" rel="noopener" className={buttonClass("primary", "md")}>
              <Printer className="size-4" aria-hidden /> Kuitansi A5
            </a>
            <a href={receipt("58mm")} target="_blank" rel="noopener" className={buttonClass("outline", "md")}>
              <Printer className="size-4" aria-hidden /> Struk 58 mm
            </a>
            <Button variant="ghost" onClick={onNew}>
              <RotateCcw className="size-4" aria-hidden /> Pembayaran baru
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Konfirmasi WhatsApp</CardTitle>
        </CardHeader>
        <CardContent>
          <WhatsappConfirmation paymentId={p.id} initial={result.whatsapp ?? confirmationFromDetail(p)} />
        </CardContent>
      </Card>
      {p.method === "transfer" && (
        <Card>
          <CardHeader>
            <CardTitle>Bukti transfer</CardTitle>
            {uploading && <Spinner className="size-4" label="Mengunggah bukti transfer" />}
          </CardHeader>
          <CardContent>
            <AttachmentGallery ownerType="payment" ownerId={p.id} editable emptyText="Belum ada bukti transfer." />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
