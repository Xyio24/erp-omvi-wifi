/**
 * Pengaturan sistem. Setiap kartu = satu kunci di tabel settings (divalidasi ulang di API).
 * Untuk menambah pengaturan baru: tambah skema di apps/api/src/routes/settings.ts + definisi SECTIONS di sini.
 */
import { buildHotspotSsid, DEFAULT_COVERAGE_SETTINGS, DEFAULT_SSID_TEMPLATE, ISOLATION_MODE_LABELS, ISOLATION_MODES, MAX_ISOLATION_DEFERRAL_DAYS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useState, type ReactNode } from "react";
import { CoverageHelp } from "../components/coverage-help";
import { Page } from "../components/layout/app-shell";
import { WhatsappStatusCard } from "../components/whatsapp-status-card";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, ErrorBlock, Field, Input, LoadingBlock, PageHeader, Select, Textarea } from "../components/ui";
import { api } from "../lib/api";
import { meQuery, settingsQuery, useApiMutation } from "../lib/queries";

type FieldDef =
  | { name: string; label: string; type: "text" | "textarea" | "time"; hint?: string }
  | { name: string; label: string; type: "number"; step?: number; hint?: string }
  | { name: string; label: string; type: "checkbox"; hint?: string }
  | { name: string; label: string; type: "numberList"; hint?: string }
  | { name: string; label: string; type: "select"; options: { value: string; label: string }[]; hint?: string };

interface Section {
  key: string;
  title: string;
  description?: string;
  fields: FieldDef[];
  /** Penjelasan tambahan di bawah deskripsi; menerima isi isian (draft) dan semua pengaturan. */
  help?: (draft: Record<string, unknown>, all: Record<string, Record<string, unknown>>) => ReactNode;
  /** Nilai bawaan bila kunci belum ada di database (pengaturan baru setelah update). */
  defaults?: Record<string, unknown>;
}

