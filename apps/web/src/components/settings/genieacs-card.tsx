/**
 * Pengaturan "genieacs" (ACS TR-069 untuk ONT): nyalakan integrasi, alamat NBI, kredensial NBI (terenkripsi, tidak
 * pernah ditampilkan kembali), interval sinkron, jalur ganti WiFi, dan saklar "Tugas tulis live". Hanya owner/super admin.
 */
import { ACS_SETTING_LIMITS, DEFAULT_GENIEACS_SETTINGS, acsNbiUrlIssue, type GenieacsSettings } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical, KeyRound, RefreshCw, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { AcsRunDialog } from "../acs/run-view";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Field, Input, Select } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { api } from "../../lib/api";
import { ACS_KEYS, acsStatusQuery, type AcsRun } from "../../lib/acs";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";

export function GenieacsSettingsCard({ value, canEdit }: { value: Partial<GenieacsSettings> | undefined; canEdit: boolean }) {
  const current: GenieacsSettings = { ...DEFAULT_GENIEACS_SETTINGS, ...value };
  const [draft, setDraft] = useState<GenieacsSettings>(current);
  const [cred, setCred] = useState({ username: "", password: "" });
  const [runId, setRunId] = useState<string | null>(null);
  const status = useQuery(acsStatusQuery);

  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const urlIssue = draft.nbiUrl.trim() ? acsNbiUrlIssue(draft.nbiUrl.trim()) : null;
  const set = <K extends keyof GenieacsSettings>(k: K, v: GenieacsSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const save = useApiMutation({
    fn: () => api("/settings/genieacs", { method: "PUT", body: { ...draft, nbiUrl: draft.nbiUrl.trim() } }),
    invalidate: [["settings"], ...ACS_KEYS],
    success: "Pengaturan GenieACS disimpan",
  });
  const saveCred = useApiMutation({
    fn: () => api("/acs/credentials", { method: "PUT", body: cred }),
    invalidate: [...ACS_KEYS],
    success: "Kredensial NBI disimpan (terenkripsi)",
    onSuccess: () => setCred({ username: "", password: "" }),
  });
  const clearCred = useApiMutation({
    fn: () => api("/acs/credentials", { method: "PUT", body: { clear: true } }),
    invalidate: [...ACS_KEYS],
    success: "Kredensial NBI dihapus",
  });
  const { confirm } = useConfirm();
  const startRun = (path: string) => api<AcsRun>(path, { method: "POST" });
  const test = useApiMutation({ fn: () => startRun("/acs/test"), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });
  const sync = useApiMutation({ fn: () => startRun("/acs/sync"), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });

  const onSave = async () => {
    if (draft.liveWrites && !current.liveWrites) {
      const ok = await confirm({
        title: "Nyalakan 'Tugas tulis live'?",
        message: "Reboot dan ganti WiFi lewat ACS akan BENAR-BENAR dikirim ke ONT pelanggan.",
        confirmLabel: "Nyalakan tugas tulis live",
        destructive: true,
      });
      if (!ok) return;
    }
    save.mutate(undefined);
  };

  const s = status.data;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>GenieACS (TR-069) untuk ONT</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Opsional. Membaca info ONT, klien WiFi, dan status WAN dari server GenieACS; reboot dan ganti WiFi lewat ACS hanya bila &quot;Tugas tulis live&quot; menyala (bawaan: dry-run).
            Alamat NBI wajib di jaringan lokal. Panduan: docs/genieacs.md.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {current.enabled ? <Badge tone="green">Aktif</Badge> : <Badge tone="slate">Nonaktif</Badge>}
          {current.enabled && (current.liveWrites ? <Badge tone="red">Tulis LIVE</Badge> : <Badge tone="amber">Tulis dry-run</Badge>)}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Checkbox label="Aktifkan integrasi GenieACS" disabled={!canEdit} checked={draft.enabled} onChange={(e) => set("enabled", e.target.checked)} />
        </div>
        <Field
          label="Alamat NBI GenieACS"
          className="sm:col-span-2"
          error={urlIssue}
          hint={
            <>
              Contoh: http://genieacs-nbi:7557 (compose produksi) atau http://127.0.0.1:7557. NBI tidak boleh publik.
              {s?.defaultNbiUrl && !draft.nbiUrl && canEdit && (
                <>
                  {" "}
                  <button type="button" className="text-brand-700 underline" onClick={() => set("nbiUrl", s.defaultNbiUrl!)}>
                    Pakai saran server: {s.defaultNbiUrl}
                  </button>
                </>
              )}
            </>
          }
        >
          {(id) => <Input id={id} disabled={!canEdit} placeholder="http://127.0.0.1:7557" value={draft.nbiUrl} onChange={(e) => set("nbiUrl", e.target.value)} />}
        </Field>
        <Field label="Sinkron perangkat setiap (menit)" hint={`${ACS_SETTING_LIMITS.refreshMinutes[0]}-${ACS_SETTING_LIMITS.refreshMinutes[1]} menit`}>
          {(id) => <Input id={id} type="number" disabled={!canEdit} value={draft.refreshMinutes} onChange={(e) => set("refreshMinutes", Number(e.target.value))} />}
        </Field>
        <Field label="Inform dianggap basi setelah (jam)" hint="Perangkat yang lebih lama tidak menghubungi ACS ditandai di NOC.">
          {(id) => <Input id={id} type="number" disabled={!canEdit} value={draft.staleInformHours} onChange={(e) => set("staleInformHours", Number(e.target.value))} />}
        </Field>
        <Field label="Ganti WiFi pelanggan lewat" hint="OLT (bawaan, lewat CLI OLT) atau tugas ACS. Hanya satu jalur aktif pada satu waktu.">
          {(id) => (
            <Select id={id} disabled={!canEdit} value={draft.wifiChangeVia} onChange={(e) => set("wifiChangeVia", e.target.value as GenieacsSettings["wifiChangeVia"])}>
              <option value="olt">OLT</option>
              <option value="acs">ACS (GenieACS)</option>
            </Select>
          )}
        </Field>
        <div className="flex items-end">
          <Checkbox
            label={
              <span className="inline-flex items-center gap-1.5">
                <FlaskConical className="size-3.5" /> Tugas tulis live (reboot, ganti WiFi)
              </span>
            }
            disabled={!canEdit}
            checked={draft.liveWrites}
            onChange={(e) => set("liveWrites", e.target.checked)}
          />
        </div>
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button size="sm" disabled={!dirty || Boolean(urlIssue)} loading={save.isPending} onClick={onSave}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}

        <div className="space-y-3 border-t border-slate-100 pt-4 sm:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex items-center gap-1.5 text-sm font-medium text-slate-700">
              <KeyRound className="size-4 text-slate-500" /> Kredensial NBI
            </p>
            {s?.hasCredentials ? <Badge tone="green">Tersimpan (terenkripsi)</Badge> : <Badge tone="slate">Belum diisi</Badge>}
          </div>
          <p className="text-xs text-slate-500">GenieACS tidak punya otentikasi NBI bawaan; isi hanya bila NBI berada di balik proxy ber-Basic-auth. Nilai tidak pernah ditampilkan kembali.</p>
          {canEdit && (
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto]">
              <Field label="Username">{(id) => <Input id={id} autoComplete="off" value={cred.username} onChange={(e) => setCred({ ...cred, username: e.target.value })} />}</Field>
              <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="new-password" value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} />}</Field>
              <div className="flex items-end">
                <Button size="sm" disabled={!cred.username.trim() || !cred.password} loading={saveCred.isPending} onClick={() => saveCred.mutate(undefined)}>
                  Simpan
                </Button>
              </div>
              <div className="flex items-end">
                <Button size="sm" variant="outline" disabled={!s?.hasCredentials} loading={clearCred.isPending} onClick={() => clearCred.mutate(undefined)}>
                  <Trash2 className="size-3.5" /> Hapus
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-slate-100 pt-4 sm:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={!current.enabled} loading={test.isPending} onClick={() => test.mutate(undefined)}>
              Tes koneksi
            </Button>
            <Button size="sm" variant="outline" disabled={!current.enabled} loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
              <RefreshCw className="size-3.5" /> Sinkron sekarang
            </Button>
            {!current.enabled && <span className="text-xs text-slate-500">Simpan dengan integrasi aktif dulu.</span>}
          </div>
          {s && (
            <p className="text-xs text-slate-500">
              Sinkron terakhir: {s.sync.lastSyncAt ? formatDateTime(s.sync.lastSyncAt) : "belum pernah"}
              {s.sync.lastStatus === "failed" && s.sync.lastError ? ` (gagal: ${s.sync.lastError})` : s.sync.deviceCount !== null ? ` (${s.sync.deviceCount} perangkat)` : ""}
            </p>
          )}
        </div>
      </CardContent>
      {runId && <AcsRunDialog runId={runId} onClose={() => setRunId(null)} />}
    </Card>
  );
}
