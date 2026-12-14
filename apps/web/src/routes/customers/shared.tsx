/** Komponen & helper bersama halaman pelanggan (daftar, profil, form). */
import {
  canDeferIsolation,
  canReadCustomers,
  canRegeneratePppoePassword,
  canRevealPppoePassword,
  canViewCustomerFinance,
  canViewNik,
  canWriteCustomers,
  diffDays,
  SUBSCRIPTION_STATUS_LABELS,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Badge, Field, Input, Select, Textarea } from "../../components/ui";
import { meQuery, staffQuery } from "../../lib/queries";
import type { Customer, DueState, StaffRole, SubscriptionStatus } from "../../lib/types";
import { cn, formatDate, formatPhone } from "../../lib/utils";
import { LocationInput, locationFrom, type LocationValue } from "../topology/location-input";

/**
 * Hak akses di sisi UI (server tetap memeriksa ulang). Aturannya dari @omvi/core (customer-access.ts),
 * sama dengan yang dipakai apps/api/src/routes/customers.ts.
 */
export function useCustomerPermissions() {
  const me = useQuery(meQuery);
  const roles: StaffRole[] = me.data?.roles ?? [];
  const isSuper = roles.some((x) => x === "owner" || x === "super_admin");
  return {
    canRead: canReadCustomers(roles),
    canWrite: canWriteCustomers(roles),
    canSeeNik: canViewNik(roles),
    /** Sales membaca profil tanpa tagihan, riwayat isolir, lampiran & audit. */
    canSeeFinance: canViewCustomerFinance(roles),
    canRevealPassword: canRevealPppoePassword(roles),
    canRegeneratePassword: canRegeneratePppoePassword(roles),
    canDeferIsolation: canDeferIsolation(roles),
    /** Menimpa password PPPoE secara manual hanya untuk owner/super_admin. */
    canSetPasswordManually: isSuper,
    canManualCode: isSuper,
    /** Aksi MikroTik (isolir, buka isolir, putus sesi, sinkron secret). Sama dengan apps/api/src/routes/network.ts. */
    canNetwork: isSuper || roles.some((x) => x === "admin" || x === "noc"),
    /** Adopsi secret lama (menambah penanda omvi: di router): NOC, owner, super admin. */
    canAdopt: isSuper || roles.includes("noc"),
  };
}

export const STATUS_LABELS: Record<SubscriptionStatus, string> = SUBSCRIPTION_STATUS_LABELS;

const STATUS_TONES: Record<SubscriptionStatus, "green" | "red" | "amber" | "purple" | "slate"> = {
  active: "green",
  isolated: "red",
  pending_install: "amber",
  suspended: "purple",
  terminated: "slate",
};

export function SubscriptionStatusBadge({
  status,
  isFasum,
  deferredUntil,
}: {
  status: SubscriptionStatus | null | undefined;
  isFasum?: boolean;
  /** Tanggal tunda isolir bila masih berlaku (badge "Ditunda s/d ..."). */
  deferredUntil?: string | null;
}) {
  if (!status) return <Badge tone="slate">Tanpa layanan</Badge>;
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge>
      {isFasum && status !== "terminated" && <Badge tone="blue">Fasum</Badge>}
      {deferredUntil && status === "active" && <Badge tone="amber">Isolir ditunda s/d {formatDate(deferredUntil)}</Badge>}
    </span>
  );
}

/** Tanggal jatuh tempo dengan penanda lewat / segera jatuh tempo. */
export function DueDate({ date, state, today, compact }: { date: string | null; state: DueState; today: string; compact?: boolean }) {
  if (state === "fasum") return <span className="text-sm text-blue-700">Tanpa jatuh tempo</span>;
  if (!date) return <span className="text-slate-400">–</span>;
  const days = diffDays(today, date);
  const note =
    state === "overdue" ? (days === 0 ? "hari ini" : `lewat ${-days} hari`) : state === "soon" ? `H-${days}` : null;
  return (
    <span
      className={cn(
        "inline-flex flex-wrap items-baseline gap-x-1.5 rounded px-1.5 py-0.5 tabular-nums",
        state === "overdue" && "bg-red-50 font-medium text-red-700",
        state === "soon" && "bg-amber-50 font-medium text-amber-800",
        state === "none" && "text-slate-500",
      )}
    >
      {formatDate(date)}
      {note && <span className={cn("text-xs", compact && "sr-only sm:not-sr-only")}>{note}</span>}
    </span>
  );
}

