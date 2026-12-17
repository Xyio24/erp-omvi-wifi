/**
 * Pengaturan sistem. Setiap kartu = satu kunci di tabel settings (divalidasi ulang di API).
 * Untuk menambah pengaturan baru: tambah skema di apps/api/src/routes/settings.ts + definisi SECTIONS di sini.
 */
import { buildHotspotSsid, DEFAULT_BILLING_JOBS_SETTINGS, DEFAULT_COVERAGE_SETTINGS, DEFAULT_NOC_SETTINGS, DEFAULT_SSID_TEMPLATE, DEFAULT_WORK_ORDER_SETTINGS, ISOLATION_MODE_LABELS, ISOLATION_MODES, MAX_ISOLATION_DEFERRAL_DAYS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useState, type ReactNode } from "react";
import { CoverageHelp } from "../components/coverage-help";
import { Page } from "../components/layout/app-shell";
import { CompanyLogoCard } from "../components/settings/company-logo-card";
import { PackagesCard } from "../components/settings/packages-card";
import { GenieacsSettingsCard } from "../components/settings/genieacs-card";
import { PaymentGatewayCard } from "../components/settings/payment-gateway-card";
import { PaymentInstructionsCard } from "../components/settings/payment-instructions-card";
import { PppoeSettingsCard } from "../components/settings/pppoe-card";
import { InventorySettingsCard } from "../components/settings/inventory-settings-card";
import { PortalSettingsCard } from "../components/settings/portal-settings-card";
import { WhatsappStatusCard } from "../components/whatsapp-status-card";
import { HotspotSettingsCard } from "./hotspot/settings-card";
import { AlarmSettingsCard } from "./alarms/settings-card";
import { HelpdeskSettingsCard } from "./tickets/settings-card";
import { InboxSettingsCard } from "./inbox/settings-card";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, ErrorBlock, Field, Input, LoadingBlock, PageHeader, Select, Textarea } from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { api } from "../lib/api";
import { saveMessage } from "../lib/settings-messages";
import { meQuery, routersQuery, settingsQuery, useApiMutation } from "../lib/queries";

type FieldDef =
  | { name: string; label: string; type: "text" | "textarea" | "time"; hint?: string }
  | { name: string; label: string; type: "number"; step?: number; hint?: string }
  | { name: string; label: string; type: "checkbox"; hint?: string }
  | { name: string; label: string; type: "numberList"; hint?: string }
  /** Kotak centang yang memasukkan/mengeluarkan `value` dari isian berupa daftar (mis. role). */
  | { name: string; label: string; type: "listItem"; value: string; hint?: string }
  | { name: string; label: string; type: "select"; options: { value: string; label: string }[]; hint?: string; nullable?: boolean };

