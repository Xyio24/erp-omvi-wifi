/**
 * Alur provisioning satu layanan (menggantikan generator CLI di sheet "Registrasi Customer PSB"):
 *   1. Scan ONU baru di PON layanan (baca saja; boleh walau dry-run)
 *   2. Pilih SN (terisi dari tahap 1 WO) dan nomor ONU (nomor kosong terkecil dari "show gpon onu state")
 *   3. Pratinjau perintah (password disamarkan; owner/super admin/NOC boleh membukanya, diaudit)
 *   4. Jalankan: dry-run mencatat perintah; live menulis ke OLT, menyimpan (write), memverifikasi, lalu menyimpan
 *      PON/nomor ONU ke layanan dan WO serta membaca redaman ke tahap 2.
 */
import { isFinalOltRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Radar, ScanSearch } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Field, Input } from "../ui";
import { api } from "../../lib/api";
import { OLT_KEYS, oltRunQuery, type OltEffective, type OltRun, type ProvisionPreview, type ScanResult } from "../../lib/olt";
import { useApiMutation } from "../../lib/queries";
import { RunDetails } from "./run-view";

export function ModeBanner({ effective, oltName }: { effective: OltEffective; oltName?: string }) {
  return effective.mode === "live" ? (
    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      <b>MODE LIVE</b>{oltName ? ` (${oltName})` : ""}: perintah akan benar-benar dikirim ke OLT dan konfigurasi disimpan (write).
    </div>
  ) : (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <b>Dry-run</b>: {effective.reason ?? "perintah hanya dicatat"}. OLT tidak diubah.
    </div>
  );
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

  if (runId) {
    return (
      <div className="space-y-3">
        {run.data ? <RunDetails run={run.data} /> : <p className="text-sm text-slate-500">Memuat…</p>}
        {finished && (
          <Button variant="outline" size="sm" onClick={onDone}>
            Selesai
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" loading={startScan.isPending || (scanRunId !== null && scanRun.data?.status !== "ok" && scanRun.data?.status !== "failed")} onClick={() => startScan.mutate(undefined)}>
            <ScanSearch className="size-4" /> Scan ONU baru
          </Button>
          <span className="text-xs text-slate-500">Membaca OLT (hanya baca): ONU yang belum didaftarkan di PON layanan ini.</span>
        </div>
        {scanRun.data?.status === "failed" && <p className="text-sm text-red-700">{scanRun.data.error}</p>}
        {scan && (
          <div className="rounded-lg border border-slate-200 p-3 text-sm">
            <p className="mb-2 text-slate-600">
              Nomor ONU terpakai di {scan.pon}: {scan.usedIndexes.length}; nomor kosong berikutnya <b>{scan.nextFreeOnuIndex ?? "penuh"}</b>.
            </p>
            {scan.uncfg.length === 0 ? (
              <p className="text-slate-500">Tidak ada ONU baru terdeteksi di PON ini. Pastikan ONU sudah menyala dan terhubung.</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {scan.uncfg.map((u) => (
                  <li key={u.sn}>
                    <Button size="sm" variant={sn.toUpperCase() === u.sn ? "primary" : "outline"} onClick={() => setSn(u.sn)}>
                      <Radar className="size-3.5" /> <span className="font-mono">{u.sn}</span>
                      {u.model && <span className="text-xs opacity-70">{u.model}</span>}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="SN ONU" hint={initialSn ? "Terisi dari tahap 1 work order." : "4 huruf vendor + 8 digit heksadesimal."}>
          {(id) => <Input id={id} value={sn} onChange={(e) => setSn(e.target.value.toUpperCase())} className="font-mono" maxLength={12} />}
        </Field>
        <Field label="Nomor ONU di PON (1-128)" hint="Terisi dari hasil scan; dicek ulang di OLT sebelum menulis.">
          {(id) => <Input id={id} type="number" min={1} max={128} value={onuIndex} onChange={(e) => setOnuIndex(e.target.value)} />}
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" disabled={!valid} loading={doPreview.isPending} onClick={() => doPreview.mutate(reveal)}>
          Pratinjau perintah
        </Button>
        {canReveal && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={reveal} onChange={(e) => { setReveal(e.target.checked); setPreview(null); }} />
            Tampilkan password (tercatat di audit)
          </label>
        )}
      </div>

      {preview && (
        <div className="space-y-3">
          <ModeBanner effective={preview.effective} oltName={preview.oltName} />
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <span>
              {preview.oltName} · PON <span className="font-mono">{preview.ponCode}</span> · ONU <b>{preview.onuIndex}</b> · nama <span className="font-mono">{preview.onuName}</span>
            </span>
            <Badge tone={preview.templateSource === "override" ? "purple" : "slate"}>
              Template {preview.templateSource === "override" ? `khusus (${preview.templateModel ?? "model ONT"})` : "bawaan"}
            </Badge>
          </div>
          {preview.warnings.map((w) => (
            <p key={w} className="text-sm text-amber-700">{w}</p>
          ))}
          <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{preview.commands.join("\n")}</pre>
          <Button loading={execute.isPending} variant={preview.effective.mode === "live" ? "danger" : "primary"} onClick={() => execute.mutate(undefined)}>
            {preview.effective.mode === "live" ? "Jalankan ke OLT (live)" : "Jalankan (dry-run)"}
          </Button>
        </div>
      )}
    </div>
  );
}
