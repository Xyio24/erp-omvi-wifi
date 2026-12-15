/**
 * Kasir (menggantikan sheet "Kasir Pembayaran"): cari pelanggan, pilih layanan, pilih jumlah
 * periode dengan pratinjau nominal & jatuh tempo baru, metode & akun kas, konfirmasi, lalu panel
 * sukses (cetak kuitansi, kirim/salin konfirmasi WhatsApp, unggah bukti transfer).
 */
import { formatRupiah, MAX_PAYMENT_PERIODS, todayLocal } from "@omvi/core";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight, Banknote, CheckCircle2, Paperclip, Printer, RotateCcw, Search, Unlock, X } from "lucide-react";
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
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
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { attachmentsKey, prepareForUpload, uploadAttachment } from "../../lib/attachments";
import { cashAccountsQuery, cashierCustomerQuery, cashierLookupQuery, PAYMENT_KEYS, useApiMutation } from "../../lib/queries";
import type { CashierCustomer, CashierSubscription, PaymentCreated, PaymentPreview } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDate, formatDateTime, formatPhone } from "../../lib/utils";
import { DueDate, SubscriptionStatusBadge } from "../customers/shared";
import { OnlineChargeNotice } from "../online-payments/pending-warning";
import { CashierTabs, confirmationFromDetail, NoCashierAccess, SummaryRow, useCashierPermissions, WhatsappConfirmation } from "./shared";

