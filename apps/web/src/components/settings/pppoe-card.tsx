/**
 * Kartu Pengaturan › Password PPPoE (keputusan pemilik #40a): mode password bersama (bawaan) atau unik per
 * layanan, dan password bersama itu sendiri. Password hanya ditulis; nilainya tidak pernah ditampilkan lagi.
 */
import { DEFAULT_PPPOE_SETTINGS, PPPOE_MODE_LABELS, PPPOE_MODES, pppoeSharedPasswordIssue, type PppoeMode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, KeyRound, Save } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, Select } from "../ui";
import { api } from "../../lib/api";
import { pppoeSharedQuery } from "../../lib/pppoe";
import { useApiMutation } from "../../lib/queries";

export function PppoeSettingsCard({ value, canEdit }: { value: { mode?: string } | undefined; canEdit: boolean }) {
  const savedMode: PppoeMode = value?.mode === "unique" ? "unique" : DEFAULT_PPPOE_SETTINGS.mode;
  const [mode, setMode] = useState<PppoeMode>(savedMode);
  const [password, setPassword] = useState("");
  const status = useQuery({ ...pppoeSharedQuery, enabled: canEdit });
  const problem = password ? pppoeSharedPasswordIssue(password) : null;

  const saveMode = useApiMutation({
    fn: () => api("/settings/pppoe", { method: "PUT", body: { mode } }),
    invalidate: [["settings"], ["pppoe-shared"]],
    success: "Mode password PPPoE disimpan",
  });
  const savePassword = useApiMutation({
    fn: () => api("/pppoe-shared/password", { method: "PUT", body: { password } }),
    invalidate: [["settings"], ["pppoe-shared"], ["go-live"]],
    success: "Password PPPoE bersama disimpan",
    onSuccess: () => setPassword(""),
  });
  const s = status.data;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Password PPPoE</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Keputusan pemilik: semua pelanggan (termasuk pemasangan baru) memakai satu password PPPoE yang sama. Username tetap ID pelanggan. Risiko yang diterima:
            ID mudah ditebak, dan pelanggan yang diisolir bisa memakai ID tetangga; kurangi dengan &quot;only-one=yes&quot; di semua profil PPP MikroTik.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field label="Mode">
          {(id) => (
            <Select id={id} value={mode} disabled={!canEdit} onChange={(e) => setMode(e.target.value as PppoeMode)}>
              {PPPOE_MODES.map((m) => (
                <option key={m} value={m}>
                  {PPPOE_MODE_LABELS[m]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {canEdit && mode !== savedMode && (
          <div className="flex justify-end">
            <Button size="sm" loading={saveMode.isPending} onClick={() => saveMode.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan mode
            </Button>
          </div>
        )}

        {savedMode === "shared" && (
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <KeyRound className="size-4 text-slate-400" />
              <span className="font-medium text-slate-800">Password bersama</span>
              {canEdit && s ? (
                s.hasSharedPassword ? <Badge tone="green">Sudah diisi</Badge> : <Badge tone="red">Belum diisi</Badge>
              ) : null}
            </div>
            {canEdit && s && !s.hasSharedPassword && (
              <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="size-4 shrink-0" />
                Selama belum diisi, layanan baru bisa dibuat tetapi tidak bisa diaktifkan atau diprovisioning. Isi dengan password yang SAMA dengan password lama
                pelanggan hasil migrasi.
              </p>
            )}
            {canEdit && s && s.hasSharedPassword && (s.mismatchCount > 0 || s.withoutPasswordCount > 0) && (
              <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="size-4 shrink-0" />
                {s.mismatchCount > 0 && <span>{s.mismatchCount} layanan aktif menyimpan password yang berbeda dari password bersama. </span>}
                {s.withoutPasswordCount > 0 && <span>{s.withoutPasswordCount} layanan aktif belum punya password tersimpan di ERP.</span>}
              </p>
            )}
            {canEdit ? (
              <>
                <Field label={s?.hasSharedPassword ? "Ganti password bersama" : "Password bersama"} hint={"4–64 karakter ASCII tanpa spasi dan tanpa ? \\ | ' \" ` . Tidak pernah ditampilkan lagi setelah disimpan."} error={problem ?? undefined}>
                  {(id) => (
                    <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" aria-invalid={Boolean(problem)} />
                  )}
                </Field>
                <p className="text-xs text-slate-500">
                  Hanya berlaku untuk layanan BARU. Layanan yang sudah terpasang tetap memakai password lamanya (router dan ONU tidak diubah otomatis). Perubahan tercatat di audit log tanpa nilainya.
                </p>
                <div className="flex justify-end">
                  <Button size="sm" disabled={!password || Boolean(problem)} loading={savePassword.isPending} onClick={() => savePassword.mutate(undefined)}>
                    <Save className="size-3.5" /> Simpan password
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500">Hanya Owner / Super Admin yang dapat mengisi password bersama.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