const SECTIONS: Section[] = [
  {
    key: "company",
    title: "Perusahaan",
    description: "Dipakai di template pesan ({{nama_perusahaan}}, {{info_rekening}}).",
    fields: [
      { name: "name", label: "Nama perusahaan", type: "text" },
      { name: "phone", label: "No. WhatsApp CS", type: "text" },
      {
        name: "adminWhatsapp",
        label: "No. WhatsApp admin (untuk SSID hotspot)",
        type: "text",
        hint: "Format bebas (0812…), disimpan sebagai 62812…. Kosong: SSID hotspot hanya \"OMVI\" dan muncul peringatan saat provisioning.",
      },
      { name: "bankInfo", label: "Info rekening pembayaran", type: "textarea", hint: "Contoh: BRI 1234-5678-90 a.n. Nama Pemilik" },
    ],
  },
  {
    key: "billing",
    title: "Siklus tagihan",
    description: "Prabayar bergulir seperti sheet lama: aktif → jatuh tempo lama + siklus; isolir → tanggal bayar + siklus.",
    fields: [{ name: "cycleDays", label: "Lama siklus (hari)", type: "number" }],
  },
  {
    key: "isolation",
    title: "Isolir",
    description: "Pilih cara isolir dijalankan. Perubahan mode hanya oleh Owner / Super Admin dan tercatat di audit.",
    help: (draft) => (
      <ul className="mt-2 space-y-1 text-xs text-slate-600">
        <li className={draft.mode === "manual" ? "font-medium text-slate-900" : undefined}>
          <span className="font-semibold">Manual (bawaan):</span> sistem tidak pernah mengisolir sendiri. Admin mengisolir atau membuka isolir lewat tombol di profil pelanggan
          (tercatat di riwayat isolir). Cocok bila ada pelanggan yang minta bayar telat.
        </li>
        <li className={draft.mode === "auto" ? "font-medium text-slate-900" : undefined}>
          <span className="font-semibold">Otomatis:</span> proses harian mengisolir layanan aktif yang sudah lewat jatuh tempo (ditambah toleransi hari) dan
          membuka isolir saat pembayaran. Layanan fasum dan layanan yang sedang &quot;tunda isolir&quot; dilewati.
        </li>
        <li>
          <span className="font-semibold">Tunda isolir:</span> admin atau kasir dapat menunda isolir satu layanan sampai tanggal tertentu (maksimal {MAX_ISOLATION_DEFERRAL_DAYS} hari) dari
          tab Layanan pada profil pelanggan; berlaku di kedua mode.
        </li>
      </ul>
    ),
    fields: [
      {
        name: "mode",
        label: "Mode isolir",
        type: "select",
        options: ISOLATION_MODES.map((m) => ({ value: m, label: ISOLATION_MODE_LABELS[m] })),
      },
      { name: "graceDays", label: "Toleransi sebelum isolir otomatis (hari)", type: "number", hint: "0–30. Hanya berlaku di mode otomatis." },
      { name: "isolateProfile", label: "Nama PPP profile isolir di MikroTik", type: "text" },
      { name: "graceMonths", label: "Batas isolir sebelum dicabut (bulan)", type: "number" },
      { name: "runAt", label: "Jam proses harian", type: "time" },
    ],
  },
  {
    key: "reminders",
    title: "Reminder jatuh tempo",
    fields: [
      { name: "offsetsDays", label: "Kirim H-…", type: "numberList", hint: "Pisahkan dengan koma, mis. 2, 1" },
      { name: "sendAt", label: "Jam kirim", type: "time" },
    ],
  },
  {
    key: "optical_thresholds",
    title: "Ambang redaman (NOC)",
    description: "Dipakai untuk peringatan redaman ONU (Fase 5).",
    fields: [
      { name: "rxWarnDbm", label: "Peringatan bila RX di bawah (dBm)", type: "number", step: 0.5 },
      { name: "rxCritDbm", label: "Kritis bila RX di bawah (dBm)", type: "number", step: 0.5 },
      { name: "rxHighDbm", label: "Terlalu kuat bila RX di atas (dBm)", type: "number", step: 0.5 },
      { name: "baselineDropDb", label: "Turun dari baseline instalasi (dB)", type: "number", step: 0.5 },
    ],
  },
  {
    key: "provisioning",
    title: "Provisioning ONU (ZTE C320)",
    description: "Setelah ONU dikonfigurasi, konfigurasi OLT disimpan otomatis dengan perintah write.",
    help: (draft, all) => {
      const template = String(draft.ssidTemplate ?? DEFAULT_SSID_TEMPLATE);
      const preview = buildHotspotSsid(template, { adminNumber: String(all.company?.adminWhatsapp ?? ""), customerId: "ID-PELANGGAN" });
      return (
        <p className="mt-2 text-xs text-slate-600">
          Variabel SSID: <code>{"{{nomor_admin}}"}</code> (No. WhatsApp admin di kartu Perusahaan) dan <code>{"{{id_pelanggan}}"}</code>. Contoh hasil:{" "}
          <code className="font-semibold">{preview.ssid}</code>
          {preview.warnings.length > 0 && <span className="mt-1 block text-amber-700">{preview.warnings[0]}</span>}
        </p>
      );
    },
    fields: [
      { name: "dryRun", label: "Mode uji (dry-run): tampilkan perintah tanpa eksekusi", type: "checkbox" },
      { name: "pppoeVlan", label: "VLAN PPPoE", type: "number" },
      { name: "hotspotVlan", label: "VLAN hotspot", type: "number" },
      { name: "vlanProfile", label: "VLAN profile", type: "text" },
      { name: "tcontProfile", label: "T-CONT profile", type: "text" },
      { name: "ssidTemplate", label: "Template SSID hotspot", type: "text", hint: "Tanpa spasi. Bawaan OMVI-{{nomor_admin}}." },
    ],
  },
  {
    key: "coverage",
    title: "Cek coverage lead",
    description: "Rumah calon pelanggan dianggap ter-cover bila ada ODP aktif berport kosong dalam radius ini (jarak garis lurus).",
    help: () => <CoverageHelp className="mt-2" />,
    defaults: { ...DEFAULT_COVERAGE_SETTINGS },
    fields: [
      { name: "maxDistanceM", label: "Radius maksimum ke ODP (meter)", type: "number", hint: "10–5000 m. Bawaan 250 m." },
      { name: "maxResults", label: "Jumlah ODP kandidat yang ditampilkan", type: "number", hint: "1–20. Bawaan 5." },
    ],
  },
  {
    key: "whatsapp",
    title: "WhatsApp (WAHA)",
    fields: [
      { name: "autoEnabled", label: "Aktifkan kirim otomatis", type: "checkbox" },
      { name: "minDelaySec", label: "Jeda minimum antar pesan (detik)", type: "number" },
      { name: "maxDelaySec", label: "Jeda maksimum (detik)", type: "number" },
      { name: "dailyLimit", label: "Batas pesan per hari", type: "number" },
    ],
  },
];