/** Baris label–nilai untuk kartu detail. */
export function InfoRow({ label, children, mono }: { label: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className={cn("min-w-0 break-words text-slate-900", mono && "font-mono")}>{children ?? "–"}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Form data pelanggan (dipakai halaman tambah & dialog ubah)
// ---------------------------------------------------------------------------
export interface CustomerFormState {
  name: string;
  phone: string;
  address: string;
  location: LocationValue;
  nik: string;
  closingByStaffId: string;
  closingByLabel: string;
  cashbackProgram: string;
  notes: string;
}

export const emptyCustomerForm = (): CustomerFormState => ({
  name: "",
  phone: "",
  address: "",
  location: { raw: "", point: null },
  nik: "",
  closingByStaffId: "",
  closingByLabel: "",
  cashbackProgram: "",
  notes: "",
});

export function customerFormFrom(c: Customer): CustomerFormState {
  const loc = c.location ? { ...locationFrom(c.location), raw: c.locationRaw || locationFrom(c.location).raw } : { raw: c.locationRaw ?? "", point: null };
  return {
    name: c.name,
    phone: c.phone ? formatPhone(c.phone) : "",
    address: c.address ?? "",
    location: loc,
    nik: c.nik ?? "",
    closingByStaffId: c.closingByStaffId ?? "",
    closingByLabel: c.closingByLabel ?? "",
    cashbackProgram: c.cashbackProgram ?? "",
    notes: c.notes ?? "",
  };
}

/** Body API. NIK hanya dikirim oleh role yang berhak (agar tidak menghapus NIK yang tidak terlihat). */
export function customerPayload(f: CustomerFormState, includeNik: boolean) {
  return {
    name: f.name,
    phone: f.phone,
    address: f.address,
    location: f.location.point,
    locationRaw: f.location.raw || null,
    ...(includeNik ? { nik: f.nik } : {}),
    closingByStaffId: f.closingByStaffId || null,
    closingByLabel: f.closingByLabel,
    cashbackProgram: f.cashbackProgram,
    notes: f.notes,
  };
}

export function CustomerFields({
  form,
  setForm,
  showNik,
}: {
  form: CustomerFormState;
  setForm: (f: CustomerFormState) => void;
  showNik: boolean;
}) {
  const staff = useQuery(staffQuery);
  const set = (k: keyof CustomerFormState) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const nikDigits = form.nik.replace(/[\s.-]/g, "");
  const nikInvalid = nikDigits !== "" && !/^\d{16}$/.test(nikDigits);

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Nama pelanggan">
        {(id) => <Input id={id} value={form.name} onChange={set("name")} placeholder="Nama sesuai KTP" autoComplete="off" />}
      </Field>
      <Field label="No. WhatsApp" hint="Format bebas: 0812…, +62 812…, 812…">
        {(id) => <Input id={id} inputMode="tel" value={form.phone} onChange={set("phone")} placeholder="0812-0000-0001" />}
      </Field>
      <Field label="Alamat" className="sm:col-span-2">
        {(id) => <Textarea id={id} rows={2} value={form.address} onChange={set("address")} placeholder="Jalan, RT/RW, patokan rumah" />}
      </Field>
      <LocationInput label="Titik rumah" value={form.location} onChange={(location) => setForm({ ...form, location })} className="sm:col-span-2" />
      {showNik && (
        <Field label="NIK (opsional)" error={nikInvalid ? "NIK harus 16 digit angka" : undefined} hint="Hanya terlihat oleh admin, kasir, super admin & owner">
          {(id) => <Input id={id} inputMode="numeric" value={form.nik} onChange={set("nik")} aria-invalid={nikInvalid} autoComplete="off" />}
        </Field>
      )}
      <Field label="Closing oleh">
        {(id) => (
          <Select id={id} value={form.closingByStaffId} onChange={set("closingByStaffId")}>
            <option value="">— pilih pegawai —</option>
            {(staff.data ?? [])
              .filter((s) => s.active !== false || s.id === form.closingByStaffId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </Select>
        )}
      </Field>
      <Field label="Label closing" hint='Mis. "Admin", "Sales", "AE 1"'>
        {(id) => <Input id={id} value={form.closingByLabel} onChange={set("closingByLabel")} />}
      </Field>
      <Field label="Program cashback">{(id) => <Input id={id} value={form.cashbackProgram} onChange={set("cashbackProgram")} />}</Field>
      <Field label="Catatan" className="sm:col-span-2">
        {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={set("notes")} />}
      </Field>
    </div>
  );
}

/** Validasi ringan di sisi UI sebelum kirim (server tetap memvalidasi). */
export function customerFormValid(f: CustomerFormState): boolean {
  const nik = f.nik.replace(/[\s.-]/g, "");
  return f.name.trim().length > 0 && (nik === "" || /^\d{16}$/.test(nik)) && !(f.location.raw && !f.location.point);
}
