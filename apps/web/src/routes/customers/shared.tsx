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
import { Field, Input, QuerySelect, StatusGlyph, StatusTag, Textarea } from "../../components/ui";
import { meQuery, staffQuery } from "../../lib/queries";
import { FAMILY_CLASSES, FASUM_TAG, SERVICE_STATUS, type StatusFamily } from "../../lib/status";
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
    roles,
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
    /** Koreksi jatuh tempo (keputusan #53): owner & super admin. */
    canCorrectDueDate: isSuper,
    /** Aksi MikroTik (isolir, buka isolir, putus sesi, sinkron secret). Sama dengan apps/api/src/routes/network.ts. */
    canNetwork: isSuper || roles.some((x) => x === "admin" || x === "noc"),
    /** Adopsi secret lama (menambah penanda omvi: di router): NOC, owner, super admin. */
    canAdopt: isSuper || roles.includes("noc"),
    /** Modul Kasir (sama dengan API): kasir, admin, super admin & owner. */
    canPay: isSuper || roles.some((x) => x === "admin" || x === "kasir"),
  };
}

export type CustomerPermissions = ReturnType<typeof useCustomerPermissions>;

export const STATUS_LABELS: Record<SubscriptionStatus, string> = SUBSCRIPTION_STATUS_LABELS;

/**
 * Status layanan sebagai StatusTag (glyph + teks): Isolir abu tua bergembok, bukan merah (Q2), Fasum tag netral
 * di sampingnya, tunda isolir yang masih berlaku sebagai tag peringatan.
 */
export function SubscriptionStatusBadge({
  status,
  isFasum,
  deferredUntil,
  size,
}: {
  status: SubscriptionStatus | null | undefined;
  isFasum?: boolean;
  /** Tanggal tunda isolir bila masih berlaku (tag "Isolir ditunda s/d ..."). */
  deferredUntil?: string | null;
  size?: "sm" | "md";
}) {
  if (!status) return <StatusTag meta={SERVICE_STATUS.none!} size={size} />;
  return (
    <span className="inline-flex max-w-full flex-wrap gap-1">
      <StatusTag map={SERVICE_STATUS} value={status} size={size} />
      {isFasum && status !== "terminated" && <StatusTag meta={FASUM_TAG} size={size} />}
      {deferredUntil && status === "active" && <StatusTag meta={{ label: `Isolir ditunda s/d ${formatDate(deferredUntil)}`, family: "warning", glyph: "clock" }} size={size} />}
    </span>
  );
}

/** Keterangan jatuh tempo (murni, diuji): "lewat 3 hari", "hari ini", "H-2", atau null. */
export function dueNote(state: DueState, today: string, date: string | null): string | null {
  if (!date) return null;
  const days = diffDays(today, date);
  if (state === "overdue") return days === 0 ? "hari ini" : `lewat ${-days} hari`;
  if (state === "soon") return `H-${days}`;
  return null;
}

/**
 * Tanggal jatuh tempo. Lewat jatuh tempo = tint bahaya + glyph persegi, segera = tint peringatan + segitiga;
 * warna tidak pernah berdiri sendiri (keterangan "lewat N hari" / "H-n" selalu ada untuk pembaca layar).
 */
export function DueDate({ date, state, today, compact }: { date: string | null; state: DueState; today: string; compact?: boolean }) {
  if (state === "fasum") return <span className="text-sm text-ink-soft">Tanpa jatuh tempo</span>;
  if (!date) return <span className="text-ink-muted">–</span>;
  const note = dueNote(state, today, date);
  const family: StatusFamily | null = state === "overdue" ? "danger" : state === "soon" ? "warning" : null;
  return (
    <span
      className={cn(
        "inline-flex flex-wrap items-center gap-x-1.5 tabular-nums",
        family ? cn("rounded-chip px-1.5 py-0.5 font-medium", FAMILY_CLASSES[family].tag) : "text-ink",
      )}
    >
      {family && <StatusGlyph shape={family === "danger" ? "square" : "triangle"} />}
      {formatDate(date)}
      {note && <span className={cn("text-xs", compact && "sr-only sm:not-sr-only")}>{note}</span>}
    </span>
  );
}

