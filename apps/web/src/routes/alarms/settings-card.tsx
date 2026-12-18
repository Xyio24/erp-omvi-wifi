/**
 * Blok Pengaturan › Jaringan & pengaman › Alarm NOC: debounce, korelasi, tiket otomatis, dan notifikasi grup NOC.
 * Memakai SettingsBlock (judul h3 di bawah h2 bagian) dan bilah simpan per blok yang hanya tampil bila ada perubahan.
 */
import { ALARM_ACTION_SCOPES, ALARM_SCOPE_LABELS, DEFAULT_ALARM_SETTINGS, type AlarmSettings } from "@omvi/core";
import { useState } from "react";
import { blockDomId } from "../../components/settings/anchors";
import { SaveBar, SettingsBlock } from "../../components/settings/settings-layout";
import { Checkbox, Field, Input, StatusTag } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

type Scope = (typeof ALARM_ACTION_SCOPES)[number];

/** Batas setiap isian angka (sama dengan skema setting "alarms" di API). */
const NUMBER_LIMITS: Partial<Record<keyof AlarmSettings, { label: string; min: number; max: number; hint: string }>> = {
  debounceCycles: { label: "Siklus sebelum alarm muncul", min: 1, max: 10, hint: "Sampel baru berturut-turut yang bermasalah (bawaan 2)." },
  clearCycles: { label: "Siklus sebelum alarm padam", min: 1, max: 10, hint: "Sampel baik berturut-turut (bawaan 2)." },
  correlationPercent: { label: "Ambang korelasi (%)", min: 50, max: 100, hint: "Persentase ONU aktif yang LOS bersamaan agar ODP/RK/PON dinyatakan putus (bawaan 80)." },
  minOnus: { label: "Minimal ONU aktif", min: 2, max: 50, hint: "Di bawah jumlah ini tidak ada korelasi, hanya alarm ONU." },
  autoTicketDelayMinutes: { label: "Tunda tiket (menit)", min: 0, max: 1440, hint: "Alarm harus terbuka selama ini sebelum tiket dibuat." },
  notifyMinIntervalMinutes: { label: "Jeda minimal pesan per lokasi (menit)", min: 1, max: 1440, hint: "Satu lokasi (mis. satu ODP) paling banyak satu pesan per jeda ini." },
  digestThreshold: { label: "Ringkasan bila alarm sekaligus ≥", min: 2, max: 50, hint: "Banyak alarm dalam satu siklus dikirim sebagai satu pesan ringkasan." },
};

/** Alasan Simpan belum bisa dipakai (angka di luar batas). Murni. */
export function alarmSettingsProblem(d: AlarmSettings): string | null {
  for (const [key, lim] of Object.entries(NUMBER_LIMITS) as [keyof AlarmSettings, { label: string; min: number; max: number }][]) {
    const v = d[key] as number;
    if (!Number.isInteger(v) || v < lim.min || v > lim.max) return `${lim.label}: isi bilangan bulat ${lim.min} sampai ${lim.max}`;
  }
  return null;
}

function ScopeChecks({ legend, hint, value, onChange, disabled }: { legend: string; hint: string; value: Scope[]; onChange: (v: Scope[]) => void; disabled: boolean }) {
  return (
    <fieldset className="space-y-1.5 sm:col-span-2">
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {ALARM_ACTION_SCOPES.map((s) => (
          <Checkbox
            key={s}
            label={ALARM_SCOPE_LABELS[s]}
            disabled={disabled}
            checked={value.includes(s)}
            onChange={(e) => onChange(e.target.checked ? [...value, s] : value.filter((x) => x !== s))}
          />
        ))}
      </div>
      <p className="text-xs text-ink-muted">{hint}</p>
    </fieldset>
  );
}

export function AlarmSettingsCard({ value, canEdit }: { value: Partial<AlarmSettings> | undefined; canEdit: boolean }) {
  const initial: AlarmSettings = { ...DEFAULT_ALARM_SETTINGS, ...value };
  const [draft, setDraft] = useState<AlarmSettings>(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useApiMutation({
    fn: () => api("/settings/alarms", { method: "PUT", body: draft }),
    invalidate: [["settings"], ["alarms"]],
    success: "Pengaturan alarm disimpan",
  });
  const num = (key: keyof AlarmSettings) => {
    const lim = NUMBER_LIMITS[key]!;
    return (
      <Field label={lim.label} hint={lim.hint}>
        {(id, describedBy) => (
          <Input
            id={id}
            type="number"
            min={lim.min}
            max={lim.max}
            aria-describedby={describedBy}
            disabled={!canEdit}
            value={draft[key] as number}
            onChange={(e) => setDraft((d) => ({ ...d, [key]: Number(e.target.value) }))}
            className="scroll-mb-24"
          />
        )}
      </Field>
    );
  };
  return (
    <SettingsBlock
      id={blockDomId("alarms")}
      title="Alarm NOC"
      status={<StatusTag meta={initial.enabled ? { label: "Mesin alarm aktif", family: "success" } : { label: "Mesin alarm mati", family: "neutral" }} />}
      description={
        <>
          Mesin alarm membaca data poller NOC (aktifkan di blok Poller NOC). Alarm ONU baru muncul setelah beberapa siklus poll berturut-turut dan padam setelah beberapa siklus baik,
          supaya gangguan putus-nyambung tidak membanjiri NOC. Bila banyak ONU di satu ODP/RK/PON LOS bersamaan, yang muncul satu alarm lokasi, bukan puluhan alarm ONU.
        </>
      }
      saveBar={
        canEdit && (
          <SaveBar
            blockKey="alarms"
            dirty={dirty}
            saving={save.isPending}
            problem={alarmSettingsProblem(draft)}
            saveLabel="Simpan alarm"
            onSave={() => save.mutate(undefined)}
            onReset={() => setDraft(initial)}
          />
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Checkbox label="Mesin alarm aktif" disabled={!canEdit} checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} />
        </div>
        {num("debounceCycles")}
        {num("clearCycles")}
        {num("correlationPercent")}
        {num("minOnus")}
        <ScopeChecks
          legend="Tiket otomatis untuk lingkup"
          hint="Satu tiket per gangguan (alarm akar). Alarm ONU di bawahnya ikut tiket yang sama. Alarm dalam pemeliharaan terencana tidak dibuatkan tiket."
          value={draft.autoTicketScopes}
          onChange={(v) => setDraft((d) => ({ ...d, autoTicketScopes: v }))}
          disabled={!canEdit}
        />
        {num("autoTicketDelayMinutes")}
        <div className="flex items-end pb-1">
          <Checkbox
            label="Selesaikan tiket otomatis saat semua alarm pulih"
            disabled={!canEdit}
            checked={draft.autoResolveTicket}
            onChange={(e) => setDraft((d) => ({ ...d, autoResolveTicket: e.target.checked }))}
          />
        </div>
        <ScopeChecks
          legend="Umumkan ke grup WhatsApp NOC untuk lingkup"
          hint="Pesan ALARM_NOC / ALARM_NOC_PULIH. Selama kirim otomatis WhatsApp mati, pesan menunggu di menu Pesan WhatsApp (status ditahan)."
          value={draft.notifyScopes}
          onChange={(v) => setDraft((d) => ({ ...d, notifyScopes: v }))}
          disabled={!canEdit}
        />
        {num("notifyMinIntervalMinutes")}
        {num("digestThreshold")}
      </div>
    </SettingsBlock>
  );
}