function SectionCard({
  section,
  value,
  canEdit,
  all,
}: {
  section: Section;
  value: Record<string, unknown>;
  canEdit: boolean;
  all: Record<string, Record<string, unknown>>;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(value);
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  const save = useApiMutation({
    fn: () => api(`/settings/${section.key}`, { method: "PUT", body: { ...value, ...draft } }),
    invalidate: [["settings"], ["whatsapp"]],
    success: `${section.title} disimpan`,
  });

  const set = (name: string, v: unknown) => setDraft((d) => ({ ...d, [name]: v }));

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{section.title}</CardTitle>
          {section.description && <p className="mt-1 text-sm text-slate-500">{section.description}</p>}
          {section.help?.(draft, all)}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        {section.fields.map((f) => {
          const v = draft[f.name];
          if (f.type === "checkbox") {
            return (
              <div key={f.name} className="sm:col-span-2">
                <Checkbox label={f.label} checked={Boolean(v)} disabled={!canEdit} onChange={(e) => set(f.name, e.target.checked)} />
                {f.hint && <p className="ml-6 mt-0.5 text-xs text-slate-500">{f.hint}</p>}
              </div>
            );
          }
          return (
            <Field key={f.name} label={f.label} hint={f.hint} className={f.type === "textarea" ? "sm:col-span-2" : undefined}>
              {(id) =>
                f.type === "textarea" ? (
                  <Textarea id={id} rows={3} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                ) : f.type === "number" ? (
                  <Input
                    id={id}
                    type="number"
                    step={f.step ?? 1}
                    disabled={!canEdit}
                    value={v === undefined || v === null ? "" : String(v)}
                    onChange={(e) => set(f.name, e.target.value === "" ? null : Number(e.target.value))}
                  />
                ) : f.type === "numberList" ? (
                  <Input
                    id={id}
                    disabled={!canEdit}
                    defaultValue={Array.isArray(v) ? v.join(", ") : ""}
                    onChange={(e) =>
                      set(
                        f.name,
                        e.target.value
                          .split(/[,\s]+/)
                          .filter(Boolean)
                          .map(Number)
                          .filter((n) => Number.isFinite(n)),
                      )
                    }
                  />
                ) : f.type === "select" ? (
                  <Select id={id} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)}>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input id={id} type={f.type} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                )
              }
            </Field>
          );
        })}
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function SettingsPage() {
  const settings = useQuery(settingsQuery);
  const me = useQuery(meQuery);
  const strategies = useQuery({
    queryKey: ["settings", "customer-id-strategies"],
    queryFn: () => api<{ key: string; label: string; description: string }[]>("/settings/customer-id-strategies"),
  });
  const canEdit = Boolean(me.data?.roles.some((r) => r === "owner" || r === "super_admin"));

  const sections: Section[] = [
    ...SECTIONS.slice(0, 1),
    {
      key: "customer_id",
      title: "Format ID pelanggan",
      description: "ID yang sudah terbit tidak pernah diubah. Ganti format hanya berlaku untuk pelanggan baru.",
      fields: [
        {
          name: "strategy",
          label: "Format aktif",
          type: "select",
          options: (strategies.data ?? []).map((s) => ({ value: s.key, label: s.label })),
          hint: strategies.data?.find((s) => s.key === settings.data?.customer_id?.strategy)?.description,
        },
      ],
    },
    ...SECTIONS.slice(1),
  ];

  return (
    <Page className="max-w-4xl">
      <PageHeader
        title="Pengaturan"
        description={canEdit ? "Perubahan tercatat di audit log." : "Hanya Owner / Super Admin yang dapat mengubah pengaturan."}
      />
      {settings.isPending || strategies.isPending ? (
        <LoadingBlock />
      ) : settings.isError ? (
        <ErrorBlock error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <div className="space-y-6">
          {sections.map((s) => {
            const value = settings.data[s.key] ?? s.defaults;
            return value ? <SectionCard key={`${s.key}:${JSON.stringify(value)}`} section={s} value={value} canEdit={canEdit} all={settings.data} /> : null;
          })}
          {/* Tepat di bawah kartu pengaturan WhatsApp (bagian terakhir) */}
          <WhatsappStatusCard />
        </div>
      )}
    </Page>
  );
}
