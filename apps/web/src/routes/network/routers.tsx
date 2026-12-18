/**
 * Router MikroTik: daftar, tambah/ubah, hapus, dan tes koneksi (baca /system/resource).
 * Password API router hanya bisa diganti, tidak pernah ditampilkan (disimpan terenkripsi di server).
 *
 * Halaman kerja NOC: judul ringkas, strip mode efektif tiap router (saklar global + izin live per router), fakta
 * aksi jaringan (router bawaan, profil isolir, batas tulis per menit), lalu daftar router. Hanya admin, NOC,
 * super admin dan owner (sama dengan API); peran lain melihat ForbiddenState tanpa permintaan.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DeviceNotice, TAP_LINK } from "../../components/olt/device-notice";
import { deviceLabel } from "../../components/olt/modes";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  FactList,
  Field,
  ForbiddenState,
  Input,
  LoadingState,
  ModeChip,
  ModeStrip,
  PageHeader,
  Select,
  StatusTag,
  StatusText,
  Textarea,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api, errorMessage } from "../../lib/api";
import { meQuery, networkStatusQuery, routersQuery, settingsQuery, useApiMutation } from "../../lib/queries";
import { DEVICE_RUN_STATUS } from "../../lib/status";
import type { MikrotikSettings, NetworkStatus, RouterDevice, RouterRole, RouterTestResult, StaffRole } from "../../lib/types";
import { formatNumber } from "../../lib/utils";
import { routerEffectiveMode, routerModeEntries, routerModeReason } from "./modes";

export const ROUTER_ROLE_LABELS: Record<RouterRole, string> = {
  pppoe_server: "PPPoE server",
  core: "Core / gateway",
  other: "Lainnya",
};

/** Admin & NOC boleh mengelola router (owner & super admin selalu boleh). Sama dengan API. */
export function useNetworkPermissions() {
  const me = useQuery(meQuery);
  const roles: StaffRole[] = me.data?.roles ?? [];
  const canNetwork = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
  return { me, canNetwork, isSuper: roles.some((r) => r === "owner" || r === "super_admin") };
}

/** "AB12…" -> "AB:12:…" untuk dibaca manusia. */
export function formatFingerprint(hex: string | null): string {
  return hex ? (hex.match(/.{1,2}/g) ?? []).join(":") : "–";
}

interface RouterForm {
  name: string;
  host: string;
  apiPort: string;
  apiTls: boolean;
  tlsFingerprint: string;
  username: string;
  password: string;
  clearPassword: boolean;
  role: RouterRole;
  active: boolean;
  liveMode: boolean;
  notes: string;
}

