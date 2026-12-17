/** Field layanan (paket, port ODP, status awal, PPPoE) + pratinjau ID pelanggan. */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, BadgeCheck, KeyRound } from "lucide-react";
import { Checkbox, Field, Input, Select, Spinner } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { usePppoeMode } from "../../lib/pppoe";
import { codePreviewQuery, packagesQuery } from "../../lib/queries";
import type { LatLng } from "../../lib/types";
import { cn } from "../../lib/utils";
import { emptyPortSelection, OdpPortPicker, type PortSelection } from "./odp-port-picker";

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

export function SubscriptionFields({
  form,
  setForm,
  location,
  usernameHint,
}: {
  form: SubscriptionFormState;
  setForm: (f: SubscriptionFormState) => void;
  location?: LatLng | null;
  usernameHint: string;
}) {
  const pkgs = useQuery(packagesQuery);
  // Mode password bersama: semua layanan memakai password yang sama (Pengaturan > Password PPPoE), tidak diisi per layanan
  const sharedPassword = usePppoeMode() === "shared";
  const set = <K extends keyof SubscriptionFormState>(k: K, v: SubscriptionFormState[K]) => setForm({ ...form, [k]: v });
  const usernameInvalid = form.pppoeUsername !== "" && !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(form.pppoeUsername.trim());
  const passwordInvalid = form.pppoePassword !== "" && !(form.pppoePassword.length >= 4 && /^[\x21-\x7E]+$/.test(form.pppoePassword));

  return (
    <div className="space-y-4">
      <Field label="Paket">
        {(id) => (
          <Select id={id} value={form.packageId} onChange={(e) => set("packageId", e.target.value)}>
            <option value="">— pilih paket —</option>
            {(pkgs.data ?? [])
              .filter((p) => p.active || p.id === form.packageId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {formatRupiah(p.price)}/bulan
                </option>
              ))}
          </Select>
        )}
      </Field>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">Port ODP</legend>
        <OdpPortPicker value={form.port} onChange={(port) => set("port", port)} location={location} />
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-medium text-slate-700">Status awal</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ["pending_install", "Menunggu pasang", "Pelanggan baru; jadwal PSB menyusul"],
              ["active", "Sudah aktif", "Data pelanggan lama yang sudah terpasang"],
            ] as const
          ).map(([value, label, hint]) => (
            <label
              key={value}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                form.status === value ? "border-brand-600 bg-brand-50" : "border-slate-200 hover:bg-slate-50",
              )}
            >
              <input
                type="radio"
                name="initial-status"
                className="mt-0.5 accent-brand-700"
                checked={form.status === value}
                onChange={() => set("status", value)}
              />
              <span>
                <span className="block text-sm font-medium text-slate-800">{label}</span>
                <span className="block text-xs text-slate-500">{hint}</span>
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
                {(id) => <Input id={id} type="date" value={form.nextDueDate} onChange={(e) => set("nextDueDate", e.target.value)} />}
              </Field>
            )}
          </div>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Username PPPoE" hint={usernameHint} error={usernameInvalid ? "Tanpa spasi; huruf, angka, titik, minus, _ atau @" : undefined}>
          {(id) => (
            <Input
              id={id}
              value={form.pppoeUsername}
              onChange={(e) => set("pppoeUsername", e.target.value)}
              placeholder="otomatis"
              autoComplete="off"
              aria-invalid={usernameInvalid}
              className="font-mono"
            />
          )}
        </Field>
        {sharedPassword ? (
          <p className="flex items-start gap-1.5 self-end rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            <KeyRound className="mt-0.5 size-3.5 shrink-0" /> Password PPPoE memakai password bersama (Pengaturan &gt; Password PPPoE).
          </p>
        ) : (
        <Field
          label={
            <span className="inline-flex items-center gap-1">
              <KeyRound className="size-3.5" /> Password PPPoE (opsional)
            </span>
          }
          hint="Disimpan terenkripsi dan tidak bisa dilihat lagi"
          error={passwordInvalid ? "Minimal 4 karakter, tanpa spasi" : undefined}
        >
          {(id) => (
            <Input
              id={id}
              type="password"
              value={form.pppoePassword}
              onChange={(e) => set("pppoePassword", e.target.value)}
              autoComplete="new-password"
              aria-invalid={passwordInvalid}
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

  return (
    <div className="space-y-3">
      {!odpPortId ? (
        <p className="text-sm text-slate-500">Pilih port ODP dulu; ID dibuat otomatis dari kode ODP + nomor port.</p>
      ) : preview.isPending ? (
        <Spinner />
      ) : preview.isError ? (
        <p className="text-sm text-red-700">{errorMessage(preview.error)}</p>
      ) : p ? (
        <>
          <div
            className={cn(
              "flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3",
              p.collision || !p.portFree ? "border-red-200 bg-red-50" : "border-green-200 bg-green-50",
            )}
          >
            {p.collision || !p.portFree ? <AlertTriangle className="size-5 text-red-600" /> : <BadgeCheck className="size-5 text-green-600" />}
            <div>
              <p className="text-xs text-slate-500">ID pelanggan {manualCode ? "(otomatis, tidak dipakai)" : ""}</p>
              <p className={cn("font-mono text-xl font-semibold", manualCode && "text-slate-400 line-through")}>{p.code}</p>
            </div>
            <p className="ml-auto text-xs text-slate-500">
              {p.odpCode} · port {p.portNo}
            </p>
          </div>
          {!p.portFree && <p className="text-sm text-red-700">Port ini sudah dipakai pelanggan lain. Pilih port lain.</p>}
          {p.collision && p.message && <p className="text-sm text-red-700">{p.message}</p>}
          {p.warnings.length > 0 && (
            <ul className="space-y-1 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {p.warnings.map((w) => (
                <li key={w} className="flex gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-slate-500">ID dipakai sebagai username PPPoE & deskripsi ONU, tidak berubah walau pelanggan pindah port.</p>
        </>
      ) : null}

      {canManual && (
        <Field label="ID manual (khusus owner / super admin)" hint="Kosongkan untuk memakai ID otomatis. ID yang pernah dipakai tetap ditolak.">
          {(id) => (
            <Input
              id={id}
              value={manualCode}
              onChange={(e) => onManualCode(e.target.value.trim())}
              placeholder="opsional"
              className="font-mono"
              autoComplete="off"
              maxLength={32}
            />
          )}
        </Field>
      )}
    </div>
  );
}