interface Section {
  key: string;
  title: string;
  description?: string;
  fields: FieldDef[];
  /** Penjelasan tambahan di bawah deskripsi; menerima isi isian (draft) dan semua pengaturan. */
  help?: (draft: Record<string, unknown>, all: Record<string, Record<string, unknown>>) => ReactNode;
  /** Nilai bawaan bila kunci belum ada di database (pengaturan baru setelah update). */
  defaults?: Record<string, unknown>;
  /** Pesan konfirmasi sebelum menyimpan (null = langsung simpan), mis. saat mematikan pengaman. */
  confirmSave?: (before: Record<string, unknown>, next: Record<string, unknown>) => string | null;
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
      { name: "address", label: "Alamat perusahaan", type: "textarea", hint: "Tercetak di kuitansi (maksimal 300 karakter). Logo diunggah di kartu Logo perusahaan di bawah." },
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
      { name: "graceDays", label: "Toleransi sebelum isolir otomatis (hari)", type: "number", hint: "0–30. Berlaku di kedua mode: isolir otomatis menunggu lewat jatuh tempo + toleransi, dan daftar kandidat isolir di halaman Penagihan (mode manual) ikut bergeser." },
      { name: "isolateProfile", label: "Nama PPP profile isolir di MikroTik", type: "text" },
      { name: "graceMonths", label: "Batas isolir sebelum dicabut (bulan)", type: "number" },
      { name: "runAt", label: "Jam proses harian (lama)", type: "time", hint: "Tidak dipakai lagi: jam job isolir diatur di kartu Job harian penagihan." },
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
    key: "billing_jobs",
    title: "Job harian penagihan",
    description:
      "Worker menjalankan isolir jatuh tempo, reminder H-n, dan penghitungan kandidat cabut sekali per hari (waktu Asia/Jakarta). Riwayatnya ada di menu Penagihan › Riwayat job.",
    help: () => (
      <p className="mt-2 text-xs text-slate-600">
        Isolir hanya berjalan sendiri bila Mode isolir = Otomatis; pada mode Manual job hanya menghitung kandidat isolir untuk admin. Reminder dikirim pada jam di kartu Reminder jatuh tempo;
        selama kirim otomatis WhatsApp mati, pesannya menunggu sebagai antrean manual. Perubahan jam berlaku dalam 1 menit tanpa restart worker.
      </p>
    ),
    defaults: { ...DEFAULT_BILLING_JOBS_SETTINGS },
    fields: [
      { name: "enabled", label: "Aktifkan job harian terjadwal", type: "checkbox" },
      { name: "isolationRunAt", label: "Jam job isolir jatuh tempo", type: "time" },
      { name: "dismantleCandidateMonths", label: "Isolir lebih lama dari … bulan = kandidat cabut", type: "number" },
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
    key: "commissions",
    title: "Fee & cashback",
    description: "Nominal bawaan (rupiah). 0 = belum diisi: fee belum dicatat otomatis. Fee PSB dibagi rata ke teknisi yang bertugas.",
    defaults: { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 },
    fields: [
      { name: "psbFeePerInstall", label: "Fee PSB per pemasangan (total)", type: "number" },
      { name: "aeFeePerClosing", label: "Fee AE/sales per closing", type: "number" },
      { name: "defaultCashback", label: "Cashback pelanggan bawaan", type: "number" },
    ],
  },
  {
    key: "work_orders",
    title: "Work order",
    description: "Pesan WO yang ditugaskan dikirim ke grup WhatsApp teknisi (kirim manual/otomatis mengikuti template).",
    defaults: { ...DEFAULT_WORK_ORDER_SETTINGS },
    fields: [
      { name: "technicianGroupKey", label: "Kunci grup teknisi", type: "text", hint: "Sama dengan kunci di Pesan WhatsApp › Grup tujuan, mis. technician_group" },
      { name: "dispatchOnAssign", label: "Kirim otomatis ke grup saat WO ditugaskan", type: "checkbox" },
      {
        name: "validatorRoles",
        label: "Izinkan Admin ikut memvalidasi work order",
        type: "listItem",
        value: "admin",
        hint: "Owner dan Super Admin selalu boleh. Validasi mengaktifkan layanan, memotong stok, mencatat pembayaran & fee.",
      },
    ],
  },
  {
    key: "noc",
    title: "Poller NOC",
    description:
      "Pengumpul data OLT (SNMP) dan router MikroTik untuk menu NOC. Nonaktif secara bawaan: aktifkan setelah OID SNMP OLT diverifikasi (docs/noc-verifikasi-snmp.md). Hanya membaca perangkat.",
    fields: [
      { name: "enabled", label: "Aktifkan poller NOC", type: "checkbox", hint: "Perubahan berlaku dalam sekitar 30 detik tanpa restart." },
      { name: "onuStateIntervalSec", label: "Interval status ONU (detik)", type: "number", hint: "30–3600. Bawaan 60." },
      { name: "opticalIntervalSec", label: "Interval redaman ONU (detik)", type: "number", hint: "60–86400. Bawaan 300." },
      { name: "trafficIntervalSec", label: "Interval PPPoE & traffic (detik)", type: "number", hint: "60–3600. Bawaan 300." },
      { name: "snmpTimeoutMs", label: "Batas waktu SNMP (ms)", type: "number", hint: "500–30000. Bawaan 3000." },
      { name: "maxConcurrentDevices", label: "Perangkat diproses bersamaan", type: "number", hint: "1–16. Bawaan 2." },
      { name: "liveCharts.perUser", label: "Grafik live bersamaan per pengguna", type: "number", hint: "1–10. Bawaan 3." },
      { name: "liveCharts.total", label: "Grafik live bersamaan di seluruh server", type: "number", hint: "5–100. Bawaan 30. Melindungi koneksi Valkey dan router." },
      { name: "liveCharts.durationMinutes", label: "Lama satu grafik live (menit)", type: "number", hint: "1–30. Bawaan 5. Grafik berhenti sendiri setelah ini; berlaku untuk grafik yang dibuka berikutnya." },
    ],
    defaults: { ...DEFAULT_NOC_SETTINGS },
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

/** Pengaturan "mikrotik": mematikan dry-run berarti router benar-benar diubah (untuk router yang diizinkan live). */
const MIKROTIK_SECTION: Section = {
  key: "mikrotik",
  title: "MikroTik (aksi jaringan)",
  description:
    "Dry-run = isolir, buka isolir & sinkron secret hanya dicatat, router tidak diubah. Perintah tulis baru dikirim bila dry-run dimatikan DAN mode live router diaktifkan (menu Router MikroTik). Nyalakan kembali dry-run kapan saja untuk menghentikan semua perubahan ke router.",
  defaults: { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60 },
  fields: [
    { name: "dryRun", label: "Mode uji (dry-run): perintah hanya dicatat, router tidak diubah", type: "checkbox", hint: "Bawaan aktif. Matikan hanya setelah prasyarat router di docs/mikrotik.md selesai dan dry-run sudah diuji." },
    {
      name: "writeRateLimitPerMinute",
      label: "Batas perintah tulis per router (per menit)",
      type: "number",
      hint: "10–600. Bawaan 60. Melindungi router dari job beruntun; berlaku di job berikutnya tanpa restart worker. Voucher hotspot punya batas sendiri.",
    },
  ],
  confirmSave: (before, next) =>
    before.dryRun !== false && next.dryRun === false
      ? "Matikan dry-run MikroTik? Aksi isolir/buka isolir/sinkron secret akan benar-benar mengubah router yang mode live-nya aktif."
      : null,
};

/** Pengaturan "zte": kill switch aksi tulis ke OLT. Live juga butuh saklar per OLT (Topologi › OLT). */
const ZTE_SECTION: Section = {
  key: "zte",
  title: "OLT ZTE (provisioning & aksi ONU)",
  description:
    "Dry-run = provisioning ONU, reboot, ganti WiFi, hapus ONU dan rotasi password PPPoE hanya dicatat (perintah ditampilkan), OLT tidak diubah. Scan ONU baru dan tes koneksi tetap membaca OLT. Perintah tulis baru dikirim bila dry-run dimatikan DAN mode live OLT diaktifkan (menu Topologi). Nyalakan kembali dry-run kapan saja untuk menghentikan semua perubahan ke OLT. Ini satu-satunya saklar dry-run global untuk OLT.",
  defaults: { dryRun: true },
  fields: [
    { name: "dryRun", label: "Mode uji (dry-run): perintah hanya dicatat, OLT tidak diubah", type: "checkbox", hint: "Bawaan aktif. Matikan hanya setelah dry-run diuji dan perintah template diverifikasi di OLT sungguhan." },
  ],
  confirmSave: (before, next) =>
    before.dryRun !== false && next.dryRun === false
      ? "Matikan dry-run OLT ZTE? Aksi provisioning/reboot/WiFi/rotasi akan benar-benar mengubah OLT yang mode live-nya aktif."
      : null,
};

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
  const { confirm } = useConfirm();
  const save = useApiMutation({
    fn: async () => {
      const message = section.confirmSave?.(value, draft);
      if (message && !(await confirm({ title: "Simpan perubahan ini?", message, confirmLabel: "Simpan perubahan", destructive: true }))) throw new Error("Dibatalkan");
      return api(`/settings/${section.key}`, { method: "PUT", body: { ...value, ...draft } });
    },
    invalidate: [["settings"], ["whatsapp"], ["network"]],
    success: (r) => saveMessage(section.title, r),
  });

  // Nama kolom "induk.anak" (mis. liveCharts.perUser) menunjuk objek bersarang satu tingkat
  const read = (name: string): unknown => {
    const [head, child] = name.split(".");
    return child === undefined ? draft[name] : (draft[head!] as Record<string, unknown> | undefined)?.[child];
  };
  const set = (name: string, v: unknown) =>
    setDraft((d) => {
      const [head, child] = name.split(".");
      if (child === undefined) return { ...d, [name]: v };
      return { ...d, [head!]: { ...((d[head!] as Record<string, unknown> | undefined) ?? {}), [child]: v } };
    });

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
          const v = read(f.name);
          if (f.type === "listItem") {
            const list = Array.isArray(v) ? (v as string[]) : [];
            return (
              <div key={f.name} className="sm:col-span-2">
                <Checkbox
                  label={f.label}
                  checked={list.includes(f.value)}
                  disabled={!canEdit}
                  onChange={(e) => set(f.name, e.target.checked ? [...list.filter((x) => x !== f.value), f.value] : list.filter((x) => x !== f.value))}
                />
                {f.hint && <p className="ml-6 mt-0.5 text-xs text-slate-500">{f.hint}</p>}
              </div>
            );
          }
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
                  <Select id={id} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, f.nullable && e.target.value === "" ? null : e.target.value)}>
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
  const routers = useQuery({ ...routersQuery, retry: false });
  const canEdit = Boolean(me.data?.roles.some((r) => r === "owner" || r === "super_admin"));
  // Cara pembayaran (halaman publik) juga boleh diubah admin
  const canEditPayment = canEdit || Boolean(me.data?.roles.includes("admin"));
  // Paket layanan (#145): admin ke atas boleh mengelola (sama dengan POST/PATCH /api/packages)
  const canEditPackages = canEditPayment;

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
    {
      ...MIKROTIK_SECTION,
      fields: [
        ...MIKROTIK_SECTION.fields,
        {
          name: "defaultRouterId",
          label: "Router PPPoE bawaan",
          type: "select",
          nullable: true,
          options: [
            { value: "", label: "Otomatis (satu-satunya router PPPoE aktif)" },
            ...(routers.data ?? []).filter((r) => r.role === "pppoe_server" && r.active).map((r) => ({ value: r.id, label: r.name })),
          ],
          hint: "Wajib dipilih bila ada lebih dari satu router PPPoE aktif.",
        },
      ],
    },
    ZTE_SECTION,
  ];

  return (
    <Page className="max-w-4xl">
      <PageHeader
        title="Pengaturan"
        description={canEdit ? "Perubahan tercatat di audit log." : "Hanya Owner / Super Admin yang dapat mengubah pengaturan (admin: hanya cara pembayaran)."}
      />
      {settings.isPending || strategies.isPending ? (
        <LoadingBlock />
      ) : settings.isError ? (
        <ErrorBlock error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <div className="space-y-6">
          {sections.map((s, i) => {
            // Kolom baru yang belum tersimpan di database memakai nilai bawaan section (mis. batas tulis router)
            const stored = settings.data[s.key];
            const value = stored ? { ...s.defaults, ...stored } : s.defaults;
            return (
              <div key={s.key} className="space-y-6">
                {value ? <SectionCard key={`${s.key}:${JSON.stringify(value)}`} section={s} value={value} canEdit={canEdit} all={settings.data} /> : null}
                {i === 0 && <CompanyLogoCard canEdit={canEdit} />}
                {i === 0 && <PaymentInstructionsCard key={JSON.stringify(settings.data.payment_instructions)} value={settings.data.payment_instructions} canEdit={canEditPayment} />}
              </div>
            );
          })}
          <PackagesCard canEdit={canEditPackages} />
          <GenieacsSettingsCard key={JSON.stringify(settings.data.genieacs ?? null)} value={settings.data.genieacs} canEdit={canEdit} />
          <PaymentGatewayCard key={JSON.stringify(settings.data.payment_gateway ?? null)} value={settings.data.payment_gateway} canEdit={canEdit} />
          <HelpdeskSettingsCard key={JSON.stringify(settings.data.helpdesk ?? null)} value={settings.data.helpdesk} canEdit={canEdit} />
          <HotspotSettingsCard key={JSON.stringify(settings.data.hotspot ?? null)} value={settings.data.hotspot} canEdit={canEdit} routers={routers.data ?? []} />
          <AlarmSettingsCard key={JSON.stringify(settings.data.alarms ?? null)} value={settings.data.alarms} canEdit={canEdit} />
          <InboxSettingsCard key={JSON.stringify(settings.data.inbox ?? null)} value={settings.data.inbox} canEdit={canEdit} />
          <PppoeSettingsCard key={JSON.stringify(settings.data.pppoe ?? null)} value={settings.data.pppoe} canEdit={canEdit} />
          <InventorySettingsCard key={JSON.stringify(settings.data.inventory ?? null)} value={settings.data.inventory} canEdit={canEdit} />
          <PortalSettingsCard key={JSON.stringify(settings.data.portal ?? null)} value={settings.data.portal} canEdit={canEdit} />
          {/* Tepat di bawah kartu pengaturan WhatsApp (bagian terakhir) */}
          <WhatsappStatusCard />
        </div>
      )}
    </Page>
  );
}
