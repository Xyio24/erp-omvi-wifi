/** Dialog aksi di profil pelanggan: ubah data, ganti paket, ubah status, pindah port, password PPPoE, layanan tambahan. */
import { addDays, formatRupiah, MAX_ISOLATION_DEFERRAL_DAYS, todayLocal, validateIsolationDeferral } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Eye, EyeOff, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { usePppoeMode } from "../../lib/pppoe";
import { CUSTOMER_KEYS, packagesQuery, useApiMutation } from "../../lib/queries";
import type { Customer, SubscriptionDetail, SubscriptionSaved, SubscriptionStatus } from "../../lib/types";
import { cn, formatDateTime } from "../../lib/utils";
import { emptyPortSelection, OdpPortPicker } from "./odp-port-picker";
import { CustomerFields, customerFormFrom, customerFormValid, customerPayload, STATUS_LABELS, type useCustomerPermissions } from "./shared";
import { emptySubscriptionForm, SubscriptionFields, subscriptionFormValid, subscriptionPayload } from "./subscription-fields";

function Footer({ onClose, onSave, loading, disabled, label = "Simpan", danger }: {
  onClose: () => void;
  onSave: () => void;
  loading: boolean;
  disabled?: boolean;
  label?: string;
  danger?: boolean;
}) {
  return (
    <>
      <Button variant="outline" onClick={onClose}>
        Batal
      </Button>
      <Button variant={danger ? "danger" : "primary"} loading={loading} disabled={disabled} onClick={onSave}>
        {label}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------------------
export function EditCustomerDialog({ customer, showNik, onClose }: { customer: Customer; showNik: boolean; onClose: () => void }) {
  const [form, setForm] = useState(() => customerFormFrom(customer));
  const save = useApiMutation({
    fn: () => api(`/customers/${customer.id}`, { method: "PATCH", body: customerPayload(form, showNik) }),
    invalidate: CUSTOMER_KEYS,
    success: "Data pelanggan disimpan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <>
          Ubah data <span className="font-mono text-brand-700">{customer.code}</span>
        </>
      }
      description="ID pelanggan tidak bisa diubah (dipakai sebagai username PPPoE & deskripsi ONU)."
      footer={<Footer onClose={onClose} onSave={() => save.mutate(undefined)} loading={save.isPending} disabled={!customerFormValid(form)} />}
    >
      <CustomerFields form={form} setForm={setForm} showNik={showNik} />
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
export function ChangePackageDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const pkgs = useQuery(packagesQuery);
  const [packageId, setPackageId] = useState(sub.package?.id ?? "");
  const save = useApiMutation({
    fn: () => api(`/subscriptions/${sub.id}`, { method: "PATCH", body: { packageId } }),
    invalidate: CUSTOMER_KEYS,
    success: "Paket diganti",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ganti paket"
      description="Setelah disimpan, sinkron secret PPPoE (profil paket baru) diantrekan otomatis ke MikroTik. Dalam mode dry-run perintah hanya dicatat."
      footer={<Footer onClose={onClose} onSave={() => save.mutate(undefined)} loading={save.isPending} disabled={!packageId || packageId === sub.package?.id} />}
    >
      <Field label="Paket baru">
        {(id) => (
          <Select id={id} value={packageId} onChange={(e) => setPackageId(e.target.value)}>
            {(pkgs.data ?? [])
              .filter((p) => p.active || p.id === sub.package?.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {formatRupiah(p.price)}/bulan {p.id === sub.package?.id ? "(saat ini)" : ""}
                </option>
              ))}
          </Select>
        )}
      </Field>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
const STATUS_HINTS: Partial<Record<SubscriptionStatus, string>> = {
  active: "Layanan berjalan dan ditagih.",
  isolated: "Pelanggan diisolir (biasanya karena telat bayar). Dicatat di riwayat isolir.",
  suspended: "Layanan ditangguhkan sementara (mis. permintaan pelanggan).",
  terminated: "Berhenti permanen: port ODP & username PPPoE dilepas. ID pelanggan tidak akan dipakai ulang.",
};

export function ChangeStatusDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  // Tidak ada pilihan awal: status baru harus dipilih sadar (hindari isolir/berhenti tidak sengaja)
  const [to, setTo] = useState<SubscriptionStatus | "">("");
  const [reason, setReason] = useState("");
  const [psbDate, setPsbDate] = useState(todayLocal());
  const [nextDueDate, setNextDueDate] = useState("");
  const activating = sub.status === "pending_install" && to === "active";
  const terminating = to === "terminated";

  const save = useApiMutation({
    fn: () =>
      api(`/subscriptions/${sub.id}`, {
        method: "PATCH",
        body: {
          status: to,
          reason,
          ...(activating ? { psbDate: psbDate || null, nextDueDate: sub.isFasum ? null : nextDueDate || null } : {}),
        },
      }),
    invalidate: CUSTOMER_KEYS,
    success: () => `Status diubah menjadi ${to ? STATUS_LABELS[to] : ""}`,
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title="Ubah status layanan"
      description={`Status saat ini: ${STATUS_LABELS[sub.status]}`}
      footer={
        <Footer
          onClose={onClose}
          onSave={() => save.mutate(undefined)}
          loading={save.isPending}
          disabled={!to || (terminating && !reason.trim())}
          label={terminating ? "Hentikan layanan" : "Simpan"}
          danger={terminating}
        />
      }
    >
      <div className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="sr-only">Status baru</legend>
          {sub.allowedTransitions.map((s) => (
            <label
              key={s}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                to === s ? (s === "terminated" ? "border-red-400 bg-red-50" : "border-brand-600 bg-brand-50") : "border-slate-200 hover:bg-slate-50",
              )}
            >
              <input type="radio" name="status" className="mt-0.5 accent-brand-700" checked={to === s} onChange={() => setTo(s)} />
              <span>
                <span className="block text-sm font-medium text-slate-800">{STATUS_LABELS[s]}</span>
                {STATUS_HINTS[s] && <span className="block text-xs text-slate-500">{STATUS_HINTS[s]}</span>}
              </span>
            </label>
          ))}
        </fieldset>

        {activating && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tanggal PSB">{(id) => <Input id={id} type="date" value={psbDate} max={todayLocal()} onChange={(e) => setPsbDate(e.target.value)} />}</Field>
            {!sub.isFasum && (
              <Field label="Jatuh tempo pertama" hint="Kosongkan: hari ini + siklus tagihan">
                {(id) => <Input id={id} type="date" value={nextDueDate} onChange={(e) => setNextDueDate(e.target.value)} />}
              </Field>
            )}
          </div>
        )}

        <Field label={terminating ? "Alasan berhenti (wajib)" : "Catatan / alasan (opsional)"}>
          {(id) => <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>

        {(to === "isolated" || (sub.status === "isolated" && (to === "active" || to === "suspended"))) && (
          <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="size-4 shrink-0" />
            Isolir dan buka isolir di sini ikut diantrekan ke router MikroTik (dry-run sampai mode live diaktifkan). Ditangguhkan/berhenti menonaktifkan secret PPPoE; aktif kembali menyinkronkan secret.
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
export function MovePortDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const [port, setPort] = useState(() => ({ ...emptyPortSelection(), areaId: sub.topology.areaId ?? "", odpId: sub.topology.odpId ?? "" }));
  const [reason, setReason] = useState("");
  const save = useApiMutation({
    fn: () =>
      api<SubscriptionSaved>(`/subscriptions/${sub.id}/move-port`, { method: "POST", body: { odpPortId: port.odpPortId, reason } }),
    invalidate: CUSTOMER_KEYS,
    success: "Layanan dipindah ke port baru",
    onSuccess: (r) => {
      for (const w of r.warnings ?? []) toast.warning(w, { duration: 10_000 });
      onClose();
    },
  });
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Pindah port ODP"
      description={`Saat ini: ${sub.topology.odpCode ?? "–"} port ${sub.topology.portNo ?? "–"}. ID pelanggan & username PPPoE tidak berubah.`}
      footer={
        <Footer
          onClose={onClose}
          onSave={() => save.mutate(undefined)}
          loading={save.isPending}
          disabled={!port.odpPortId || port.odpPortId === sub.topology.odpPortId}
          label="Pindahkan"
        />
      }
    >
      <div className="space-y-4">
        <OdpPortPicker value={port} onChange={setPort} currentPortId={sub.topology.odpPortId} />
        <Field label="Alasan (opsional)">{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. port rusak, pindah tiang" />}</Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
type CustomerPermissions = ReturnType<typeof useCustomerPermissions>;

/**
 * Password PPPoE dibuat sistem (unik per layanan). Dari sini: lihat (owner/super admin/NOC, tercatat di audit),
 * buat ulang (admin ke atas), atau timpa manual (owner/super admin saja).
 */
export function PppoePasswordDialog({ sub, perms, onClose }: { sub: SubscriptionDetail; perms: CustomerPermissions; onClose: () => void }) {
  const sharedPassword = usePppoeMode() === "shared";
  const [revealed, setRevealed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState("");
  const [showManual, setShowManual] = useState(false);
  const { confirm } = useConfirm();
  const validManual = manual.length >= 4 && manual.length <= 64 && /^[\x21-\x7E]+$/.test(manual);

  // Password yang sedang tampil disembunyikan otomatis setelah 30 detik
  useEffect(() => {
    if (revealed === null) return;
    const t = setTimeout(() => setRevealed(null), 30_000);
    return () => clearTimeout(t);
  }, [revealed]);

  const reveal = useApiMutation({
    fn: () => api<{ password: string }>(`/subscriptions/${sub.id}/pppoe-password/reveal`, { method: "POST" }),
    // Riwayat audit di profil ikut diperbarui (pembukaan tercatat)
    invalidate: CUSTOMER_KEYS,
    onSuccess: (r) => {
      setCopied(false);
      setRevealed(r.password);
    },
  });
  const regenerate = useApiMutation({
    fn: () => api(`/subscriptions/${sub.id}/pppoe-password/regenerate`, { method: "POST" }),
    invalidate: CUSTOMER_KEYS,
    success: "Password PPPoE dibuat ulang. Router/ONU belum diperbarui.",
    onSuccess: onClose,
  });
  const setManually = useApiMutation({
    fn: (value: string | null) =>
      api<{ hasPppoePassword: boolean }>(`/subscriptions/${sub.id}/pppoe-password`, { method: "PUT", body: { password: value } }),
    invalidate: CUSTOMER_KEYS,
    success: (r) => (r.hasPppoePassword ? "Password PPPoE disimpan" : "Password PPPoE dihapus"),
    onSuccess: onClose,
  });
  const busy = reveal.isPending || regenerate.isPending || setManually.isPending;

  async function copy() {
    if (revealed === null) return;
    try {
      await navigator.clipboard.writeText(revealed);
      setCopied(true);
    } catch {
      toast.error("Tidak bisa menyalin otomatis; salin manual dari kotak password.");
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Password PPPoE"
      description={
        sharedPassword
          ? `Username: ${sub.pppoeUsername}. Semua pelanggan memakai satu password bersama (Pengaturan > Password PPPoE); disimpan terenkripsi.`
          : `Username: ${sub.pppoeUsername}. Password dibuat sistem, unik per layanan, dan disimpan terenkripsi.`
      }
      footer={<Button variant="outline" onClick={onClose}>Tutup</Button>}
    >
      <div className="space-y-4">
        <div className="text-sm">
          {sub.hasPppoePassword ? (
            <p className="text-slate-700">
              {sharedPassword ? "Password bersama" : "Password dibuat sistem"}
              {sub.pppoePasswordRotatedAt ? ` (${formatDateTime(sub.pppoePasswordRotatedAt)})` : ""}.
            </p>
          ) : sharedPassword ? (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <span className="font-medium">Belum ada password tersimpan untuk layanan ini.</span> Isi password bersama di Pengaturan &gt; Password PPPoE; layanan
              lama perlu disetel owner/super admin (atur password manual di bawah).
            </p>
          ) : (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <span className="font-medium">Password lama (belum dirotasi).</span> Router/ONU masih memakai password bersama yang lama. Klik
              &quot;Buat ulang password&quot; untuk memberi password unik; tidak ada nilai yang ditampilkan sebelum itu.
            </p>
          )}
          {sub.pppoeSyncPending && (
            <p className="mt-2 flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="size-4 shrink-0" />
              Password baru belum dipasang di router/ONU. Password tidak dikirim ke router otomatis supaya PPPoE tidak putus selagi ONU
              masih memakai password lama: perbarui ONU pelanggan, lalu jalankan aksi &quot;Sinkron secret&quot; dengan opsi ganti password.
            </p>
          )}
        </div>

        {perms.canRevealPassword && sub.hasPppoePassword && (
          <div className="space-y-2">
            {revealed === null ? (
              <Button variant="outline" loading={reveal.isPending} onClick={() => reveal.mutate(undefined)} disabled={busy}>
                <Eye className="size-4" /> Lihat password
              </Button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <code className="select-all rounded-md bg-slate-100 px-3 py-1.5 font-mono text-base tracking-wide text-slate-900">{revealed}</code>
                <Button variant="outline" size="sm" onClick={() => void copy()}>
                  {copied ? "Tersalin" : "Salin"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setRevealed(null)}>
                  <EyeOff className="size-4" /> Sembunyikan
                </Button>
              </div>
            )}
            <p className="text-xs text-slate-500">Setiap kali dibuka tercatat di riwayat audit (siapa & kapan). Tersembunyi otomatis setelah 30 detik.</p>
          </div>
        )}

        {sharedPassword && perms.canRegeneratePassword && (
          <p className="text-xs text-slate-500">
            Mode password bersama: password layanan tidak dibuat ulang. Ubah password bersama di Pengaturan &gt; Password PPPoE (owner/super admin).
          </p>
        )}
        {!sharedPassword && perms.canRegeneratePassword && (
          <div className="space-y-1">
            <Button
              variant="outline"
              loading={regenerate.isPending}
              disabled={busy}
              onClick={async () => {
                const ok = await confirm({
                  title: "Buat ulang password PPPoE layanan ini?",
                  message: "Password lama di router/ONU tidak berlaku lagi setelah password baru dipasang.",
                  confirmLabel: "Buat ulang password",
                  destructive: true,
                });
                if (ok) regenerate.mutate(undefined);
              }}
            >
              <RefreshCw className="size-4" /> Buat ulang password
            </Button>
            <p className="text-xs text-slate-500">Layanan ditandai &quot;perlu diperbarui di router/ONU&quot;. Nilai baru dilihat oleh owner, super admin, atau NOC.</p>
          </div>
        )}

        {perms.canSetPasswordManually && (
          <div className="border-t border-slate-100 pt-3">
            {!showManual ? (
              <button type="button" className="text-xs text-slate-500 hover:text-slate-800 hover:underline" onClick={() => setShowManual(true)}>
                Atur password manual (khusus owner/super admin)
              </button>
            ) : (
              <div className="space-y-2">
                <Field label="Password manual" hint="4–64 karakter, tanpa spasi" error={manual && !validManual ? "Minimal 4 karakter, tanpa spasi" : undefined}>
                  {(id) => (
                    <Input id={id} type="password" value={manual} onChange={(e) => setManual(e.target.value)} autoComplete="new-password" aria-invalid={Boolean(manual) && !validManual} />
                  )}
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" loading={setManually.isPending} disabled={!validManual || busy} onClick={() => setManually.mutate(manual)}>
                    Simpan password manual
                  </Button>
                  {sub.hasPppoePassword && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-700"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await confirm({ title: "Hapus password buatan sistem?", message: "Layanan kembali memakai password lama.", confirmLabel: "Hapus password buatan", destructive: true });
                        if (ok) setManually.mutate(null);
                      }}
                    >
                      Hapus password
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
/** Tunda isolir sampai tanggal tertentu (pelanggan yang minta bayar telat). Admin & kasir. */
export function DeferIsolationDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const today = todayLocal();
  const [until, setUntil] = useState(sub.isolationDeferredUntil ?? addDays(today, 7));
  const [reason, setReason] = useState(sub.isolationDeferReason ?? "");
  const save = useApiMutation({
    fn: () => api(`/subscriptions/${sub.id}/isolation-deferral`, { method: "PUT", body: { until, reason } }),
    invalidate: CUSTOMER_KEYS,
    success: "Isolir ditunda",
    onSuccess: onClose,
  });
  const clear = useApiMutation({
    fn: () => api(`/subscriptions/${sub.id}/isolation-deferral`, { method: "DELETE" }),
    invalidate: CUSTOMER_KEYS,
    success: "Tunda isolir dibatalkan",
    onSuccess: onClose,
  });
  const problem = validateIsolationDeferral(until, today);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Tunda isolir"
      description={`Layanan ${sub.pppoeUsername}. Isolir otomatis (bila mode otomatis aktif) dilewati sampai tanggal ini; isolir manual tetap bisa dilakukan.`}
      footer={
        <>
          {sub.isolationDeferredUntil && (
            <Button variant="ghost" className="mr-auto text-red-700" loading={clear.isPending} disabled={save.isPending} onClick={() => clear.mutate(undefined)}>
              Batalkan tunda
            </Button>
          )}
          <Footer
            onClose={onClose}
            onSave={() => save.mutate(undefined)}
            loading={save.isPending}
            disabled={Boolean(problem) || reason.trim().length < 3 || clear.isPending}
            label={sub.isolationDeferredUntil ? "Ubah tunda" : "Tunda isolir"}
          />
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Tunda sampai tanggal" hint={`Maksimal ${MAX_ISOLATION_DEFERRAL_DAYS} hari dari hari ini`} error={problem ?? undefined}>
          {(id) => <Input id={id} type="date" min={today} max={addDays(today, MAX_ISOLATION_DEFERRAL_DAYS)} value={until} onChange={(e) => setUntil(e.target.value)} />}
        </Field>
        <Field label="Alasan (wajib)">
          {(id) => <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. pelanggan minta bayar setelah gajian tanggal 25" />}
        </Field>
        {sub.isolationDeferredByName && (
          <p className="text-xs text-slate-500">
            Ditunda oleh {sub.isolationDeferredByName}
            {sub.isolationDeferredAt ? ` · ${formatDateTime(sub.isolationDeferredAt)}` : ""}.
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
export function AddSubscriptionDialog({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const [form, setForm] = useState(emptySubscriptionForm);
  const save = useApiMutation({
    fn: () => api<SubscriptionSaved>(`/customers/${customer.id}/subscriptions`, { method: "POST", body: subscriptionPayload(form) }),
    invalidate: CUSTOMER_KEYS,
    success: (r) => `Layanan tambahan dibuat (username ${r.pppoeUsername})`,
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Tambah layanan"
      description={`Layanan tambahan untuk ${customer.name}. ID pelanggan tetap ${customer.code}.`}
      footer={<Footer onClose={onClose} onSave={() => save.mutate(undefined)} loading={save.isPending} disabled={!subscriptionFormValid(form)} />}
    >
      <SubscriptionFields
        form={form}
        setForm={setForm}
        location={customer.location}
        usernameHint={`Kosongkan untuk otomatis: ${customer.code} bila belum dipakai, selain itu ${customer.code}-2, -3, …`}
      />
    </Dialog>
  );
}