/** Kunci idempoten per percobaan bayar; cadangan getRandomValues untuk akses http di jaringan lokal. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const PERIOD_PRESETS = [1, 2, 3, 6, 12] as const;
const PROOF_ACCEPT = "image/*,.heic,.heif,application/pdf";

interface Selection {
  customer: CashierCustomer;
  subscriptionId: string;
}

export function CashierPage() {
  const search = useSearch({ from: "/app/kasir" });
  const navigate = useNavigate({ from: "/kasir" });
  const perms = useCashierPermissions();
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

  if (!perms.loaded) return <Page><LoadingBlock /></Page>;
  if (!perms.canUse) {
    return (
      <Page>
        <PageHeader title="Kasir" />
        <NoCashierAccess />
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
    <Page className="max-w-6xl">
      <PageHeader title="Kasir" description="Catat pembayaran pelanggan. Jatuh tempo baru & nominal dihitung otomatis dari harga paket." actions={<HelpLink target="kasir" />} />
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
        <div className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-3 size-5 text-slate-400" />
            <Input
              type="search"
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cari ID pelanggan, nama, nomor HP, atau username PPPoE…"
              className="h-11 pl-10 text-base"
              aria-label="Cari pelanggan"
            />
          </div>
          {search.customer && preset.isPending ? (
            <LoadingBlock label="Memuat pelanggan…" />
          ) : preset.isError ? (
            <ErrorBlock error={preset.error} />
          ) : term.length < 2 ? (
            <EmptyState icon={<Banknote className="size-8" />} title="Cari pelanggan untuk mulai">
              Ketik minimal 2 karakter. Contoh: ID pelanggan, sebagian nama, atau nomor 0812…
            </EmptyState>
          ) : lookup.isPending ? (
            <LoadingBlock label="Mencari…" />
          ) : lookup.isError ? (
            <ErrorBlock error={lookup.error} onRetry={() => void lookup.refetch()} />
          ) : lookup.data.items.length === 0 ? (
            <EmptyState title="Pelanggan tidak ditemukan">Periksa ejaan, atau cari dengan ID / nomor HP.</EmptyState>
          ) : (
            <div className="space-y-2">
              {lookup.isFetching && <Spinner className="size-4" />}
              {lookup.data.items.map((c) => (
                <CustomerResult
                  key={c.id}
                  customer={c}
                  today={lookup.data.today}
                  onPick={(subscriptionId) => setSelection({ customer: c, subscriptionId })}
                />
              ))}
            </div>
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
    <Card className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-slate-900">
            <span className="mr-2 font-mono font-semibold text-brand-700">{customer.code}</span>
            {customer.name}
          </p>
          <p className="truncate text-xs text-slate-500">
            {customer.phone ? formatPhone(customer.phone) : "Tanpa no. HP"}
            {customer.address ? ` · ${customer.address}` : ""}
          </p>
        </div>
      </div>
      {customer.subscriptions.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">Tidak ada layanan aktif.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-100">
          {customer.subscriptions.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => onPick(s.id)}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-brand-50/50"
              >
                <span className="font-mono text-xs text-slate-500">{s.pppoeUsername}</span>
                <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} />
                <span className="text-slate-700">{s.package ? `${s.package.name} · ${formatRupiah(s.package.price)}` : "–"}</span>
                <span className="ml-auto flex items-center gap-2">
                  <DueDate date={s.nextDueDate} state={s.dueState} today={today} compact />
                  {s.payable ? <ArrowRight className="size-4 text-brand-700" /> : <span className="text-xs text-slate-400">tidak ditagih</span>}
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
  const formValid =
    sub.payable &&
    Boolean(preview.data) &&
    Boolean(accountId) &&
    (method === "cash" || (Boolean(proofDate) && proofDate <= today)) &&
    (!override || (Boolean(manualAmount) && amountReason.trim().length > 0));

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

  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardHeader>
          <div className="min-w-0">
            <CardTitle>
              <span className="mr-2 font-mono text-brand-700">{customer.code}</span>
              {customer.name}
            </CardTitle>
            <p className="mt-0.5 text-xs text-slate-500">
              {customer.phone ? formatPhone(customer.phone) : "Tanpa no. HP"}
              {customer.address ? ` · ${customer.address}` : ""}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onCancel} aria-label="Ganti pelanggan" title="Ganti pelanggan">
            <X className="size-4" />
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {customer.subscriptions.length > 1 && (
            <Field label="Layanan">
              {(id) => (
                <Select id={id} value={sub.id} onChange={(e) => onSubscription(e.target.value)}>
                  {customer.subscriptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.pppoeUsername} · {s.package?.name ?? "–"}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <SubscriptionCard sub={sub} today={today} />
          <Link to="/customers/$customerId" params={{ customerId: customer.id }} search={{ tab: "tagihan" }} className="inline-block text-xs text-brand-700 hover:underline">
            Lihat riwayat tagihan pelanggan
          </Link>
        </CardContent>
      </Card>

      <Card className="lg:col-span-3">
        <CardHeader>
          <CardTitle>Pembayaran</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <OnlineChargeNotice subscriptionId={sub.id} payable={sub.payable} unitPrice={sub.package?.price} packageLabel={sub.package?.name} />
          {!sub.payable ? (
            <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">{sub.blockedReason ?? "Layanan ini tidak bisa dibayar."}</p>
          ) : (
            <>
              <Field label="Jumlah periode" hint={`1 periode = ${preview.data?.cycleDays ?? 30} hari · maksimal ${MAX_PAYMENT_PERIODS} periode`}>
                {(id) => (
                  <div className="flex flex-wrap items-center gap-2">
                    {PERIOD_PRESETS.map((n) => (
                      <Button key={n} size="sm" variant={periods === n ? "primary" : "outline"} onClick={() => setPeriods(n)}>
                        {n}
                      </Button>
                    ))}
                    <Input
                      id={id}
                      type="number"
                      min={1}
                      max={MAX_PAYMENT_PERIODS}
                      value={periods}
                      onChange={(e) => {
                        const n = Math.trunc(Number(e.target.value));
                        if (n >= 1 && n <= MAX_PAYMENT_PERIODS) setPeriods(n);
                      }}
                      className="h-8 w-20"
                      aria-label="Jumlah periode"
                    />
                  </div>
                )}
              </Field>

              <PreviewBox preview={preview.data} loading={preview.isFetching} error={preview.error} manualAmount={manualAmount} />

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Metode bayar">
                  {() => (
                    <div className="flex gap-2">
                      {(["cash", "transfer"] as const).map((m) => (
                        <Button key={m} className="flex-1 justify-center" variant={method === m ? "primary" : "outline"} onClick={() => setMethod(m)}>
                          {m === "cash" ? "Tunai" : "Transfer"}
                        </Button>
                      ))}
                    </div>
                  )}
                </Field>
                <Field
                  label={method === "cash" ? "Masuk ke kas" : "Rekening tujuan"}
                  error={accounts.isSuccess && accountOptions.length === 0 ? "Belum ada akun kas yang cocok" : undefined}
                >
                  {(id) => (
                    <Select id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={!accountOptions.length}>
                      {accountOptions.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                          {a.accountNumber ? ` · ${a.accountNumber}` : ""}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>

              {method === "transfer" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Tanggal bukti transfer" error={proofDate > today ? "Tidak boleh setelah hari ini" : undefined}>
                    {(id) => <Input id={id} type="date" value={proofDate} max={today} onChange={(e) => setProofDate(e.target.value)} />}
                  </Field>
                  <Field label="Bukti transfer (opsional)" hint="Foto/PDF; diunggah setelah pembayaran tersimpan.">
                    {(id) => (
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={id}
                          className={cn(buttonClass("outline", "sm"), "cursor-pointer")}
                        >
                          <Paperclip className="size-4" /> {proof ? "Ganti file" : "Pilih file"}
                        </label>
                        <input
                          id={id}
                          type="file"
                          accept={PROOF_ACCEPT}
                          className="sr-only"
                          onChange={(e: ChangeEvent<HTMLInputElement>) => setProof(e.target.files?.[0] ?? null)}
                        />
                        {proof && (
                          <span className="flex min-w-0 items-center gap-1 text-xs text-slate-600">
                            <span className="truncate">{proof.name}</span>
                            <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => setProof(null)} aria-label="Hapus file">
                              <X className="size-3.5" />
                            </button>
                          </span>
                        )}
                      </div>
                    )}
                  </Field>
                </div>
              )}

              {perms.canOverride && (
                <div className="space-y-3 rounded-lg border border-slate-200 p-3">
                  <Checkbox label="Nominal manual (admin)" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                  {override && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Nominal (Rp)">
                        {(id) => (
                          <Input id={id} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} placeholder="100000" />
                        )}
                      </Field>
                      <Field label="Alasan" hint="Wajib, tercatat di kuitansi & audit log.">
                        {(id) => <Input id={id} value={amountReason} onChange={(e) => setAmountReason(e.target.value)} maxLength={300} />}
                      </Field>
                    </div>
                  )}
                </div>
              )}

              <Field label="Catatan (opsional)">
                {(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />}
              </Field>

              <Checkbox label="Buat pesan konfirmasi WhatsApp ke pelanggan" checked={sendWhatsapp} onChange={(e) => setSendWhatsapp(e.target.checked)} />

              <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
                <Button variant="outline" onClick={onCancel}>
                  Batal
                </Button>
                <Button disabled={!formValid} onClick={() => setConfirming(true)}>
                  <Banknote className="size-4" /> Proses {formatRupiah(finalAmount)}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {confirming && preview.data && (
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
                <CheckCircle2 className="size-4" /> Simpan pembayaran
              </Button>
            </>
          }
        >
          <dl className="divide-y divide-slate-100">
            <SummaryRow label="Pelanggan">
              {customer.code} · {customer.name}
            </SummaryRow>
            <SummaryRow label="Layanan">
              {sub.pppoeUsername} · {sub.package?.name}
            </SummaryRow>
            <SummaryRow label="Periode">{periods} × {formatRupiah(preview.data.unitPrice)}</SummaryRow>
            <SummaryRow label="Jatuh tempo">
              {formatDate(preview.data.periodStart)} → <strong>{formatDate(preview.data.periodEnd)}</strong>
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
            <p className="mt-3 flex gap-2 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
              <Unlock className="mt-0.5 size-4 shrink-0" /> Layanan sedang isolir dan akan dibuka kembali setelah pembayaran ini.
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}

function SubscriptionCard({ sub, today }: { sub: CashierSubscription; today: string }) {
  return (
    <dl className="divide-y divide-slate-100 rounded-lg border border-slate-100 px-3">
      <SummaryRow label="Status">
        <SubscriptionStatusBadge status={sub.status} isFasum={sub.isFasum} />
      </SummaryRow>
      <SummaryRow label="PPPoE">
        <span className="font-mono text-xs">{sub.pppoeUsername}</span>
      </SummaryRow>
      <SummaryRow label="Paket">{sub.package ? `${sub.package.name} · ${formatRupiah(sub.package.price)}` : "–"}</SummaryRow>
      <SummaryRow label="Jatuh tempo">
        <DueDate date={sub.nextDueDate} state={sub.dueState} today={today} />
      </SummaryRow>
      {sub.dueState === "overdue" && sub.daysOverdue !== null && (
        <SummaryRow label="Terlambat">
          <span className="font-medium text-red-700">{sub.daysOverdue === 0 ? "jatuh tempo hari ini" : `${sub.daysOverdue} hari`}</span>
        </SummaryRow>
      )}
      {sub.isolated && (
        <SummaryRow label="Isolir sejak">
          <Badge tone="red">{formatDate(sub.isolatedSince)}</Badge>
        </SummaryRow>
      )}
      <SummaryRow label="Bayar terakhir">
        {sub.lastPayment ? (
          <span>
            {formatDateTime(sub.lastPayment.paidAt)}
            <span className="block font-mono text-xs text-slate-500">{sub.lastPayment.code}</span>
          </span>
        ) : (
          "–"
        )}
      </SummaryRow>
    </dl>
  );
}

function PreviewBox({
  preview,
  loading,
  error,
  manualAmount,
}: {
  preview: PaymentPreview | undefined;
  loading: boolean;
  error: unknown;
  manualAmount: number | null;
}) {
  if (error && !preview) return <ErrorBlock error={error} />;
  if (!preview) return <LoadingBlock label="Menghitung…" />;
  return (
    <div className={cn("rounded-xl border border-brand-100 bg-brand-50/50 p-4 transition-opacity", loading && "opacity-60")}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">Total bayar</p>
          <p className="text-2xl font-semibold tabular-nums text-slate-900">{formatRupiah(manualAmount ?? preview.amount)}</p>
          {manualAmount !== null && <p className="text-xs text-amber-700">Nominal normal {formatRupiah(preview.amount)}</p>}
          <p className="text-xs text-slate-500">
            {preview.periods} × {formatRupiah(preview.unitPrice)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-slate-500">Jatuh tempo baru</p>
          <p className="text-lg font-semibold tabular-nums text-brand-800">{formatDate(preview.periodEnd)}</p>
          <p className="text-xs text-slate-500">dari {formatDate(preview.periodStart)}</p>
        </div>
      </div>
      {preview.restartedFromPayment && (
        <p className="mt-3 text-xs text-slate-600">
          {preview.wasIsolated
            ? "Layanan isolir: masa aktif dihitung ulang dari hari ini."
            : "Jatuh tempo lama sudah lewat: masa aktif dihitung dari hari ini."}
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
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardContent className="space-y-4 py-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="size-8 shrink-0 text-green-600" />
            <div>
              <p className="text-lg font-semibold text-slate-900">{result.replayed ? "Pembayaran sudah tercatat" : "Pembayaran berhasil"}</p>
              <p className="font-mono text-sm text-brand-700">{p.code}</p>
            </div>
          </div>
          <dl className="divide-y divide-slate-100">
            <SummaryRow label="Pelanggan">
              {p.customerCode} · {p.customerName}
            </SummaryRow>
            <SummaryRow label="Total" strong>
              {formatRupiah(p.amount)}
            </SummaryRow>
            <SummaryRow label="Periode">{p.periods} bulan</SummaryRow>
            <SummaryRow label="Jatuh tempo baru">
              <strong>{formatDate(p.periodEnd)}</strong>
            </SummaryRow>
            <SummaryRow label="Metode">
              {p.method === "cash" ? "Tunai" : "Transfer"}
              {p.cashAccountName ? ` · ${p.cashAccountName}` : ""}
            </SummaryRow>
          </dl>
          {result.wasIsolated && (
            <p className="flex gap-2 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
              <Unlock className="mt-0.5 size-4 shrink-0" />
              Status isolir dibuka. Perintah buka isolir ke jaringan sudah diantrekan.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <a href={receipt("a5")} target="_blank" rel="noopener" className={buttonClass("primary", "sm")}>
              <Printer className="size-4" /> Kuitansi A5
            </a>
            <a href={receipt("58mm")} target="_blank" rel="noopener" className={buttonClass("outline", "sm")}>
              <Printer className="size-4" /> Struk 58 mm
            </a>
            <Button size="sm" variant="outline" onClick={onNew}>
              <RotateCcw className="size-4" /> Pembayaran baru
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4 lg:col-span-3">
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
              {uploading && <Spinner className="size-4" />}
            </CardHeader>
            <CardContent>
              <AttachmentGallery ownerType="payment" ownerId={p.id} editable emptyText="Belum ada bukti transfer." />
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