function RouterDialog({ router, isSuper, status, onClose }: { router: RouterDevice | null; isSuper: boolean; status: NetworkStatus | undefined; onClose: () => void }) {
  const editing = Boolean(router);
  const { confirm } = useConfirm();
  const [form, setForm] = useState<RouterForm>({
    name: router?.name ?? "",
    host: router?.host ?? "",
    apiPort: String(router?.apiPort ?? 8729),
    apiTls: router?.apiTls ?? true,
    tlsFingerprint: router?.tlsFingerprint ? formatFingerprint(router.tlsFingerprint) : "",
    username: router?.username ?? "",
    password: "",
    clearPassword: false,
    role: router?.role ?? "pppoe_server",
    active: router?.active ?? true,
    liveMode: router?.liveMode ?? false,
    notes: router?.notes ?? "",
  });
  const set = <K extends keyof RouterForm>(k: K, v: RouterForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useApiMutation({
    fn: () => {
      const body = {
        name: form.name,
        host: form.host,
        apiPort: Number(form.apiPort),
        apiTls: form.apiTls,
        tlsFingerprint: form.apiTls ? form.tlsFingerprint : null,
        username: form.username,
        role: form.role,
        active: form.active,
        // Menyalakan live hanya owner/super admin (server memeriksa ulang); admin/NOC hanya bisa mematikan
        ...(isSuper || !form.liveMode ? { liveMode: form.liveMode } : {}),
        notes: form.notes,
        // Kosong saat ubah = password lama tetap dipakai
        ...(form.clearPassword ? { password: null } : form.password ? { password: form.password } : {}),
      };
      return editing ? api(`/network/routers/${router!.id}`, { method: "PATCH", body }) : api("/network/routers", { method: "POST", body });
    },
    invalidate: [["network"], ["system", "device-modes"]],
    success: editing ? "Router disimpan" : "Router ditambahkan",
    onSuccess: onClose,
  });

  const portValid = /^\d+$/.test(form.apiPort) && Number(form.apiPort) >= 1 && Number(form.apiPort) <= 65535;
  const canSubmit = form.name.trim() && form.host.trim() && portValid;
  const turningLiveOn = form.liveMode && !router?.liveMode;

  /** Menyalakan izin live = aksi bahaya: konfirmasi bermode (LIVE hanya bila saklar global juga sudah mati). */
  async function submit() {
    if (turningLiveOn) {
      const effective = routerEffectiveMode({ active: form.active, liveMode: true }, status);
      const ok = await confirm({
        title: `Izinkan mode live untuk ${deviceLabel("Router", form.name.trim() || "baru")}?`,
        message:
          effective === "live"
            ? "Isolir, buka isolir, putus sesi, dan sinkron secret akan benar-benar mengubah router ini."
            : "Izin live disimpan, tetapi router baru diubah sungguhan setelah saklar global MikroTik di Pengaturan dimatikan dan router aktif.",
        confirmLabel: "Simpan dengan izin live",
        destructive: true,
        mode: { live: effective === "live", device: deviceLabel("Router", form.name.trim() || "baru") },
      });
      if (!ok) return;
    }
    save.mutate(undefined);
  }

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={editing ? `Ubah router ${router!.name}` : "Tambah router MikroTik"}
      description="Koneksi lewat RouterOS API. Disarankan api-ssl (TLS, port 8729) dengan pin sidik jari sertifikat."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant={turningLiveOn ? "danger" : "primary"} loading={save.isPending} disabled={!canSubmit} onClick={() => void submit()}>
            {turningLiveOn ? "Simpan dengan izin live" : "Simpan"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama router">{(id) => <Input id={id} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Router PPPoE Utama" />}</Field>
        <Field label="Peran">
          {(id) => (
            <Select id={id} value={form.role} onChange={(e) => set("role", e.target.value as RouterRole)}>
              {Object.entries(ROUTER_ROLE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Host / IP" hint="Alamat IP manajemen atau nama host, tanpa http:// dan port.">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={form.host} onChange={(e) => set("host", e.target.value)} placeholder="192.0.2.1" autoComplete="off" />}
        </Field>
        <Field label="Port API" error={portValid ? undefined : "Port 1-65535."}>
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} inputMode="numeric" value={form.apiPort} onChange={(e) => set("apiPort", e.target.value)} aria-invalid={!portValid} />}
        </Field>
        <div className="sm:col-span-2">
          <Checkbox
            label="Pakai TLS (api-ssl)"
            checked={form.apiTls}
            onChange={(e) => {
              const tls = e.target.checked;
              setForm((f) => ({
                ...f,
                apiTls: tls,
                // Ikut ganti port bawaan bila masih memakai port bawaan
                apiPort: f.apiPort === "8729" && !tls ? "8728" : f.apiPort === "8728" && tls ? "8729" : f.apiPort,
              }));
            }}
          />
          {!form.apiTls && (
            <DeviceNotice tone="warning" className="mt-1">
              Tanpa TLS, password API terkirim tanpa enkripsi. Hanya untuk jaringan manajemen tertutup.
            </DeviceNotice>
          )}
        </div>
        {form.apiTls && (
          <Field
            label="Sidik jari SHA-256 sertifikat (opsional)"
            hint="Wajib untuk sertifikat self-signed. Lihat di router: /certificate print detail (fingerprint). Kosong = verifikasi CA biasa."
            className="sm:col-span-2"
          >
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                className="font-mono text-xs"
                value={form.tlsFingerprint}
                onChange={(e) => set("tlsFingerprint", e.target.value)}
                placeholder="AB:CD:…"
                autoComplete="off"
              />
            )}
          </Field>
        )}
        <Field label="Username API">{(id) => <Input id={id} value={form.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />}</Field>
        <Field
          label={editing ? "Password API baru (opsional)" : "Password API"}
          hint={
            editing
              ? router!.hasPassword
                ? "Tersimpan terenkripsi. Kosongkan bila tidak diganti (wajib diisi ulang bila host, port, TLS, atau username diubah)."
                : "Belum diisi."
              : "Disimpan terenkripsi, tidak pernah ditampilkan lagi."
          }
        >
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              type="password"
              autoComplete="new-password"
              disabled={form.clearPassword}
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
          )}
        </Field>
        {editing && router!.hasPassword && (
          <div className="sm:col-span-2">
            <Checkbox label="Hapus password tersimpan" checked={form.clearPassword} onChange={(e) => set("clearPassword", e.target.checked)} />
          </div>
        )}
        <Field label="Catatan (opsional)" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />}
        </Field>
        <Checkbox label="Aktif" checked={form.active} onChange={(e) => set("active", e.target.checked)} />
        <div className="space-y-1 sm:col-span-2">
          <Checkbox
            label="Izinkan mode live (perintah tulis benar-benar dikirim ke router ini)"
            checked={form.liveMode}
            disabled={!form.apiTls || (!isSuper && !router?.liveMode)}
            onChange={(e) => set("liveMode", e.target.checked)}
          />
          <p className="text-xs text-ink-muted">
            Bawaan mati. Router baru diubah bila saklar global MikroTik di Pengaturan juga dimatikan. Wajib TLS. Hanya owner/super admin yang bisa menyalakan; baca
            prasyarat di docs/mikrotik.md dulu.
          </p>
        </div>
      </div>
    </Dialog>
  );
}

