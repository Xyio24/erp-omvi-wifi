/**
 * Alur provisioning satu layanan (menggantikan generator CLI di sheet "Registrasi Customer PSB"):
 *   1. Scan ONU baru di PON layanan (baca saja; boleh walau simulasi)
 *   2. Pilih SN (terisi dari tahap 1 WO) dan nomor ONU (nomor kosong terkecil dari "show gpon onu state")
 *   3. Pratinjau perintah (password disamarkan; owner/super admin/NOC boleh membukanya, diaudit)
 *   4. Jalankan: simulasi mencatat perintah; LIVE (setelah konfirmasi bermode) menulis ke OLT, menyimpan (write),
 *      memverifikasi, lalu menyimpan PON/nomor ONU ke layanan dan WO serta membaca redaman ke tahap 2.
 */
import { isFinalOltRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Radar, ScanSearch } from "lucide-react";
import { useState } from "react";
import { Button, Checkbox, ErrorBlock, Field, Input, LoadingState, ModeStrip, StatusTag } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { api } from "../../lib/api";
import { OLT_KEYS, oltRunQuery, type OltEffective, type OltRun, type ProvisionPreview, type ScanResult } from "../../lib/olt";
import { useApiMutation } from "../../lib/queries";
import { CommandBlock, DeviceNotice } from "./device-notice";
import { deviceLabel, oltModeEntry, writeActionLabel, writeActionVariant } from "./modes";
import { RunDetails } from "./run-view";

/** Strip mode satu OLT (mode efektif + alasannya). Nama lama dipertahankan untuk pemanggil. */
export function ModeBanner({ effective, oltName }: { effective: OltEffective; oltName?: string }) {
  return <ModeStrip devices={[oltModeEntry({ name: oltName ?? "", effective })]} />;
}

