/**
 * Pengaturan "payment_gateway": provider QRIS/VA, lingkungan, kanal & bank, akun kas tujuan, masa berlaku,
 * biaya admin, serta kunci API (write-only: hanya penanda "tersimpan", isinya tidak pernah ditampilkan lagi).
 * Hanya owner / super admin yang dapat mengubah. Panduan lengkap: docs/payment-gateway.md.
 */
import {
  DEFAULT_PAYMENT_GATEWAY_SETTINGS,
  GATEWAY_BANKS,
  GATEWAY_CHANNEL_LABELS,
  GATEWAY_ENVIRONMENT_LABELS,
  GATEWAY_ENVIRONMENTS,
  GATEWAY_EXPIRY_LIMITS,
  GATEWAY_MAX_ADMIN_FEE,
  GATEWAY_PROVIDER_LABELS,
  GATEWAY_PROVIDERS,
  type GatewayBankCode,
  type GatewayEnvironment,
  type GatewayProvider,
  type PaymentGatewaySettings,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { gatewayConfigQuery, GATEWAY_KEYS } from "../../routes/online-payments/queries";
import { accountsQuery } from "../../routes/finance/shared";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Field, Input, Select } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";

function CredentialsBox({ provider, environment }: { provider: "midtrans" | "xendit"; environment: GatewayEnvironment }) {
  const config = useQuery(gatewayConfigQuery);
  const status = config.data?.credentials[`${provider}:${environment}`];
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const { confirm } = useConfirm();
  const save = useApiMutation({
    fn: (body: { clear?: boolean }) =>
      api("/payment-gateway/credentials", {
        method: "PUT",
        body: { provider, environment, clear: body.clear ?? false, ...(apiKey ? { apiKey } : {}), ...(webhookSecret ? { webhookSecret } : {}) },
      }),
    invalidate: GATEWAY_KEYS,
    success: "Kunci disimpan (terenkripsi)",
    onSuccess: () => {
      setApiKey("");
      setWebhookSecret("");
    },
  });
  const keyLabel = provider === "midtrans" ? "Server Key" : "Secret Key";
  const hint =
    provider === "midtrans"
      ? environment === "sandbox"
        ? "Diawali SB-Mid-server-…"
        : "Diawali Mid-server-…"
      : environment === "sandbox"
        ? "Diawali xnd_development_…"
        : "Diawali xnd_production_…";
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4 sm:col-span-2">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRound className="size-4 text-slate-500" />
        <p className="text-sm font-medium text-slate-700">
          Kunci {GATEWAY_PROVIDER_LABELS[provider]} · {GATEWAY_ENVIRONMENT_LABELS[environment]}
        </p>
        {status?.hasApiKey ? <Badge tone="green">{keyLabel} tersimpan</Badge> : <Badge tone="amber">{keyLabel} belum diisi</Badge>}
        {provider === "xendit" && (status?.hasWebhookSecret ? <Badge tone="green">Callback token tersimpan</Badge> : <Badge tone="amber">Callback token belum diisi</Badge>)}
      </div>
      <p className="text-xs text-slate-500">Kunci hanya bisa ditulis, tidak pernah ditampilkan lagi. Mengisi ulang akan menimpa kunci lama. Disimpan terenkripsi (AES-256-GCM).</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={`${keyLabel} baru`} hint={hint}>
          {(id) => <Input id={id} type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={status?.hasApiKey ? "••••••••  (kosongkan bila tidak diganti)" : ""} />}
        </Field>
        {provider === "xendit" && (
          <Field label="Callback token baru" hint="Salin dari dashboard Xendit › Settings › Webhooks">
            {(id) => <Input id={id} type="password" autoComplete="off" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} />}
          </Field>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {(status?.hasApiKey || status?.hasWebhookSecret) && (
          <Button
            size="sm"
            variant="outline"
            loading={save.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: "Hapus semua kunci provider ini?",
                message: "Pembayaran online akan berhenti sampai kunci diisi lagi.",
                confirmLabel: "Hapus semua kunci",
                destructive: true,
              });
              if (ok) save.mutate({ clear: true });
            }}
          >
            <Trash2 className="size-3.5" /> Hapus kunci
          </Button>
        )}
        <Button size="sm" disabled={!apiKey && !webhookSecret} loading={save.isPending} onClick={() => save.mutate({})}>
          <Save className="size-3.5" /> Simpan kunci
        </Button>
      </div>
    </div>
  );
}

