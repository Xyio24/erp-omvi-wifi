/**
 * Pengaturan sistem, 8 bagian (Q3b): Perusahaan & merek, Tagihan & isolir, Paket layanan, Jaringan & pengaman,
 * WhatsApp, Pembayaran, Inventaris, Portal. Setiap blok = satu kunci di tabel settings (divalidasi ulang di API).
 * Untuk menambah pengaturan baru: tambah skema di apps/api/src/routes/settings.ts + definisi di FORM_BLOCKS di sini,
 * lalu taruh blok itu di bagian yang cocok di SettingsPage.
 */
import { buildHotspotSsid, DEFAULT_BILLING_JOBS_SETTINGS, DEFAULT_COVERAGE_SETTINGS, DEFAULT_NOC_SETTINGS, DEFAULT_SSID_TEMPLATE, DEFAULT_WORK_ORDER_SETTINGS, ISOLATION_MODE_LABELS, ISOLATION_MODES, MAX_ISOLATION_DEFERRAL_DAYS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CoverageHelp } from "../components/coverage-help";
import { Page } from "../components/layout/app-shell";
import { blockDomId } from "../components/settings/anchors";
import { CompanyLogoCard } from "../components/settings/company-logo-card";
import { GenieacsSettingsCard } from "../components/settings/genieacs-card";
import { InventorySettingsCard } from "../components/settings/inventory-settings-card";
import { LiveSwitchesBlock } from "../components/settings/live-switches";
import { PackagesCard } from "../components/settings/packages-card";
import { PaymentGatewayCard } from "../components/settings/payment-gateway-card";
import { PaymentInstructionsCard } from "../components/settings/payment-instructions-card";
import { PortalSettingsCard } from "../components/settings/portal-settings-card";
import { PppoeSettingsCard } from "../components/settings/pppoe-card";
import { jumpToSettings, SaveBar, SettingsBlock, SettingsDirtyProvider, SettingsIndex, SettingsSection } from "../components/settings/settings-layout";
import { NocReportCard } from "../components/settings/noc-report-card";
import { WaGroupsCards } from "../components/settings/wa-groups-card";
import { WhatsappStatusCard } from "../components/whatsapp-status-card";
import { HotspotSettingsCard } from "./hotspot/settings-card";
import { AlarmSettingsCard } from "./alarms/settings-card";
import { HelpdeskSettingsCard } from "./tickets/settings-card";
import { InboxSettingsCard } from "./inbox/settings-card";
import { Checkbox, ErrorBlock, ErrorState, Field, ForbiddenState, Input, LoadingState, PageHeader, Select, Textarea } from "../components/ui";
import { api } from "../lib/api";
import { useDeviceModes } from "../lib/device-modes";
import { saveMessage } from "../lib/settings-messages";
import { meQuery, routersQuery, settingsQuery, useApiMutation } from "../lib/queries";
import { sameJson } from "../lib/same-json";

type FieldDef =
  | { name: string; label: string; type: "text" | "textarea" | "time"; hint?: string }
  | { name: string; label: string; type: "number"; step?: number; hint?: string }
  | { name: string; label: string; type: "checkbox"; hint?: string }
  | { name: string; label: string; type: "numberList"; hint?: string }
  /** Kotak centang yang memasukkan/mengeluarkan `value` dari isian berupa daftar (mis. role). */
  | { name: string; label: string; type: "listItem"; value: string; hint?: string }
  | { name: string; label: string; type: "select"; options: { value: string; label: string }[]; hint?: string; nullable?: boolean };

interface FormBlockDef {
  key: string;
  title: string;
  description?: string;
  fields: FieldDef[];
  /** Penjelasan tambahan di bawah deskripsi; menerima isi isian (draft) dan semua pengaturan. */
  help?: (draft: Record<string, unknown>, all: Record<string, Record<string, unknown>>) => ReactNode;
  /** Nilai bawaan bila kunci belum ada di database (pengaturan baru setelah update). */
  defaults?: Record<string, unknown>;
}