/** Baris label–nilai untuk kartu detail (juga dipakai inventory/onu-tab). */
export function InfoRow({ label, children, mono }: { label: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={cn("min-w-0 break-words text-ink", mono && "font-mono")}>{children ?? "–"}</dd>
    </div>
  );
}

/**
 * Catatan berwarna status (peringatan, bahaya, info, netral): teks gelap di atas tint + glyph, selalu dengan
 * kalimat. Rasio: peringatan 6,84, bahaya 5,91, info 5,05, netral 16,12 (rencana 2.3).
 */
export function Notice({ tone, children, className }: { tone: "warning" | "danger" | "info" | "neutral"; children: ReactNode; className?: string }) {
  const glyph = tone === "warning" ? "triangle" : tone === "danger" ? "square" : tone === "info" ? "info" : "ring";
  return (
    <div className={cn("flex items-start gap-2 rounded-control px-3 py-2 text-sm", FAMILY_CLASSES[tone].tag, className)}>
      <StatusGlyph shape={glyph} className="mt-[5px]" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Kelas tautan/tombol teks kecil: tetap padat di desktop, 44px di layar sentuh (R-03) tanpa mengecilkan teks. */
export const TAP_LINK = "inline-flex items-center gap-1 rounded-chip text-primary-ink underline-offset-2 hover:underline hover:text-primary-active pointer-coarse:min-h-11";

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
  showErrors,
}: {
  form: CustomerFormState;
  setForm: (f: CustomerFormState) => void;
  showNik: boolean;
  /** Tampilkan pesan isian wajib (setelah pengguna mencoba menyimpan). */
  showErrors?: boolean;
}) {
  const staff = useQuery(staffQuery);
  // Pegawai nonaktif disembunyikan, kecuali yang sudah tercatat sebagai closing pelanggan ini
  const staffOptions = { ...staff, data: staff.data?.filter((s) => s.active !== false || s.id === form.closingByStaffId) };
  const set = (k: keyof CustomerFormState) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const nikDigits = form.nik.replace(/[\s.-]/g, "");
  const nikInvalid = nikDigits !== "" && !/^\d{16}$/.test(nikDigits);

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Nama pelanggan" error={showErrors && !form.name.trim() ? "Nama pelanggan wajib diisi" : undefined}>
        {(id, describedBy) => (
          <Input
            id={id}
            value={form.name}
            onChange={set("name")}
            placeholder="Nama sesuai KTP"
            autoComplete="off"
            aria-required
            aria-invalid={showErrors && !form.name.trim() ? true : undefined}
            aria-describedby={describedBy}
          />
        )}
      </Field>
      <Field label="No. WhatsApp" hint="Format bebas: 0812…, +62 812…, 812…">
        {(id, describedBy) => <Input id={id} inputMode="tel" value={form.phone} onChange={set("phone")} placeholder="0812-0000-0001" aria-describedby={describedBy} />}
      </Field>
      <Field label="Alamat" className="sm:col-span-2">
        {(id) => <Textarea id={id} rows={2} value={form.address} onChange={set("address")} placeholder="Jalan, RT/RW, patokan rumah" />}
      </Field>
      <LocationInput label="Titik rumah" value={form.location} onChange={(location) => setForm({ ...form, location })} className="sm:col-span-2" />
      {showNik && (
        <Field label="NIK (opsional)" error={nikInvalid ? "NIK harus 16 digit angka" : undefined} hint="Hanya terlihat oleh admin, kasir, super admin & owner">
          {(id, describedBy) => (
            <Input id={id} inputMode="numeric" value={form.nik} onChange={set("nik")} aria-invalid={nikInvalid} aria-describedby={describedBy} autoComplete="off" />
          )}
        </Field>
      )}
      <Field label="Closing oleh">
        {(id) => (
          <QuerySelect
            id={id}
            query={staffOptions}
            placeholder="Pilih pegawai"
            emptyLabel="Belum ada pegawai"
            optionValue={(s) => s.id}
            optionLabel={(s) => s.name}
            value={form.closingByStaffId}
            onChange={set("closingByStaffId")}
          />
        )}
      </Field>
      <Field label="Label closing" hint='Mis. "Admin", "Sales", "AE 1"'>
        {(id, describedBy) => <Input id={id} value={form.closingByLabel} onChange={set("closingByLabel")} aria-describedby={describedBy} />}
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