function TestResult({ result }: { result: RouterTestResult }) {
  if (!result.ok) {
    return (
      <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <StatusText meta={{ label: "Gagal terhubung", family: "danger" }} className="text-xs" />
        <span className="text-ink [overflow-wrap:anywhere]">{result.error}</span>
      </p>
    );
  }
  const mem = result.totalMemory && result.freeMemory !== null ? Math.round((1 - result.freeMemory / result.totalMemory) * 100) : null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink">
      <StatusText meta={{ label: `Terhubung (${formatNumber(result.latencyMs)} ms)`, family: "success" }} className="text-xs" />
      <span>Identity: {result.identity || "–"}</span>
      <span>RouterOS {result.version ?? "–"}</span>
      {result.boardName && <span>{result.boardName}</span>}
      <span>Uptime {result.uptime ?? "–"}</span>
      <span className="tabular-nums">CPU {result.cpuLoad ?? "–"}%</span>
      {mem !== null && <span className="tabular-nums">Memori {mem}%</span>}
    </p>
  );
}

function RouterRow({ router, isDefault, canManage, status, onEdit }: { router: RouterDevice; isDefault: boolean; canManage: boolean; status: NetworkStatus | undefined; onEdit: () => void }) {
  const [result, setResult] = useState<RouterTestResult | null>(null);
  const test = useMutation({
    mutationFn: () => api<RouterTestResult>(`/network/routers/${router.id}/test`, { method: "POST" }),
    onSuccess: (r) => {
      setResult(r);
      if (r.ok) toast.success(`Router ${router.name} terhubung`);
      else toast.error(`Router ${router.name}: ${r.error}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/network/routers/${router.id}`, { method: "DELETE" }),
    invalidate: [["network"], ["system", "device-modes"]],
    success: "Router dihapus",
  });
  const mode = routerEffectiveMode(router, status);

  return (
    <li className="space-y-2 px-5 py-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-[12rem] flex-1">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold text-ink">
            {router.name}
            <StatusTag meta={{ label: ROUTER_ROLE_LABELS[router.role], family: "neutral" }} />
            {isDefault && <StatusTag meta={{ label: "Router bawaan", family: "info" }} />}
            {!router.active && <StatusTag meta={{ label: "Nonaktif", family: "neutral" }} />}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <ModeChip mode={mode} />
            <span>{routerModeReason(router, status) ?? "Mode dicek ulang saat aksi dijalankan"}</span>
          </p>
          <p className="mt-1 font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
            {router.host}:{router.apiPort} · {router.apiTls ? (router.tlsFingerprint ? "TLS + pin sidik jari" : "TLS (verifikasi CA)") : "tanpa TLS"}
          </p>
          <p className="mt-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
            Username: {router.username ?? "–"} · Password: {router.hasPassword ? "tersimpan (terenkripsi)" : "belum diisi"}
            {router.notes && ` · ${router.notes}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" loading={test.isPending} onClick={() => test.mutate()} aria-label={`Tes koneksi ${router.name}`}>
            <Activity className="size-3.5" aria-hidden /> Tes koneksi
          </Button>
          {canManage && (
            <>
              <Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Ubah router ${router.name}`}>
                <Pencil className="size-3.5" aria-hidden /> Ubah
              </Button>
              <Button
                size="icon"
                variant="ghost"
                loading={remove.isPending}
                onClick={async () => {
                  const ok = await confirm({ title: `Hapus router "${router.name}"?`, message: "Kredensial tersimpan ikut terhapus.", confirmLabel: "Hapus router", destructive: true });
                  if (ok) remove.mutate(undefined);
                }}
                aria-label={`Hapus router ${router.name}`}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </>
          )}
        </div>
      </div>
      {result && <TestResult result={result} />}
    </li>
  );
}

