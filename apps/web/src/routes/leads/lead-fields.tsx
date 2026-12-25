/** Isian form lead: dipakai dialog tambah lead, halaman detail, dan form cepat sales. */
import { LEAD_SOURCE_LABELS, selectableLeadSources, type LeadScope, type LeadSource } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { mapQuery } from "../../components/board/query-helpers";
import { Field, Input, QuerySelect, Select, Textarea } from "../../components/ui";
import { packagesQuery, staffQuery } from "../../lib/queries";
import type { Lead, LeadSaved } from "../../lib/types";
import { cn, formatNumber } from "../../lib/utils";
import { LocationInput, locationFrom, type LocationValue } from "../topology/location-input";
import { formatPhone } from "./shared";

export interface LeadFormState {
  name: string;
  phone: string;
  address: string;
  location: LocationValue;
  packageId: string;
  packageInterest: string;
  requestedInstallDate: string;
  cashbackInfo: string;
  notes: string;
  source: LeadSource;
  closingByStaffId: string;
  closingByLabel: string;
}

export function emptyLeadForm(source: LeadSource): LeadFormState {
  return {
    name: "",
    phone: "",
    address: "",
    location: { raw: "", point: null },
    packageId: "",
    packageInterest: "",
    requestedInstallDate: "",
    cashbackInfo: "",
    notes: "",
    source,
    closingByStaffId: "",
    closingByLabel: "",
  };
}

export function leadFormFrom(lead: Lead): LeadFormState {
  const loc = lead.location ? locationFrom(lead.location) : { raw: lead.locationRaw ?? "", point: null };
  return {
    name: lead.name,
    phone: lead.phone ? formatPhone(lead.phone) : "",
    address: lead.address ?? "",
    location: lead.location && lead.locationRaw ? { ...loc, raw: lead.locationRaw } : loc,
    packageId: lead.packageId ?? "",
    packageInterest: lead.packageInterest ?? "",
    requestedInstallDate: lead.requestedInstallDate ?? "",
    cashbackInfo: lead.cashbackInfo ?? "",
    notes: lead.notes ?? "",
    source: lead.source,
    closingByStaffId: lead.closingByStaffId ?? "",
    closingByLabel: lead.closingByLabel ?? "",
  };
}

/**
 * Body POST/PATCH /api/leads. Sales tidak mengirim data closing (selalu dirinya).
 * Saat mengubah lead, sumber hanya dikirim bila diganti (sumber lama seperti "migrasi" tidak bisa dipilih ulang).
 */
export function leadPayload(form: LeadFormState, scope: LeadScope, original?: Lead) {
  return {
    name: form.name,
    phone: form.phone,
    address: form.address,
    location: form.location.point,
    locationRaw: form.location.raw || null,
    packageId: form.packageId || null,
    packageInterest: form.packageInterest,
    requestedInstallDate: form.requestedInstallDate || null,
    cashbackInfo: form.cashbackInfo,
    notes: form.notes,
    ...(original && original.source === form.source ? {} : { source: form.source }),
    ...(scope === "all" ? { closingByStaffId: form.closingByStaffId || null, closingByLabel: form.closingByLabel } : {}),
  };
}

/** Ringkasan coverage untuk toast setelah lead disimpan. */
export function coverageToast(r: LeadSaved): string {
  if (!r.coverage) return "Lead disimpan (tanpa titik rumah, coverage belum dicek)";
  return r.coverage.covered
    ? `Lead disimpan, ter-cover ${r.coverage.candidates.length} ODP dalam ${r.coverage.maxDistanceM} m`
    : `Lead disimpan, belum ter-cover dalam ${r.coverage.maxDistanceM} m`;
}

/** Simpan hanya bila nama terisi dan koordinat (bila diisi) terbaca. */
export function canSubmitLead(form: LeadFormState): boolean {
  return form.name.trim() !== "" && (!form.location.raw.trim() || form.location.point !== null);
}

type Setter = (update: (f: LeadFormState) => LeadFormState) => void;

/** Tata letak isian: 1 kolom (form cepat HP) atau 2 kolom mulai layar sm (dialog/halaman detail). */
type Columns = 1 | 2;
const gridClass = (columns: Columns) => cn("grid gap-4", columns === 2 && "sm:grid-cols-2");
const wideClass = (columns: Columns) => (columns === 2 ? "sm:col-span-2" : undefined);

/** Nama, WhatsApp & lokasi: isian paling penting (dipakai juga di form cepat). */
export function LeadContactFields({
  form,
  setForm,
  disabled,
  bigGpsButton,
  columns = 1,
  className,
}: {
  form: LeadFormState;
  setForm: Setter;
  disabled?: boolean;
  bigGpsButton?: boolean;
  columns?: Columns;
  className?: string;
}) {
  return (
    <div className={cn(gridClass(columns), className)}>
      <Field label="Nama calon pelanggan">
        {(id) => (
          <Input
            id={id}
            value={form.name}
            disabled={disabled}
            autoComplete="off"
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Nama sesuai KTP"
          />
        )}
      </Field>
      <Field label="No. WhatsApp" hint="Contoh: 0812-0000-0001">
        {(id) => (
          <Input
            id={id}
            value={form.phone}
            disabled={disabled}
            inputMode="tel"
            autoComplete="off"
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            placeholder="08…"
          />
        )}
      </Field>
      {disabled ? (
        <Field label="Titik rumah (koordinat)" className={wideClass(columns)}>
          {(id) => <Input id={id} value={form.location.raw || "–"} disabled />}
        </Field>
      ) : (
        <LocationInput
          label="Titik rumah (koordinat)"
          className={wideClass(columns)}
          value={form.location}
          onChange={(location) => setForm((f) => ({ ...f, location }))}
          bigGpsButton={bigGpsButton}
        />
      )}
    </div>
  );
}