const FORM_BLOCKS: Record<string, FormBlockDef> = {
  company: {
    key: "company",
    title: "Perusahaan",
    description: "Dipakai di template pesan ({{nama_perusahaan}}, {{info_rekening}}) dan di kuitansi.",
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
      { name: "address", label: "Alamat perusahaan", type: "textarea", hint: "Tercetak di kuitansi (maksimal 300 karakter). Logo diatur di blok Logo dan merek di bawah." },
    ],
  },
  billing: {
    key: "billing",
    title: "Siklus tagihan",
    description: "Prabayar bergulir seperti sheet lama: aktif, jatuh tempo lama ditambah siklus; isolir, tanggal bayar ditambah siklus.",
    fields: [{ name: "cycleDays", label: "Lama siklus (hari)", type: "number" }],
  },
  isolation: {
    key: "isolation",
    title: "Isolir",
    description: "Pilih cara isolir dijalankan. Perubahan mode hanya oleh Owner / Super Admin dan tercatat di audit.",
    help: (draft) => (
      <ul className="mt-2 space-y-1 text-xs text-ink-muted">
        <li className={draft.mode === "manual" ? "font-medium text-ink" : undefined}>
          <span className="font-semibold">Manual (bawaan):</span> sistem tidak pernah mengisolir sendiri. Admin mengisolir atau membuka isolir lewat tombol di profil pelanggan
          (tercatat di riwayat isolir). Cocok bila ada pelanggan yang minta bayar telat.
        </li>
        <li className={draft.mode === "auto" ? "font-medium text-ink" : undefined}>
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
      { name: "runAt", label: "Jam proses harian (lama)", type: "time", hint: "Tidak dipakai lagi: jam job isolir diatur di blok Job harian penagihan." },
    ],
  },
  reminders: {
    key: "reminders",
    title: "Reminder jatuh tempo",
    fields: [
      { name: "offsetsDays", label: "Kirim H-…", type: "numberList", hint: "Pisahkan dengan koma, mis. 2, 1" },
      { name: "sendAt", label: "Jam kirim", type: "time" },
    ],
  },
  billing_jobs: {
    key: "billing_jobs",
    title: "Job harian penagihan",
    description:
      "Worker menjalankan isolir jatuh tempo, reminder H-n, dan penghitungan kandidat cabut sekali per hari (waktu Asia/Jakarta). Riwayatnya ada di menu Penagihan › Riwayat job.",
    help: () => (
      <p className="mt-2 text-xs text-ink-muted">
        Isolir hanya berjalan sendiri bila Mode isolir = Otomatis; pada mode Manual job hanya menghitung kandidat isolir untuk admin. Reminder dikirim pada jam di blok Reminder jatuh tempo;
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
  optical_thresholds: {
    key: "optical_thresholds",
    title: "Ambang redaman (NOC)",
    description: "Dipakai untuk peringatan redaman ONU di NOC dan alarm.",
    fields: [
      { name: "rxWarnDbm", label: "Peringatan bila RX di bawah (dBm)", type: "number", step: 0.5 },
      { name: "rxCritDbm", label: "Kritis bila RX di bawah (dBm)", type: "number", step: 0.5 },
      { name: "rxHighDbm", label: "Terlalu kuat bila RX di atas (dBm)", type: "number", step: 0.5 },
      { name: "baselineDropDb", label: "Turun dari baseline instalasi (dB)", type: "number", step: 0.5 },
    ],
  },
  provisioning: {
    key: "provisioning",
    title: "Provisioning ONU (ZTE C320)",
    description: "Setelah ONU dikonfigurasi, konfigurasi OLT disimpan otomatis dengan perintah write.",
    help: (draft, all) => {
      const template = String(draft.ssidTemplate ?? DEFAULT_SSID_TEMPLATE);
      const preview = buildHotspotSsid(template, { adminNumber: String(all.company?.adminWhatsapp ?? ""), customerId: "ID-PELANGGAN" });
      return (
        <p className="mt-2 text-xs text-ink-muted">
          Variabel SSID: <code>{"{{nomor_admin}}"}</code> (No. WhatsApp admin di blok Perusahaan) dan <code>{"{{id_pelanggan}}"}</code>. Contoh hasil:{" "}
          <code className="font-semibold text-ink">{preview.ssid}</code>
          {preview.warnings.length > 0 && <span className="mt-1 block text-warning-ink">{preview.warnings[0]}</span>}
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
  coverage: {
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
  commissions: {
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
  work_orders: {
    key: "work_orders",
    title: "Work order",
    description: "Pesan WO yang ditugaskan dikirim ke grup WhatsApp teknisi (kirim manual/otomatis mengikuti template), dan siapa yang boleh memvalidasi.",
    defaults: { ...DEFAULT_WORK_ORDER_SETTINGS },
    fields: [
      { name: "technicianGroupKey", label: "Kunci grup teknisi", type: "text", hint: "Sama dengan kunci di Pesan WhatsApp › Grup tujuan, mis. technician_group. Chat ID grupnya diisi di blok Grup WhatsApp teknisi, bagian WhatsApp." },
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
  noc: {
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
  whatsapp: {
    key: "whatsapp",
    title: "WhatsApp (WAHA)",
    description: "Selama kirim otomatis mati, setiap pesan menunggu sebagai antrean manual (tautan wa.me dan salin teks) di Pesan WhatsApp.",
    fields: [
      { name: "autoEnabled", label: "Aktifkan kirim otomatis", type: "checkbox" },
      { name: "minDelaySec", label: "Jeda minimum antar pesan (detik)", type: "number" },
      { name: "maxDelaySec", label: "Jeda maksimum (detik)", type: "number" },
      { name: "dailyLimit", label: "Batas pesan per hari", type: "number" },
    ],
  },
  /**
   * "mikrotik": saklar dry-run pindah ke zona Saklar perangkat live; di sini hanya batas tulis dan router bawaan
   * (opsi router dari query routers, disisipkan di FormBlock lewat extraFields).
   */
  mikrotik: {
    key: "mikrotik",
    title: "MikroTik (aksi jaringan)",
    description: "Batas laju perintah tulis dan router PPPoE bawaan. Saklar simulasi/live ada di blok Saklar perangkat live di akhir bagian ini.",
    defaults: { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60 },
    fields: [
      {
        name: "writeRateLimitPerMinute",
        label: "Batas perintah tulis per router (per menit)",
        type: "number",
        hint: "10–600. Bawaan 60. Melindungi router dari job beruntun; berlaku di job berikutnya tanpa restart worker. Voucher hotspot punya batas sendiri.",
      },
    ],
  },
};

function FormBlock({
  def,
  all,
  canEdit,
  extraFields = [],
  notice,
}: {
  def: FormBlockDef;
  all: Record<string, Record<string, unknown>>;
  canEdit: boolean;
  /** Isian yang opsinya dari query (mis. router bawaan). */
  extraFields?: FieldDef[];
  /** Catatan di atas isian (mis. galat memuat pilihan). */
  notice?: ReactNode;
}) {
  // Kolom baru yang belum tersimpan di database memakai nilai bawaan blok (mis. batas tulis router)
  const stored = all[def.key];
  const value = stored ? { ...def.defaults, ...stored } : def.defaults;
  if (!value) return null;
  return <FormBlockEditor key={`${def.key}:${JSON.stringify(value)}`} def={def} value={value} all={all} canEdit={canEdit} extraFields={extraFields} notice={notice} />;
}

function FormBlockEditor({
  def,
  value,
  all,
  canEdit,
  extraFields,
  notice,
}: {
  def: FormBlockDef;
  value: Record<string, unknown>;
  all: Record<string, Record<string, unknown>>;
  canEdit: boolean;
  extraFields: FieldDef[];
  notice?: ReactNode;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(value);
  // Kunci ulang isian daftar angka saat diurungkan (isian itu tidak terkendali)
  const [resetCount, setResetCount] = useState(0);
  const dirty = !sameJson(draft, value);
  const save = useApiMutation({
    fn: () => api(`/settings/${def.key}`, { method: "PUT", body: { ...value, ...draft } }),
    invalidate: [["settings"], ["whatsapp"], ["network"], ["go-live"]],
    success: (r) => saveMessage(def.title, r),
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
    <SettingsBlock
      id={blockDomId(def.key)}
      title={def.title}
      description={
        def.description || def.help ? (
          <>
            {def.description}
            {def.help?.(draft, all)}
          </>
        ) : undefined
      }
      saveBar={
        canEdit && (
          <SaveBar
            blockKey={def.key}
            dirty={dirty}
            saving={save.isPending}
            onSave={() => save.mutate(undefined)}
            onReset={() => {
              setDraft(value);
              setResetCount((n) => n + 1);
            }}
          />
        )
      }
    >
      {notice}
      <div className="grid gap-4 sm:grid-cols-2">
        {[...def.fields, ...extraFields].map((f) => {
          const v = read(f.name);
          if (f.type === "listItem" || f.type === "checkbox") {
            const list = Array.isArray(v) ? (v as string[]) : [];
            const checked = f.type === "listItem" ? list.includes(f.value) : Boolean(v);
            const hintId = `${blockDomId(def.key)}-${f.name.replace(".", "-")}-petunjuk`;
            return (
              <div key={f.name} className="sm:col-span-2">
                <Checkbox
                  label={f.label}
                  checked={checked}
                  aria-describedby={f.hint ? hintId : undefined}
                  disabled={!canEdit}
                  onChange={(e) =>
                    f.type === "listItem"
                      ? set(f.name, e.target.checked ? [...list.filter((x) => x !== f.value), f.value] : list.filter((x) => x !== f.value))
                      : set(f.name, e.target.checked)
                  }
                />
                {f.hint && (
                  <p id={hintId} className="ml-7 text-xs text-ink-muted">
                    {f.hint}
                  </p>
                )}
              </div>
            );
          }
          return (
            <Field key={f.name} label={f.label} hint={f.hint} className={f.type === "textarea" ? "sm:col-span-2" : undefined}>
              {(id, describedBy) =>
                f.type === "textarea" ? (
                  <Textarea id={id} aria-describedby={describedBy} rows={3} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                ) : f.type === "number" ? (
                  <Input
                    id={id}
                    aria-describedby={describedBy}
                    type="number"
                    step={f.step ?? 1}
                    disabled={!canEdit}
                    value={v === undefined || v === null ? "" : String(v)}
                    onChange={(e) => set(f.name, e.target.value === "" ? null : Number(e.target.value))}
                  />
                ) : f.type === "numberList" ? (
                  <Input
                    key={resetCount}
                    id={id}
                    aria-describedby={describedBy}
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
                  <Select id={id} aria-describedby={describedBy} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, f.nullable && e.target.value === "" ? null : e.target.value)}>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input id={id} aria-describedby={describedBy} type={f.type} disabled={!canEdit} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                )
              }
            </Field>
          );
        })}
      </div>
    </SettingsBlock>
  );
}

/** Galat kecil di dalam blok saat pilihan dari query lain gagal dimuat (bukan gagal diam-diam). */
function LookupError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return <ErrorState title={`${what} gagal dimuat`} error={error} onRetry={onRetry} className="mb-4" />;
}

export function SettingsPage() {
  const me = useQuery(meQuery);
  // Sama dengan GET /api/settings (admin, NOC; owner & super admin selalu): role lain tidak memicu permintaan 403
  const canRead = me.data ? me.data.roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc") : undefined;
  const settings = useQuery({ ...settingsQuery, enabled: canRead === true });
  const strategies = useQuery({
    queryKey: ["settings", "customer-id-strategies"],
    queryFn: () => api<{ key: string; label: string; description: string }[]>("/settings/customer-id-strategies"),
    enabled: canRead === true,
  });
  const routers = useQuery({ ...routersQuery, retry: false, enabled: canRead === true });
  const deviceModes = useDeviceModes(me.data?.roles);
  const canEdit = Boolean(me.data?.roles.some((r) => r === "owner" || r === "super_admin"));
  // Cara pembayaran (halaman publik) juga boleh diubah admin
  const canEditPayment = canEdit || Boolean(me.data?.roles.includes("admin"));
  // Paket layanan (#145): admin ke atas boleh mengelola (sama dengan POST/PATCH /api/packages)
  const canEditPackages = canEditPayment;
  // Chat ID grup WhatsApp: sama dengan PATCH /api/wa-targets dan GET /api/whatsapp/groups (admin, NOC; owner & super admin selalu)
  const canManageWaGroups = canEditPayment || Boolean(me.data?.roles.includes("noc"));

  // Tautan langsung (mis. dari Kesiapan Go-Live: /settings#blok-isolation): gulir setelah isi termuat
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || !settings.data) return;
    const hash = window.location.hash.slice(1);
    if (!hash) return;
    jumped.current = true;
    requestAnimationFrame(() => jumpToSettings(decodeURIComponent(hash)));
  }, [settings.data]);

  const customerIdBlock: FormBlockDef = {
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
  };
  const pppoeRouters = (routers.data ?? []).filter((r) => r.role === "pppoe_server" && r.active);
  const routerField: FieldDef = {
    name: "defaultRouterId",
    label: "Router PPPoE bawaan",
    type: "select",
    nullable: true,
    options: [{ value: "", label: "Otomatis (satu-satunya router PPPoE aktif)" }, ...pppoeRouters.map((r) => ({ value: r.id, label: r.name }))],
    hint: "Wajib dipilih bila ada lebih dari satu router PPPoE aktif.",
  };
  const routersError = routers.isError ? <LookupError what="Daftar router" error={routers.error} onRetry={() => void routers.refetch()} /> : null;

  return (
    <Page>
      <PageHeader
        title="Pengaturan"
        description={canEdit ? "Perubahan tercatat di audit log. Setiap blok disimpan sendiri." : "Hanya Owner / Super Admin yang dapat mengubah pengaturan (admin: cara pembayaran dan paket layanan)."}
      />
      {me.isError ? (
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      ) : canRead === false ? (
        <ForbiddenState />
      ) : settings.isPending ? (
        <LoadingState label="Memuat pengaturan…" rows={4} />
      ) : settings.isError ? (
        <ErrorBlock error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <SettingsDirtyProvider>
          {/* Kolom isi dibatasi lebar form (768px): baris isian tidak melebar di layar lebar */}
          <div className="lg:grid lg:grid-cols-[13rem_minmax(0,48rem)] lg:gap-10">
            <SettingsIndex />
            {/* Ruang untuk bilah simpan yang menempel di bawah datang dari scroll-pb-24 milik <main> di kerangka;
                scroll-margin tambahan di sini akan menjumlah dengannya dan menghentikan isian terlalu tinggi */}
            <div className="min-w-0 space-y-10">
              <SettingsSection id="perusahaan">
                <FormBlock def={FORM_BLOCKS.company!} all={settings.data} canEdit={canEdit} />
                <CompanyLogoCard canEdit={canEdit} companyName={String(settings.data.company?.name ?? "")} />
                <FormBlock
                  def={customerIdBlock}
                  all={settings.data}
                  canEdit={canEdit}
                  notice={
                    strategies.isPending ? (
                      <LoadingState label="Memuat pilihan format…" className="py-2" />
                    ) : strategies.isError ? (
                      <LookupError what="Pilihan format ID" error={strategies.error} onRetry={() => void strategies.refetch()} />
                    ) : null
                  }
                />
              </SettingsSection>

              <SettingsSection id="tagihan">
                <FormBlock def={FORM_BLOCKS.billing!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.isolation!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.reminders!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.billing_jobs!} all={settings.data} canEdit={canEdit} />
              </SettingsSection>

              <SettingsSection id="paket">
                <PackagesCard canEdit={canEditPackages} />
              </SettingsSection>

              <SettingsSection id="jaringan">
                <FormBlock def={FORM_BLOCKS.mikrotik!} all={settings.data} canEdit={canEdit} extraFields={[routerField]} notice={routersError} />
                <FormBlock def={FORM_BLOCKS.provisioning!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.optical_thresholds!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.noc!} all={settings.data} canEdit={canEdit} />
                <AlarmSettingsCard key={JSON.stringify(settings.data.alarms ?? null)} value={settings.data.alarms} canEdit={canEdit} />
                <PppoeSettingsCard key={JSON.stringify(settings.data.pppoe ?? null)} value={settings.data.pppoe} canEdit={canEdit} />
                <GenieacsSettingsCard key={JSON.stringify(settings.data.genieacs ?? null)} value={settings.data.genieacs} canEdit={canEdit} />
                <div className="space-y-4">
                  {routers.isError && <LookupError what="Daftar router untuk voucher hotspot" error={routers.error} onRetry={() => void routers.refetch()} />}
                  <HotspotSettingsCard key={JSON.stringify(settings.data.hotspot ?? null)} value={settings.data.hotspot} canEdit={canEdit} routers={routers.data ?? []} />
                </div>
                <FormBlock def={FORM_BLOCKS.coverage!} all={settings.data} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.work_orders!} all={settings.data} canEdit={canEdit} />
                <LiveSwitchesBlock mikrotik={settings.data.mikrotik} zte={settings.data.zte} genieacs={settings.data.genieacs} canEdit={canEdit} deviceModes={deviceModes} />
              </SettingsSection>

              <SettingsSection id="whatsapp">
                <FormBlock def={FORM_BLOCKS.whatsapp!} all={settings.data} canEdit={canEdit} />
                <WhatsappStatusCard />
                <WaGroupsCards canManage={canManageWaGroups} />
                <NocReportCard
                  key={JSON.stringify(settings.data.noc_report ?? null)}
                  value={settings.data.noc_report}
                  canEdit={canEdit}
                  canSend={canManageWaGroups}
                  autoSendOn={settings.data.whatsapp?.autoEnabled === true}
                />
                <InboxSettingsCard key={JSON.stringify(settings.data.inbox ?? null)} value={settings.data.inbox} canEdit={canEdit} />
                <HelpdeskSettingsCard key={JSON.stringify(settings.data.helpdesk ?? null)} value={settings.data.helpdesk} canEdit={canEdit} />
              </SettingsSection>

              <SettingsSection id="pembayaran">
                <PaymentInstructionsCard key={JSON.stringify(settings.data.payment_instructions)} value={settings.data.payment_instructions} canEdit={canEditPayment} />
                <PaymentGatewayCard key={JSON.stringify(settings.data.payment_gateway ?? null)} value={settings.data.payment_gateway} canEdit={canEdit} />
                <FormBlock def={FORM_BLOCKS.commissions!} all={settings.data} canEdit={canEdit} />
              </SettingsSection>

              <SettingsSection id="inventaris">
                <InventorySettingsCard key={JSON.stringify(settings.data.inventory ?? null)} value={settings.data.inventory} canEdit={canEdit} />
              </SettingsSection>

              <SettingsSection id="portal">
                <PortalSettingsCard key={JSON.stringify(settings.data.portal ?? null)} value={settings.data.portal} canEdit={canEdit} />
              </SettingsSection>
            </div>
          </div>
        </SettingsDirtyProvider>
      )}
    </Page>
  );
}