export function ProvisionFlow({
  subscriptionId,
  workOrderId,
  initialSn,
  canReveal,
  onDone,
}: {
  subscriptionId: string;
  workOrderId?: string | null;
  initialSn?: string | null;
  canReveal: boolean;
  onDone?: () => void;
}) {
  const [scanRunId, setScanRunId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [sn, setSn] = useState(initialSn ?? "");
  const [onuIndex, setOnuIndex] = useState("");
  const [reveal, setReveal] = useState(false);
  const [preview, setPreview] = useState<ProvisionPreview | null>(null);
  const { confirm } = useConfirm();

  const scanRun = useQuery(oltRunQuery(scanRunId));
  const scan = scanRun.data?.status === "ok" ? (scanRun.data.result as unknown as ScanResult | null) : null;
  const run = useQuery(oltRunQuery(runId));

  const startScan = useApiMutation({
    fn: () => api<OltRun>(`/olt/subscriptions/${subscriptionId}/scan`, { method: "POST" }),
    onSuccess: (r) => setScanRunId(r.id),
  });
  const body = () => ({ sn: sn.trim(), onuIndex: Number(onuIndex), workOrderId: workOrderId ?? null });
  const doPreview = useApiMutation({
    fn: (withReveal: boolean) =>
      api<ProvisionPreview>(`/olt/subscriptions/${subscriptionId}/provision/preview`, { method: "POST", body: { ...body(), reveal: withReveal } }),
    onSuccess: (p) => setPreview(p),
  });
  const execute = useApiMutation({
    fn: () => api<OltRun>(`/olt/subscriptions/${subscriptionId}/provision`, { method: "POST", body: body() }),
    invalidate: [...OLT_KEYS, ["work-orders"], ["customers"]],
    onSuccess: (r) => setRunId(r.id),
  });

  // Isi nomor ONU otomatis dari hasil scan bila belum diisi
  if (scan?.nextFreeOnuIndex && onuIndex === "" && scanRun.data) setOnuIndex(String(scan.nextFreeOnuIndex));

  const finished = run.data && isFinalOltRunStatus(run.data.status);
  const valid = sn.trim().length === 12 && Number(onuIndex) >= 1 && Number(onuIndex) <= 128;
  const scanning = startScan.isPending || (scanRunId !== null && scanRun.data?.status !== "ok" && scanRun.data?.status !== "failed" && !scanRun.isError);

  async function runProvision(p: ProvisionPreview) {
    if (p.effective.mode === "live") {
      const ok = await confirm({
        title: "Jalankan provisioning ke OLT?",
        message: `ONU ${p.onuIndex} di PON ${p.ponCode} didaftarkan sungguhan dan konfigurasi OLT disimpan (write).`,
        confirmLabel: "Jalankan ke OLT",
        destructive: true,
        mode: { live: true, device: deviceLabel("OLT", p.oltName) },
      });
      if (!ok) return;
    }
    execute.mutate(undefined);
  }

  if (runId) {
    return (
      <div className="space-y-3">
        {run.isError ? (
          <ErrorBlock error={run.error} onRetry={() => void run.refetch()} />
        ) : run.data ? (
          <RunDetails run={run.data} />
        ) : (
          <LoadingState label="Memuat hasil provisioning…" />
        )}
        {finished && (
          <Button variant="outline" size="sm" onClick={onDone}>
            Selesai
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="space-y-2" aria-label="Scan ONU baru">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button size="sm" variant="outline" loading={scanning} onClick={() => startScan.mutate(undefined)}>
            <ScanSearch className="size-4" aria-hidden /> Scan ONU baru
          </Button>
          <span className="text-xs text-ink-muted">Hanya membaca OLT: ONU yang belum didaftarkan di PON layanan ini.</span>
        </div>
        {scanning && scanRunId !== null && <LoadingState label="Membaca OLT…" className="py-3" />}
        {scanRun.isError && <ErrorBlock error={scanRun.error} onRetry={() => void scanRun.refetch()} />}
        {scanRun.data?.status === "failed" && <DeviceNotice tone="danger">{scanRun.data.error ?? "Scan gagal."}</DeviceNotice>}
        {scan && (
          <div className="space-y-2 rounded-control border border-outline p-3 text-sm text-ink">
            <p>
              Nomor ONU terpakai di <span className="font-mono">{scan.pon}</span>: <span className="tabular-nums">{scan.usedIndexes.length}</span>; nomor
              kosong berikutnya <b className="tabular-nums">{scan.nextFreeOnuIndex ?? "penuh"}</b>.
            </p>
            {scan.uncfg.length === 0 ? (
              <p className="text-ink-muted">Tidak ada ONU baru terdeteksi di PON ini. Pastikan ONU sudah menyala dan terhubung.</p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label="ONU baru terdeteksi">
                {scan.uncfg.map((u) => {
                  const chosen = sn.toUpperCase() === u.sn;
                  return (
                    <li key={u.sn}>
                      <Button size="sm" variant={chosen ? "primary" : "outline"} aria-pressed={chosen} onClick={() => setSn(u.sn)}>
                        <Radar className="size-3.5" aria-hidden /> <span className="font-mono">{u.sn}</span>
                        {u.model && <span className="text-xs font-normal">{u.model}</span>}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="SN ONU" hint={initialSn ? "Terisi dari tahap 1 work order." : "4 huruf vendor + 8 digit heksadesimal."}>
          {(id, describedBy) => (
            // Huruf kapital di SN disengaja: SN GPON memang kapital (plan 7.5, input SN)
            <Input id={id} aria-describedby={describedBy} value={sn} onChange={(e) => setSn(e.target.value.toUpperCase())} className="font-mono" maxLength={12} autoComplete="off" />
          )}
        </Field>
        <Field label="Nomor ONU di PON (1-128)" hint="Terisi dari hasil scan; dicek ulang di OLT sebelum menulis.">
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} type="number" inputMode="numeric" min={1} max={128} value={onuIndex} onChange={(e) => setOnuIndex(e.target.value)} />
          )}
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="outline" size="sm" disabled={!valid} loading={doPreview.isPending} onClick={() => doPreview.mutate(reveal)}>
          Pratinjau perintah
        </Button>
        {canReveal && (
          <Checkbox
            label="Tampilkan password (tercatat di audit)"
            checked={reveal}
            onChange={(e) => {
              setReveal(e.target.checked);
              setPreview(null);
            }}
          />
        )}
      </div>
      {!valid && <p className="text-xs text-ink-muted">Isi SN 12 karakter dan nomor ONU 1-128 untuk membuka pratinjau.</p>}

      {preview && (
        <section className="space-y-3" aria-label="Pratinjau perintah">
          <ModeBanner effective={preview.effective} oltName={preview.oltName} />
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink">
            <span>
              {preview.oltName} · PON <span className="font-mono">{preview.ponCode}</span> · ONU <b className="tabular-nums">{preview.onuIndex}</b> · nama{" "}
              <span className="font-mono">{preview.onuName}</span>
            </span>
            <StatusTag meta={{ label: `Template ${preview.templateSource === "override" ? `khusus (${preview.templateModel ?? "model ONT"})` : "bawaan"}`, family: "neutral" }} />
          </div>
          {preview.warnings.map((w) => (
            <DeviceNotice key={w} tone="warning">
              {w}
            </DeviceNotice>
          ))}
          <CommandBlock label="Perintah provisioning" commands={preview.commands} maxHeight="max-h-72" />
          <Button loading={execute.isPending} variant={writeActionVariant(preview.effective.mode)} onClick={() => void runProvision(preview)}>
            {writeActionLabel(preview.effective.mode, "Jalankan ke OLT", "Simulasikan provisioning")}
          </Button>
        </section>
      )}
    </div>
  );
}