/** Alamat, paket, rencana pasang, cashback, sumber, sales/closing & catatan. */
export function LeadDetailFields({
  form,
  setForm,
  scope,
  disabled,
  columns = 1,
  className,
}: {
  form: LeadFormState;
  setForm: Setter;
  scope: LeadScope;
  disabled?: boolean;
  columns?: Columns;
  className?: string;
}) {
  const pkgs = useQuery(packagesQuery);
  const staffList = useQuery({ ...staffQuery, enabled: scope === "all" });
  const set = (k: keyof LeadFormState) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const sources = selectableLeadSources(scope);
  const sourceOptions = sources.includes(form.source) ? sources : [form.source, ...sources];
  // Pilihan dari query tetap membawa keadaan memuat/galat (QuerySelect menampilkan "Coba lagi", bukan daftar kosong diam-diam)
  const packageOptions = mapQuery(pkgs, (rows) => rows.filter((p) => p.active || p.id === form.packageId));
  // Sales di urutan atas; pegawai nonaktif tetap tampil bila sudah tercatat di lead ini
  const staffOptions = mapQuery(staffList, (rows) =>
    rows
      .filter((s) => s.active !== false || s.id === form.closingByStaffId)
      .sort((a, b) => Number(b.roles.includes("sales")) - Number(a.roles.includes("sales")) || a.name.localeCompare(b.name)),
  );

  return (
    <div className={cn(gridClass(columns), className)}>
      <Field label="Alamat" className={wideClass(columns)}>
        {(id) => <Textarea id={id} rows={2} value={form.address} disabled={disabled} onChange={set("address")} placeholder="Jalan, RT/RW, patokan" />}
      </Field>
      <Field label="Paket">
        {(id, describedBy) => (
          <QuerySelect
            id={id}
            aria-describedby={describedBy}
            query={packageOptions}
            placeholder="Belum memilih paket"
            emptyLabel="Belum ada paket aktif"
            optionValue={(p) => p.id}
            optionLabel={(p) => `${p.name} · Rp ${formatNumber(p.price)}`}
            value={form.packageId}
            disabled={disabled}
            onChange={set("packageId")}
          />
        )}
      </Field>
      <Field label="Minat paket (catatan)" hint="Bila paket belum pasti">
        {(id) => <Input id={id} value={form.packageInterest} disabled={disabled} onChange={set("packageInterest")} placeholder="mis. yang paling murah" />}
      </Field>
      <Field label="Rencana tanggal pasang">
        {(id) => <Input id={id} type="date" value={form.requestedInstallDate} disabled={disabled} onChange={set("requestedInstallDate")} />}
      </Field>
      <Field label="Info cashback">
        {(id) => <Input id={id} value={form.cashbackInfo} disabled={disabled} onChange={set("cashbackInfo")} placeholder="mis. cashback 50rb bulan kedua" />}
      </Field>
      <Field label="Sumber">
        {(id) => (
          <Select id={id} value={form.source} disabled={disabled} onChange={set("source")}>
            {sourceOptions.map((s) => (
              <option key={s} value={s} disabled={!sources.includes(s)}>
                {LEAD_SOURCE_LABELS[s]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {scope === "all" && (
        <>
          <Field label="Sales / closing" hint="Sales yang tercatat bisa melihat & mengubah lead ini selama masih Baru">
            {(id, describedBy) => (
              <QuerySelect
                id={id}
                aria-describedby={describedBy}
                query={staffOptions}
                placeholder="Tanpa sales"
                emptyLabel="Belum ada pegawai"
                optionValue={(s) => s.id}
                optionLabel={(s) => `${s.name}${s.roles.includes("sales") ? "" : " (bukan sales)"}`}
                value={form.closingByStaffId}
                disabled={disabled}
                onChange={set("closingByStaffId")}
              />
            )}
          </Field>
          <Field label="Label closing (opsional)" hint='Mis. "AE 1" bila closing oleh mitra tanpa akun'>
            {(id) => <Input id={id} value={form.closingByLabel} disabled={disabled} onChange={set("closingByLabel")} />}
          </Field>
        </>
      )}
      <Field label="Catatan" className={wideClass(columns)}>
        {(id) => <Textarea id={id} rows={3} value={form.notes} disabled={disabled} onChange={set("notes")} placeholder="Patokan rumah, jam bisa dihubungi, dll." />}
      </Field>
    </div>
  );
}
