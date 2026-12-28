/**
 * Pengaturan "genieacs" (ACS TR-069 untuk ONT): nyalakan integrasi, alamat NBI, kredensial NBI (terenkripsi, tidak
 * pernah ditampilkan kembali), interval sinkron, dan jalur ganti WiFi. Saklar "tugas tulis live" ada di blok
 * Saklar perangkat live (live-switches.tsx) bersama saklar router dan OLT; nilainya ikut dikirim apa adanya di sini.
 * Hanya owner/super admin.
 */
import { ACS_SETTING_LIMITS, DEFAULT_GENIEACS_SETTINGS, acsNbiUrlIssue, type GenieacsSettings } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { AcsRunDialog } from "../acs/run-view";
import { Button, Checkbox, ErrorState, Field, Input, ModeChip, Select, StatusTag } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { api } from "../../lib/api";
import { ACS_KEYS, acsStatusQuery, type AcsRun } from "../../lib/acs";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";
import { formatDateTime } from "../../lib/utils";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

export function GenieacsSettingsCard({ value, canEdit }: { value: Partial<GenieacsSettings> | undefined; canEdit: boolean }) {
  const current: GenieacsSettings = { ...DEFAULT_GENIEACS_SETTINGS, ...value };
  const [draft, setDraft] = useState<GenieacsSettings>(current);
  const [cred, setCred] = useState({ username: "", password: "" });
  const [runId, setRunId] = useState<string | null>(null);
  const status = useQuery(acsStatusQuery);
  const { confirm } = useConfirm();

  const dirty = !sameJson(draft, current);
  const urlIssue = draft.nbiUrl.trim() ? acsNbiUrlIssue(draft.nbiUrl.trim()) : null;
  const set = <K extends keyof GenieacsSettings>(k: K, v: GenieacsSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const save = useApiMutation({
    // liveWrites selalu dari nilai tersimpan: saklar itu hanya diubah di blok Saklar perangkat live
    fn: () => api("/settings/genieacs", { method: "PUT", body: { ...draft, liveWrites: current.liveWrites, nbiUrl: draft.nbiUrl.trim() } }),
    invalidate: [["settings"], ["go-live"], ...ACS_KEYS],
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
  const startRun = (path: string) => api<AcsRun>(path, { method: "POST" });
  const test = useApiMutation({ fn: () => startRun("/acs/test"), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });
  const sync = useApiMutation({ fn: () => startRun("/acs/sync"), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });

  const s = status.data;
  return (
    <SettingsBlock
      id={blockDomId("genieacs")}
      title="GenieACS (TR-069) untuk ONT"
      description="Opsional. Membaca info ONT, klien WiFi, dan status WAN dari server GenieACS. Alamat NBI wajib di jaringan lokal. Panduan: docs/genieacs.md."
      status={
        <>
          <StatusTag meta={current.enabled ? { label: "Aktif", family: "success" } : { label: "Nonaktif", family: "neutral" }} />
          {current.enabled && <ModeChip mode={current.liveWrites ? "live" : "dry_run"} device="tulis ACS" />}
        </>
      }
      saveBar={
        canEdit && (
          <SaveBar
            blockKey="genieacs"
            dirty={dirty}
            saving={save.isPending}
            problem={urlIssue ? `Alamat NBI: ${urlIssue}` : null}
            onSave={() => save.mutate(undefined)}
            onReset={() => setDraft(current)}
          />
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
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
                  <button
                    type="button"
                    className="font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                    onClick={() => set("nbiUrl", s.defaultNbiUrl!)}
                  >
                    Pakai saran server: {s.defaultNbiUrl}
                  </button>
                </>
              )}
            </>
          }
        >
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} disabled={!canEdit} placeholder="http://127.0.0.1:7557" value={draft.nbiUrl} onChange={(e) => set("nbiUrl", e.target.value)} />
          )}
        </Field>
        <Field label="Sinkron perangkat setiap (menit)" hint={`${ACS_SETTING_LIMITS.refreshMinutes[0]}-${ACS_SETTING_LIMITS.refreshMinutes[1]} menit`}>
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} type="number" disabled={!canEdit} value={draft.refreshMinutes} onChange={(e) => set("refreshMinutes", Number(e.target.value))} />
          )}
        </Field>
        <Field label="Inform dianggap basi setelah (jam)" hint="Perangkat yang lebih lama tidak menghubungi ACS ditandai di NOC.">
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} type="number" disabled={!canEdit} value={draft.staleInformHours} onChange={(e) => set("staleInformHours", Number(e.target.value))} />
          )}
        </Field>
        <Field label="Ganti WiFi pelanggan lewat" hint="OLT (bawaan, lewat CLI OLT) atau tugas ACS. Hanya satu jalur aktif pada satu waktu." className="sm:col-span-2">
          {(id, describedBy) => (
            <Select id={id} aria-describedby={describedBy} disabled={!canEdit} value={draft.wifiChangeVia} onChange={(e) => set("wifiChangeVia", e.target.value as GenieacsSettings["wifiChangeVia"])}>
              <option value="olt">OLT</option>
              <option value="acs">ACS (GenieACS)</option>
            </Select>
          )}
        </Field>
        <BlockNote className="sm:col-span-2">Reboot dan ganti WiFi lewat ACS dikirim sungguhan hanya bila saklar tulis ACS di blok Saklar perangkat live menyala.</BlockNote>

        <div className="space-y-3 border-t border-outline pt-4 sm:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold text-ink">Kredensial NBI</h4>
            {s && <StatusTag meta={s.hasCredentials ? { label: "Tersimpan (terenkripsi)", family: "success" } : { label: "Belum diisi", family: "neutral" }} />}
          </div>
          <BlockNote>GenieACS tidak punya otentikasi NBI bawaan; isi hanya bila NBI berada di balik proxy ber-Basic-auth. Nilai tidak pernah ditampilkan kembali.</BlockNote>
          {canEdit && (
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto]">
              <Field label="Username">{(id) => <Input id={id} autoComplete="off" value={cred.username} onChange={(e) => setCred({ ...cred, username: e.target.value })} />}</Field>
              <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="new-password" value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} />}</Field>
              <div className="flex items-end">
                <Button size="sm" disabled={!cred.username.trim() || !cred.password} loading={saveCred.isPending} onClick={() => saveCred.mutate(undefined)}>
                  Simpan kredensial
                </Button>
              </div>
              <div className="flex items-end">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!s?.hasCredentials}
                  loading={clearCred.isPending}
                  onClick={async () => {
                    const ok = await confirm({
                      title: "Hapus kredensial NBI?",
                      message: "Bila NBI berada di balik proxy ber-Basic-auth, sinkron ACS akan gagal sampai kredensial diisi lagi.",
                      confirmLabel: "Hapus kredensial",
                      destructive: true,
                    });
                    if (ok) clearCred.mutate(undefined);
                  }}
                >
                  Hapus kredensial
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-outline pt-4 sm:col-span-2">
          <h4 className="text-sm font-semibold text-ink">Koneksi dan sinkron</h4>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={!current.enabled} loading={test.isPending} onClick={() => test.mutate(undefined)}>
              Tes koneksi
            </Button>
            <Button size="sm" variant="outline" disabled={!current.enabled} loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
              <RefreshCw className="size-4" aria-hidden /> Sinkron sekarang
            </Button>
            {!current.enabled && <BlockNote>Simpan dengan integrasi aktif dulu.</BlockNote>}
          </div>
          {status.isError ? (
            <ErrorState title="Status ACS gagal dimuat" error={status.error} onRetry={() => void status.refetch()} />
          ) : s ? (
            <BlockNote>
              Sinkron terakhir: {s.sync.lastSyncAt ? formatDateTime(s.sync.lastSyncAt) : "belum pernah"}
              {s.sync.lastStatus === "failed" && s.sync.lastError ? ` (gagal: ${s.sync.lastError})` : s.sync.deviceCount !== null ? ` (${s.sync.deviceCount} perangkat)` : ""}
            </BlockNote>
          ) : null}
        </div>
      </div>
      {runId && <AcsRunDialog runId={runId} onClose={() => setRunId(null)} />}
    </SettingsBlock>
  );
}
