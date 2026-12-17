/** Field layanan (paket, port ODP, status awal, PPPoE) + pratinjau ID pelanggan. */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { Checkbox, ErrorBlock, Field, Input, LoadingState, QuerySelect, StatusGlyph } from "../../components/ui";
import { usePppoeMode } from "../../lib/pppoe";
import { codePreviewQuery, packagesQuery } from "../../lib/queries";
import type { LatLng } from "../../lib/types";
import { cn } from "../../lib/utils";
import { emptyPortSelection, OdpPortPicker, type PortSelection } from "./odp-port-picker";
import { Notice } from "./shared";

export interface SubscriptionFormState {
  packageId: string;
  port: PortSelection;
  status: "pending_install" | "active";
  isFasum: boolean;
  psbDate: string;
  nextDueDate: string;
  pppoeUsername: string;
  pppoePassword: string;
}

export const emptySubscriptionForm = (): SubscriptionFormState => ({
  packageId: "",
  port: emptyPortSelection(),
  status: "pending_install",
  isFasum: false,
  psbDate: todayLocal(),
  nextDueDate: "",
  pppoeUsername: "",
  pppoePassword: "",
});

export function subscriptionPayload(f: SubscriptionFormState) {
  return {
    packageId: f.packageId,
    odpPortId: f.port.odpPortId,
    status: f.status,
    isFasum: f.isFasum,
    ...(f.status === "active" ? { psbDate: f.psbDate || null, nextDueDate: f.isFasum ? null : f.nextDueDate || null } : {}),
    pppoeUsername: f.pppoeUsername,
    pppoePassword: f.pppoePassword,
  };
}

export function subscriptionFormValid(f: SubscriptionFormState): boolean {
  const passwordOk = f.pppoePassword === "" || (f.pppoePassword.length >= 4 && /^[\x21-\x7E]+$/.test(f.pppoePassword));
  const usernameOk = f.pppoeUsername === "" || /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(f.pppoeUsername.trim());
  return Boolean(f.packageId && f.port.odpPortId) && passwordOk && usernameOk;
}

const INITIAL_STATUS = [
  ["pending_install", "Menunggu pasang", "Pelanggan baru; jadwal PSB menyusul"],
  ["active", "Sudah aktif", "Data pelanggan lama yang sudah terpasang"],
] as const;

export function SubscriptionFields({
  form,
  setForm,
  location,
  usernameHint,
  showErrors,
}: {
  form: SubscriptionFormState;
  setForm: (f: SubscriptionFormState) => void;
  location?: LatLng | null;
  usernameHint: string;
  /** Tampilkan pesan isian wajib (setelah pengguna mencoba menyimpan). */
  showErrors?: boolean;
}) {
  const pkgs = useQuery(packagesQuery);
  // Paket nonaktif disembunyikan, kecuali yang sedang dipilih
  const pkgOptions = { ...pkgs, data: pkgs.data?.filter((p) => p.active || p.id === form.packageId) };
  // Mode password bersama: semua layanan memakai password yang sama (Pengaturan > Password PPPoE), tidak diisi per layanan
  const sharedPassword = usePppoeMode() === "shared";
  const set = <K extends keyof SubscriptionFormState>(k: K, v: SubscriptionFormState[K]) => setForm({ ...form, [k]: v });
  const usernameInvalid = form.pppoeUsername !== "" && !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(form.pppoeUsername.trim());
  const passwordInvalid = form.pppoePassword !== "" && !(form.pppoePassword.length >= 4 && /^[\x21-\x7E]+$/.test(form.pppoePassword));
  const packageMissing = Boolean(showErrors) && !form.packageId;

  return (
    <div className="space-y-6">
      <Field label="Paket" error={packageMissing ? "Pilih paket layanan" : undefined}>
        {(id, describedBy) => (
          <QuerySelect
            id={id}
            query={pkgOptions}
            placeholder="Pilih paket"
            emptyLabel="Belum ada paket aktif"
            optionValue={(p) => p.id}
            optionLabel={(p) => `${p.name} · ${formatRupiah(p.price)}/bulan`}
            value={form.packageId}
            onChange={(e) => set("packageId", e.target.value)}
            aria-required
            aria-invalid={packageMissing || undefined}
            aria-describedby={describedBy}
          />
        )}
      </Field>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink">Port ODP</legend>
        <OdpPortPicker value={form.port} onChange={(port) => set("port", port)} location={location} showErrors={showErrors} />
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-medium text-ink">Status awal</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {INITIAL_STATUS.map(([value, label, hint]) => (
            <label
              key={value}
              className={cn(
                "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-control border px-3 py-2.5 transition-colors",
                form.status === value ? "border-primary-strong bg-primary-subtle" : "border-outline-strong hover:bg-surface-raised",
              )}
            >
              <input
                type="radio"
                name="initial-status"
                className="mt-0.5 size-5 shrink-0 accent-primary-strong"
                checked={form.status === value}
                onChange={() => set("status", value)}
              />
              <span>
                <span className="block text-sm font-medium text-ink">{label}</span>
                <span className="block text-xs text-ink-soft">{hint}</span>
              </span>
            </label>
          ))}
        </div>
        <Checkbox label="Fasum (fasilitas umum, tidak ditagih)" checked={form.isFasum} onChange={(e) => set("isFasum", e.target.checked)} />
        {form.status === "active" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tanggal PSB">{(id) => <Input id={id} type="date" value={form.psbDate} max={todayLocal()} onChange={(e) => set("psbDate", e.target.value)} />}</Field>
            {!form.isFasum && (
              <Field label="Jatuh tempo berikutnya" hint="Kosongkan untuk otomatis: hari ini + siklus tagihan">
                {(id, describedBy) => <Input id={id} type="date" value={form.nextDueDate} onChange={(e) => set("nextDueDate", e.target.value)} aria-describedby={describedBy} />}
              </Field>
            )}
          </div>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Username PPPoE" hint={usernameHint} error={usernameInvalid ? "Tanpa spasi; huruf, angka, titik, minus, _ atau @" : undefined}>
          {(id, describedBy) => (
            <Input
              id={id}
              value={form.pppoeUsername}
              onChange={(e) => set("pppoeUsername", e.target.value)}
              placeholder="otomatis"
              autoComplete="off"
              aria-invalid={usernameInvalid}
              aria-describedby={describedBy}
              className="font-mono"
            />
          )}
        </Field>
        {sharedPassword ? (
          <p className="flex items-start gap-2 self-end rounded-control bg-surface-raised px-3 py-2.5 text-sm text-ink-soft">
            {/* KeyRound = kunci: kalimat ini tentang password */}
            <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden /> Password PPPoE memakai password bersama (Pengaturan &gt; Password PPPoE).
          </p>
        ) : (
          <Field label="Password PPPoE (opsional)" hint="Disimpan terenkripsi dan tidak bisa dilihat lagi" error={passwordInvalid ? "Minimal 4 karakter, tanpa spasi" : undefined}>
            {(id, describedBy) => (
              <Input
                id={id}
                type="password"
                value={form.pppoePassword}
                onChange={(e) => set("pppoePassword", e.target.value)}
                autoComplete="new-password"
                aria-invalid={passwordInvalid}
                aria-describedby={describedBy}
              />
            )}
          </Field>
        )}
      </div>
    </div>
  );
}

