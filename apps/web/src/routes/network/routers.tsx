/**
 * Router MikroTik: daftar, tambah/ubah, hapus, dan tes koneksi (baca /system/resource).
 * Password API router hanya bisa diganti, tidak pernah ditampilkan (disimpan terenkripsi di server).
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity, CheckCircle2, Pencil, Plus, RadioTower, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
  Button,
  buttonClass,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Textarea,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api, errorMessage } from "../../lib/api";
import { meQuery, networkStatusQuery, routersQuery, useApiMutation } from "../../lib/queries";
import type { RouterDevice, RouterRole, RouterTestResult, StaffRole } from "../../lib/types";
import { formatNumber } from "../../lib/utils";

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
  return { canNetwork, isSuper: roles.some((r) => r === "owner" || r === "super_admin") };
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

function RouterDialog({ router, isSuper, onClose }: { router: RouterDevice | null; isSuper: boolean; onClose: () => void }) {
  const editing = Boolean(router);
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
    invalidate: [["network"]],
    success: editing ? "Router disimpan" : "Router ditambahkan",
    onSuccess: onClose,
  });

  const portValid = /^\d+$/.test(form.apiPort) && Number(form.apiPort) >= 1 && Number(form.apiPort) <= 65535;
  const canSubmit = form.name.trim() && form.host.trim() && portValid;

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
          <Button loading={save.isPending} disabled={!canSubmit} onClick={() => save.mutate(undefined)}>
            Simpan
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
          {(id) => <Input id={id} value={form.host} onChange={(e) => set("host", e.target.value)} placeholder="192.0.2.1" autoComplete="off" />}
        </Field>
        <Field label="Port API">{(id) => <Input id={id} inputMode="numeric" value={form.apiPort} onChange={(e) => set("apiPort", e.target.value)} aria-invalid={!portValid} />}</Field>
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
            <p className="ml-6 mt-1 flex items-start gap-1 text-xs text-amber-700">
              <ShieldAlert className="mt-px size-3.5 shrink-0" /> Tanpa TLS, password API terkirim tanpa enkripsi. Hanya untuk jaringan manajemen tertutup.
            </p>
          )}
        </div>
        {form.apiTls && (
          <Field
            label="Sidik jari SHA-256 sertifikat (opsional)"
            hint="Wajib untuk sertifikat self-signed. Lihat di router: /certificate print detail (fingerprint). Kosong = verifikasi CA biasa."
            className="sm:col-span-2"
          >
            {(id) => (
              <Input id={id} className="font-mono text-xs" value={form.tlsFingerprint} onChange={(e) => set("tlsFingerprint", e.target.value)} placeholder="AB:CD:…" autoComplete="off" />
            )}
          </Field>
        )}
        <Field label="Username API">{(id) => <Input id={id} value={form.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />}</Field>
        <Field label={editing ? "Password API baru" : "Password API"} hint={editing ? (router!.hasPassword ? "Tersimpan terenkripsi. Kosongkan bila tidak diganti (wajib diisi ulang bila host, port, TLS, atau username diubah)." : "Belum diisi.") : "Disimpan terenkripsi, tidak pernah ditampilkan lagi."}>
          {(id) => (
            <Input
              id={id}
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
        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />}
        </Field>
        <Checkbox label="Aktif" checked={form.active} onChange={(e) => set("active", e.target.checked)} />
        <div className="sm:col-span-2">
          <Checkbox
            label="Izinkan mode live (perintah tulis benar-benar dikirim ke router ini)"
            checked={form.liveMode}
            disabled={!form.apiTls || (!isSuper && !router?.liveMode)}
            onChange={(e) => set("liveMode", e.target.checked)}
          />
          <p className="ml-6 mt-0.5 text-xs text-slate-500">
            Bawaan mati. Router baru diubah bila dry-run global di Pengaturan juga dimatikan. Wajib TLS. Hanya owner/super admin yang bisa menyalakan; baca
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
      <p className="flex items-start gap-1.5 text-xs text-red-700">
        <XCircle className="mt-px size-3.5 shrink-0" /> {result.error}
      </p>
    );
  }
  const mem = result.totalMemory && result.freeMemory !== null ? Math.round((1 - result.freeMemory / result.totalMemory) * 100) : null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-green-800">
      <span className="inline-flex items-center gap-1 font-medium">
        <CheckCircle2 className="size-3.5" /> Terhubung ({formatNumber(result.latencyMs)} ms)
      </span>
      <span>Identity: {result.identity || "–"}</span>
      <span>RouterOS {result.version ?? "–"}</span>
      {result.boardName && <span>{result.boardName}</span>}
      <span>Uptime {result.uptime ?? "–"}</span>
      <span>CPU {result.cpuLoad ?? "–"}%</span>
      {mem !== null && <span>Memori {mem}%</span>}
    </p>
  );
}

function RouterRow({ router, isDefault, canManage, onEdit }: { router: RouterDevice; isDefault: boolean; canManage: boolean; onEdit: () => void }) {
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
    invalidate: [["network"]],
    success: "Router dihapus",
  });

  return (
    <li className="space-y-2 px-5 py-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-[12rem] flex-1">
          <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
            {router.name}
            <Badge tone="blue">{ROUTER_ROLE_LABELS[router.role]}</Badge>
            {isDefault && <Badge tone="brand">Router bawaan</Badge>}
            {!router.active && <Badge tone="red">nonaktif</Badge>}
            {router.liveMode ? <Badge tone="red">live diizinkan</Badge> : <Badge tone="amber">dry-run</Badge>}
          </p>
          <p className="mt-0.5 font-mono text-xs text-slate-600">
            {router.host}:{router.apiPort} · {router.apiTls ? (router.tlsFingerprint ? "TLS + pin sidik jari" : "TLS (verifikasi CA)") : "tanpa TLS"}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Username: {router.username ?? "–"} · Password: {router.hasPassword ? "tersimpan (terenkripsi)" : "belum diisi"}
            {router.notes && ` · ${router.notes}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" loading={test.isPending} onClick={() => test.mutate()}>
            <Activity className="size-3.5" /> Tes koneksi
          </Button>
          {canManage && (
            <>
              <Button size="sm" variant="ghost" onClick={onEdit}>
                <Pencil className="size-3.5" /> Ubah
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={remove.isPending}
                onClick={async () => {
                  const ok = await confirm({ title: `Hapus router "${router.name}"?`, message: "Kredensial tersimpan ikut terhapus.", confirmLabel: "Hapus router", destructive: true });
                  if (ok) remove.mutate(undefined);
                }}
                aria-label={`Hapus router ${router.name}`}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>
      {result && <TestResult result={result} />}
    </li>
  );
}

export function RoutersPage() {
  const perms = useNetworkPermissions();
  const routers = useQuery({ ...routersQuery, enabled: perms.canNetwork });
  const status = useQuery({ ...networkStatusQuery, enabled: perms.canNetwork });
  const [dialog, setDialog] = useState<{ router: RouterDevice | null } | null>(null);

  if (!perms.canNetwork) {
    return (
      <Page>
        <EmptyState title="Tidak punya akses">Router MikroTik hanya untuk admin, NOC, super admin & owner.</EmptyState>
      </Page>
    );
  }

  return (
    <Page className="max-w-5xl">
      <PageHeader
        title="Router MikroTik"
        description="Router PPPoE untuk isolir, buka isolir & sinkron secret pelanggan."
        actions={
          <>
            <Link to="/network/reconciliation" className={buttonClass("outline")}>
              Rekonsiliasi
            </Link>
            <Button onClick={() => setDialog({ router: null })}>
              <Plus className="size-4" /> Tambah router
            </Button>
          </>
        }
      />

      {status.data && (
        <Card className="mb-4 px-5 py-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500">Mode aksi:</span>
            {status.data.mode === "dry_run" ? <Badge tone="amber">Dry-run (router tidak diubah)</Badge> : <Badge tone="red">Live (mengubah router)</Badge>}
            {status.data.mode === "dry_run" && status.data.modeReason && <span className="text-xs text-slate-500">({status.data.modeReason})</span>}
            <span className="text-slate-500">· Router aksi:</span>
            {status.data.router ? <span className="font-medium">{status.data.router.name}</span> : <span className="text-amber-700">{status.data.routerProblem}</span>}
            <span className="text-slate-500">· Profil isolir:</span>
            <span className="font-mono">{status.data.isolateProfile}</span>
          </p>
          {perms.isSuper && (
            <p className="mt-1 text-xs text-slate-500">
              Mode dry-run & router bawaan diatur di{" "}
              <Link to="/settings" className="text-brand-700 hover:underline">
                Pengaturan
              </Link>
              .
            </p>
          )}
        </Card>
      )}

      {routers.isPending ? (
        <LoadingBlock />
      ) : routers.isError ? (
        <ErrorBlock error={routers.error} onRetry={() => void routers.refetch()} />
      ) : routers.data.length === 0 ? (
        <EmptyState icon={<RadioTower className="size-8" />} title="Belum ada router">
          Tambahkan router MikroTik (PPPoE server) supaya isolir & sinkron secret bisa dijalankan.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {routers.data.map((r) => (
              <RouterRow
                key={r.id}
                router={r}
                isDefault={status.data?.defaultRouterId === r.id}
                canManage={perms.canNetwork}
                onEdit={() => setDialog({ router: r })}
              />
            ))}
          </ul>
        </Card>
      )}
      {dialog && <RouterDialog router={dialog.router} isSuper={perms.isSuper} onClose={() => setDialog(null)} />}
    </Page>
  );
}