/**
 * Fakta aksi jaringan: router aksi, profil isolir, batas tulis. Tetap tampil saat galat (dengan ulang).
 * Status datang dari halaman (sudah termuat sebelum kartu dirender, supaya tata letak tidak bergeser); batas
 * tulis dimuat terpisah dan selalu satu baris ("Memuat…" lalu angka), catatan antreannya di baris tetap di bawah.
 */
function ActionFacts({ isSuper, status }: { isSuper: boolean; status: { data: NetworkStatus | undefined; error: unknown; isError: boolean; refetch: () => unknown } }) {
  // GET /settings boleh dibaca owner/super admin/admin/NOC, sama dengan peran halaman ini
  const settings = useQuery(settingsQuery);
  const limit = (settings.data?.mikrotik as Partial<MikrotikSettings> | undefined)?.writeRateLimitPerMinute;
  if (status.isError || !status.data) return <ErrorState title="Status aksi jaringan gagal dimuat" error={status.error} onRetry={() => void status.refetch()} />;
  const s = status.data;
  return (
    <Card>
      <CardContent className="space-y-2">
        <h2 className="text-base font-semibold text-ink">Aksi jaringan</h2>
        <FactList
          facts={[
            { label: "Router aksi (bawaan)", value: s.router ? s.router.name : <span className="text-warning-ink">{s.routerProblem ?? "Belum dipilih"}</span> },
            { label: "Mode router aksi", value: <ModeChip mode={s.mode} device={s.router ? deviceLabel("Router", s.router.name) : undefined} /> },
            { label: "Profil isolir", value: s.isolateProfile, mono: true },
            {
              label: "Batas tulis ke router",
              value: settings.isError ? (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  Gagal dimuat
                  <button type="button" className={TAP_LINK} onClick={() => void settings.refetch()}>
                    Coba lagi
                  </button>
                </span>
              ) : limit === undefined ? (
                settings.isPending ? "Memuat…" : "–"
              ) : (
                <span className="tabular-nums">{formatNumber(limit)} perintah per menit</span>
              ),
            },
          ]}
        />
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <StatusTag meta={DEVICE_RUN_STATUS.queued!} label="Di atas batas: diantrekan" />
          <span>perintah menunggu giliran, bukan gagal.</span>
        </p>
        {s.mode === "dry_run" && s.modeReason && <p className="text-sm text-ink-muted">Simulasi karena {s.modeReason}.</p>}
        {isSuper && (
          <p className="text-sm text-ink-muted">
            Saklar simulasi global, router bawaan, dan batas tulis diatur di{" "}
            <Link to="/settings" className={TAP_LINK}>
              Pengaturan
            </Link>
            .
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export function RoutersPage() {
  const perms = useNetworkPermissions();
  const routers = useQuery({ ...routersQuery, enabled: perms.canNetwork });
  const status = useQuery({ ...networkStatusQuery, enabled: perms.canNetwork });
  const [dialog, setDialog] = useState<{ router: RouterDevice | null } | null>(null);
  const header = (
    <PageHeader
      title="Router MikroTik"
      description="Router PPPoE untuk isolir, buka isolir, dan sinkron secret pelanggan."
      actions={
        perms.canNetwork ? (
          <>
            <Link to="/network/reconciliation" className={buttonClass("outline")}>
              Rekonsiliasi
            </Link>
            <Button onClick={() => setDialog({ router: null })}>
              <Plus className="size-4" aria-hidden /> Tambah router
            </Button>
          </>
        ) : undefined
      }
    />
  );

  if (perms.me.isPending)
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  if (perms.me.isError)
    return (
      <Page>
        {header}
        <ErrorBlock error={perms.me.error} onRetry={() => void perms.me.refetch()} />
      </Page>
    );
  if (!perms.canNetwork) {
    return (
      <Page>
        {header}
        <ForbiddenState message="Router MikroTik hanya untuk admin, NOC, super admin, dan owner." />
      </Page>
    );
  }

  // Strip mode, kartu aksi, dan daftar dirender sekaligus setelah router dan status termuat: tinggi strip (bisa
  // beberapa baris di HP) dan kartu tidak lagi mendorong isi yang sudah tampil (CLS lab 0,36 di 360px sebelumnya)
  if (routers.isPending || status.isPending)
    return (
      <Page className="max-w-5xl">
        {header}
        <LoadingState label="Memuat router dan mode…" rows={3} />
      </Page>
    );

  return (
    <Page className="max-w-5xl">
      {header}
      <div className="-mt-4 mb-5">
        <ModeStrip devices={status.isError || routers.isError ? undefined : routerModeEntries(routers.data, status.data)} />
      </div>

      <div className="space-y-5">
        <ActionFacts isSuper={perms.isSuper} status={status} />

        {routers.isError ? (
          <ErrorBlock error={routers.error} onRetry={() => void routers.refetch()} />
        ) : routers.data.length === 0 ? (
          <EmptyState title="Belum ada router" action={<Button onClick={() => setDialog({ router: null })}>Tambah router</Button>}>
            Tambahkan router MikroTik (PPPoE server) supaya isolir dan sinkron secret bisa dijalankan.
          </EmptyState>
        ) : (
          <Card>
            <ul aria-label="Daftar router" className="divide-y divide-outline">
              {routers.data.map((r) => (
                <RouterRow
                  key={r.id}
                  router={r}
                  isDefault={status.data?.defaultRouterId === r.id}
                  canManage={perms.canNetwork}
                  status={status.data}
                  onEdit={() => setDialog({ router: r })}
                />
              ))}
            </ul>
          </Card>
        )}
      </div>
      {dialog && <RouterDialog router={dialog.router} isSuper={perms.isSuper} status={status.data} onClose={() => setDialog(null)} />}
    </Page>
  );
}
