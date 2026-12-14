/** Dialog aksi di profil pelanggan: ubah data, ganti paket, ubah status, pindah port, password PPPoE, layanan tambahan. */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { CUSTOMER_KEYS, packagesQuery, useApiMutation } from "../../lib/queries";
import type { Customer, SubscriptionDetail, SubscriptionSaved, SubscriptionStatus } from "../../lib/types";
import { cn } from "../../lib/utils";
import { emptyPortSelection, OdpPortPicker } from "./odp-port-picker";
import { CustomerFields, customerFormFrom, customerFormValid, customerPayload, STATUS_LABELS } from "./shared";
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
            Ubah status di sini hanya mengubah data ERP, router MikroTik tidak disentuh. Untuk isolir/buka isolir sekaligus di router, pakai tombol "Isolir sekarang" / "Buka isolir" di bagian Jaringan pada tab Layanan.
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
export function PppoePasswordDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const valid = password.length >= 4 && password.length <= 64 && /^[\x21-\x7E]+$/.test(password);
  const save = useApiMutation({
    fn: (value: string | null) =>
      api<{ hasPppoePassword: boolean }>(`/subscriptions/${sub.id}/pppoe-password`, { method: "PUT", body: { password: value } }),
    invalidate: CUSTOMER_KEYS,
    success: (r) => (r.hasPppoePassword ? "Password PPPoE disimpan" : "Password PPPoE dihapus"),
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Password PPPoE"
      description={`Username: ${sub.pppoeUsername}. Password disimpan terenkripsi dan tidak bisa ditampilkan lagi. Setelah disimpan, sinkron secret ke MikroTik diantrekan otomatis.`}
      footer={
        <>
          {sub.hasPppoePassword && (
            <Button
              variant="ghost"
              className="mr-auto text-red-700"
              onClick={() => window.confirm("Hapus password PPPoE layanan ini?") && save.mutate(null)}
              disabled={save.isPending}
            >
              Hapus password
            </Button>
          )}
          <Footer onClose={onClose} onSave={() => save.mutate(password)} loading={save.isPending} disabled={!valid} label={sub.hasPppoePassword ? "Ganti password" : "Simpan password"} />
        </>
      }
    >
      <Field label="Password baru" hint="4–64 karakter, tanpa spasi" error={password && !valid ? "Minimal 4 karakter, tanpa spasi" : undefined}>
        {(id) => (
          <div className="flex gap-2">
            <Input
              id={id}
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              aria-invalid={Boolean(password) && !valid}
            />
            <Button variant="outline" size="icon" className="h-9 w-9 shrink-0" onClick={() => setShow((v) => !v)} aria-label={show ? "Sembunyikan" : "Tampilkan"}>
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
        )}
      </Field>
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
