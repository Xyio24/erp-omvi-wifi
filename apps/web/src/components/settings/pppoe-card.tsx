/**
 * Blok Pengaturan › Password PPPoE (keputusan pemilik #40a): mode password bersama (bawaan) atau unik per
 * layanan, dan password bersama itu sendiri. Password hanya ditulis; nilainya tidak pernah ditampilkan lagi.
 */
import { DEFAULT_PPPOE_SETTINGS, PPPOE_MODE_LABELS, PPPOE_MODES, pppoeSharedPasswordIssue, type PppoeMode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Button, ErrorState, Field, Input, LoadingState, Select, StatusGlyph, StatusTag } from "../ui";
import { api } from "../../lib/api";
import { pppoeSharedQuery } from "../../lib/pppoe";
import { useApiMutation } from "../../lib/queries";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

function WarningNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-warning-strong">
      <StatusGlyph shape="triangle" className="mt-1" />
      <span>{children}</span>
    </p>
  );
}

export function PppoeSettingsCard({ value, canEdit }: { value: { mode?: string } | undefined; canEdit: boolean }) {
  const savedMode: PppoeMode = value?.mode === "unique" ? "unique" : DEFAULT_PPPOE_SETTINGS.mode;
  const [mode, setMode] = useState<PppoeMode>(savedMode);
  const [password, setPassword] = useState("");
  const status = useQuery({ ...pppoeSharedQuery, enabled: canEdit });
  const problem = password ? pppoeSharedPasswordIssue(password) : null;

  const saveMode = useApiMutation({
    fn: () => api("/settings/pppoe", { method: "PUT", body: { mode } }),
    invalidate: [["settings"], ["pppoe-shared"], ["go-live"]],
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
    <SettingsBlock
      id={blockDomId("pppoe")}
      title="Password PPPoE"
      description={
        <>
          Keputusan pemilik: semua pelanggan (termasuk pemasangan baru) memakai satu password PPPoE yang sama. Username tetap ID pelanggan. Risiko yang diterima: ID mudah
          ditebak, dan pelanggan yang diisolir bisa memakai ID tetangga; kurangi dengan &quot;only-one=yes&quot; di semua profil PPP MikroTik.
        </>
      }
      status={
        savedMode === "shared" && canEdit && s ? (
          <StatusTag meta={s.hasSharedPassword ? { label: "Password bersama sudah diisi", family: "success" } : { label: "Password bersama belum diisi", family: "danger" }} />
        ) : null
      }
      saveBar={canEdit && <SaveBar blockKey="pppoe" dirty={mode !== savedMode} saving={saveMode.isPending} saveLabel="Simpan mode" onSave={() => saveMode.mutate(undefined)} onReset={() => setMode(savedMode)} />}
    >
      <div className="space-y-4">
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

        {savedMode === "shared" && (
          <div className="space-y-3 border-t border-outline pt-4">
            <h4 className="text-sm font-semibold text-ink">Password bersama</h4>
            {canEdit && status.isPending && <LoadingState label="Memeriksa password bersama…" className="py-2" />}
            {canEdit && status.isError && <ErrorState title="Status password bersama gagal dimuat" error={status.error} onRetry={() => void status.refetch()} />}
            {canEdit && s && !s.hasSharedPassword && (
              <WarningNote>
                Selama belum diisi, layanan baru bisa dibuat tetapi tidak bisa diaktifkan atau diprovisioning. Isi dengan password yang SAMA dengan password lama pelanggan
                hasil migrasi.
              </WarningNote>
            )}
            {canEdit && s && s.hasSharedPassword && (s.mismatchCount > 0 || s.withoutPasswordCount > 0) && (
              <WarningNote>
                {s.mismatchCount > 0 && <span>{s.mismatchCount} layanan aktif menyimpan password yang berbeda dari password bersama. </span>}
                {s.withoutPasswordCount > 0 && <span>{s.withoutPasswordCount} layanan aktif belum punya password tersimpan di ERP.</span>}
              </WarningNote>
            )}
            {canEdit ? (
              <>
                <Field
                  label={s?.hasSharedPassword ? "Ganti password bersama" : "Password bersama"}
                  hint={"4–64 karakter ASCII tanpa spasi dan tanpa ? \\ | ' \" ` . Tidak pernah ditampilkan lagi setelah disimpan."}
                  error={problem ?? undefined}
                >
                  {(id, describedBy) => (
                    <Input
                      id={id}
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      aria-invalid={Boolean(problem)}
                      aria-describedby={describedBy}
                    />
                  )}
                </Field>
                <BlockNote>
                  Hanya berlaku untuk layanan BARU. Layanan yang sudah terpasang tetap memakai password lamanya (router dan ONU tidak diubah otomatis). Perubahan tercatat
                  di audit log tanpa nilainya.
                </BlockNote>
                <div className="flex justify-end">
                  <Button size="sm" disabled={!password || Boolean(problem)} loading={savePassword.isPending} onClick={() => savePassword.mutate(undefined)}>
                    Simpan password
                  </Button>
                </div>
              </>
            ) : (
              <BlockNote>Hanya Owner / Super Admin yang dapat mengisi password bersama.</BlockNote>
            )}
          </div>
        )}
      </div>
    </SettingsBlock>
  );
}