/** Pratinjau ID dari strategi aktif + peringatan & tanda bentrok. */
export function CodePreviewBox({
  odpPortId,
  manualCode,
  onManualCode,
  canManual,
}: {
  odpPortId: string;
  manualCode: string;
  onManualCode: (v: string) => void;
  canManual: boolean;
}) {
  const preview = useQuery({ ...codePreviewQuery(odpPortId), enabled: Boolean(odpPortId) });
  const p = preview.data;
  const blocked = p ? p.collision || !p.portFree : false;

  return (
    <div className="space-y-3">
      {!odpPortId ? (
        <p className="text-sm text-ink-muted">Pilih port ODP dulu; ID dibuat otomatis dari kode ODP + nomor port.</p>
      ) : preview.isPending ? (
        <LoadingState label="Menyiapkan ID pelanggan…" className="py-4" />
      ) : preview.isError ? (
        <ErrorBlock error={preview.error} onRetry={() => void preview.refetch()} />
      ) : p ? (
        <>
          <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-control px-4 py-3", blocked ? "bg-danger-tint" : "bg-success-tint")}>
            <div className="min-w-0">
              <p className={cn("flex items-center gap-1.5 text-xs font-medium", blocked ? "text-danger-strong" : "text-success")}>
                <StatusGlyph shape={blocked ? "square" : "dot"} />
                {blocked ? "ID tidak bisa dipakai" : manualCode ? "ID otomatis (tidak dipakai, ID manual diisi)" : "ID pelanggan"}
              </p>
              <p className={cn("font-mono text-xl font-semibold text-ink", manualCode && "text-ink-soft line-through")}>{p.code}</p>
            </div>
            <p className="ml-auto font-mono text-xs text-ink-soft">
              {p.odpCode} · port {p.portNo}
            </p>
          </div>
          {!p.portFree && <Notice tone="danger">Port ini sudah dipakai pelanggan lain. Pilih port lain.</Notice>}
          {p.collision && p.message && <Notice tone="danger">{p.message}</Notice>}
          {p.warnings.length > 0 && (
            <Notice tone="warning">
              <ul className="space-y-1">
                {p.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Notice>
          )}
          <p className="text-xs text-ink-muted">ID dipakai sebagai username PPPoE & deskripsi ONU, tidak berubah walau pelanggan pindah port.</p>
        </>
      ) : null}

      {canManual && (
        <Field label="ID manual (khusus owner / super admin)" hint="Kosongkan untuk memakai ID otomatis. ID yang pernah dipakai tetap ditolak.">
          {(id, describedBy) => (
            <Input
              id={id}
              value={manualCode}
              onChange={(e) => onManualCode(e.target.value.trim())}
              placeholder="opsional"
              className="font-mono"
              autoComplete="off"
              maxLength={32}
              aria-describedby={describedBy}
            />
          )}
        </Field>
      )}
    </div>
  );
}