export function PaymentGatewayCard({ value, canEdit }: { value: Partial<PaymentGatewaySettings> | undefined; canEdit: boolean }) {
  const initial: PaymentGatewaySettings = { ...DEFAULT_PAYMENT_GATEWAY_SETTINGS, ...value };
  const [draft, setDraft] = useState<PaymentGatewaySettings>(initial);
  const accounts = useQuery(accountsQuery);
  const { confirm } = useConfirm();
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const patch = (p: Partial<PaymentGatewaySettings>) => setDraft((d) => ({ ...d, ...p }));
  const save = useApiMutation({
    fn: () => api("/settings/payment_gateway", { method: "PUT", body: draft }),
    invalidate: [["settings"], ["gateway"]],
    success: "Pengaturan payment gateway disimpan",
  });
  const realProvider = draft.provider === "midtrans" || draft.provider === "xendit" ? draft.provider : null;
  const webhookUrl = draft.provider !== "none" && typeof window !== "undefined" ? `${window.location.origin}/api/webhooks/payments/${draft.provider}` : null;
  const bankAccounts = (accounts.data ?? []).filter((a) => a.active && a.type !== "cash");
  const fee = (ch: "qris" | "va", key: "fixed" | "percentBps", n: number) => patch({ providerFee: { ...draft.providerFee, [ch]: { ...draft.providerFee[ch], [key]: n } } });

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Payment gateway (QRIS / virtual account)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Pembayaran otomatis lewat QRIS dan virtual account. Bawaan: tidak dipakai. Pilih Simulator untuk uji coba tanpa uang sungguhan; provider sungguhan baru aktif setelah kunci API disimpan.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="Provider">
          {(id) => (
            <Select id={id} disabled={!canEdit} value={draft.provider} onChange={(e) => patch({ provider: e.target.value as GatewayProvider })}>
              {GATEWAY_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {GATEWAY_PROVIDER_LABELS[p]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Lingkungan" hint={draft.environment === "production" ? "Produksi: uang sungguhan. Pastikan sudah diuji di Sandbox." : "Sandbox: uji coba dengan kunci sandbox provider."}>
          {(id) => (
            <Select id={id} disabled={!canEdit} value={draft.environment} onChange={(e) => patch({ environment: e.target.value as GatewayEnvironment })}>
              {GATEWAY_ENVIRONMENTS.map((env) => (
                <option key={env} value={env}>
                  {GATEWAY_ENVIRONMENT_LABELS[env]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {draft.provider !== "none" && (
          <>
            <Field label="Akun kas tujuan" hint="Rekening bank/e-wallet tempat provider mencairkan dana. Pembayaran online dicatat ke akun ini.">
              {(id) => (
                <Select id={id} disabled={!canEdit} value={draft.cashAccountId ?? ""} onChange={(e) => patch({ cashAccountId: e.target.value || null })}>
                  <option value="">Pilih akun…</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Masa berlaku QR/VA (menit)" hint={`${GATEWAY_EXPIRY_LIMITS.min}–${GATEWAY_EXPIRY_LIMITS.max}. 1440 = 24 jam.`}>
              {(id) => <Input id={id} type="number" disabled={!canEdit} value={draft.expiryMinutes} onChange={(e) => patch({ expiryMinutes: Number(e.target.value) })} />}
            </Field>
            <Field label="Biaya admin per transaksi (Rp)" hint={`Ditambahkan ke tagihan pelanggan; 0 = tanpa biaya. Maksimal ${GATEWAY_MAX_ADMIN_FEE.toLocaleString("id-ID")}.`}>
              {(id) => <Input id={id} type="number" min={0} disabled={!canEdit} value={draft.adminFee} onChange={(e) => patch({ adminFee: Number(e.target.value) })} />}
            </Field>
            <Field label="Cek status ke provider setelah (menit)" hint="Untuk tagihan yang lama menunggu; hanya berjalan bila kunci provider sungguhan tersimpan.">
              {(id) => <Input id={id} type="number" min={5} disabled={!canEdit} value={draft.pollAfterMinutes} onChange={(e) => patch({ pollAfterMinutes: Number(e.target.value) })} />}
            </Field>
            <div className="space-y-2 sm:col-span-2">
              <p className="text-sm font-medium text-slate-700">Kanal yang ditawarkan</p>
              <div className="flex flex-wrap gap-4">
                <Checkbox label={GATEWAY_CHANNEL_LABELS.qris} disabled={!canEdit} checked={draft.channels.qris} onChange={(e) => patch({ channels: { ...draft.channels, qris: e.target.checked } })} />
                <Checkbox label={GATEWAY_CHANNEL_LABELS.va} disabled={!canEdit} checked={draft.channels.va} onChange={(e) => patch({ channels: { ...draft.channels, va: e.target.checked } })} />
              </div>
              {draft.channels.va && (
                <div className="flex flex-wrap gap-4 pt-1">
                  {GATEWAY_BANKS.map((b) => (
                    <Checkbox
                      key={b.code}
                      label={b.name}
                      disabled={!canEdit}
                      checked={draft.banks.includes(b.code)}
                      onChange={(e) => patch({ banks: e.target.checked ? [...draft.banks, b.code] : draft.banks.filter((x: GatewayBankCode) => x !== b.code) })}
                    />
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Checkbox
                label='Catat biaya provider sebagai pengeluaran kas "Biaya Payment Gateway"'
                disabled={!canEdit}
                checked={draft.recordProviderFee}
                onChange={(e) => patch({ recordProviderFee: e.target.checked })}
              />
              {draft.recordProviderFee && (
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label="QRIS tetap (Rp)">{(id) => <Input id={id} type="number" min={0} disabled={!canEdit} value={draft.providerFee.qris.fixed} onChange={(e) => fee("qris", "fixed", Number(e.target.value))} />}</Field>
                  <Field label="QRIS persen (bps)" hint="70 = 0,7%">{(id) => <Input id={id} type="number" min={0} disabled={!canEdit} value={draft.providerFee.qris.percentBps} onChange={(e) => fee("qris", "percentBps", Number(e.target.value))} />}</Field>
                  <Field label="VA tetap (Rp)">{(id) => <Input id={id} type="number" min={0} disabled={!canEdit} value={draft.providerFee.va.fixed} onChange={(e) => fee("va", "fixed", Number(e.target.value))} />}</Field>
                  <Field label="VA persen (bps)">{(id) => <Input id={id} type="number" min={0} disabled={!canEdit} value={draft.providerFee.va.percentBps} onChange={(e) => fee("va", "percentBps", Number(e.target.value))} />}</Field>
                  <p className="text-xs text-slate-500 sm:col-span-4">Ini perkiraan sesuai tarif kontrak Anda; dicatat saat pembayaran diposting. Cocokkan dengan laporan provider berkala.</p>
                </div>
              )}
            </div>
            {webhookUrl && (
              <div className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:col-span-2">
                URL webhook untuk dashboard provider: <span className="break-all font-mono">{webhookUrl}</span>
                <br />
                Harus bisa dijangkau dari internet (Cloudflare → Nginx Proxy Manager). Lihat docs/payment-gateway.md.
              </div>
            )}
          </>
        )}
        {canEdit && realProvider && <CredentialsBox key={`${realProvider}:${draft.environment}`} provider={realProvider} environment={draft.environment} />}
        {draft.provider === "simulator" && <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:col-span-2">Simulator tidak memanggil jaringan. Tagihan simulator dibayar lewat tombol &quot;Simulasikan pembayaran&quot; di Keuangan › Pembayaran Online.</p>}
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button
              size="sm"
              disabled={!dirty}
              loading={save.isPending}
              onClick={async () => {
                if (draft.environment === "production" && draft.provider !== "none" && initial.environment !== "production") {
                  const ok = await confirm({
                    title: "Beralih ke lingkungan PRODUKSI?",
                    message: "Pembayaran pelanggan akan benar-benar diproses.",
                    confirmLabel: "Beralih ke produksi",
                    destructive: true,
                  });
                  if (!ok) return;
                }
                save.mutate(undefined);
              }}
            >
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
