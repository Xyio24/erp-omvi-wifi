/**
 * Panel "Validasi" di detail work order untuk validator (owner, super admin, atau role yang diizinkan di
 * Pengaturan › Work order): checklist kelengkapan, pratinjau SEMUA efek (aktivasi, pembayaran, stok, fee, router,
 * topologi), pilihan "Validasi tanpa potong stok", dan dialog konfirmasi. Pratinjau dihitung server di transaksi yang
 * dibatalkan, jadi angkanya sama dengan yang akan terjadi.
 */
import { formatRupiah, PAYMENT_METHOD_LABELS, WO_TYPE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Circle, Copy, ExternalLink, ShieldCheck, XCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Dialog, ErrorBlock, Field, Input, LoadingBlock, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { WO_KEYS, useApiMutation } from "../../lib/queries";
import type { WoDetail, WoValidationEffects, WoValidationPreview, WoValidationResult } from "../../lib/types";
import { formatDate } from "../../lib/utils";

interface ValidateBody {
  installDate: string | null;
  skipStock: { reason: string } | null;
}

const FEE_LABELS: Record<string, string> = { psb_fee: "Fee PSB teknisi", ae_fee: "Fee AE/sales", cashback: "Cashback pelanggan", other: "Lainnya" };

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-slate-50 py-1.5 text-sm last:border-0">
      <span className="shrink-0 text-slate-500">{label}</span>
      <span className="text-right text-slate-800">{children}</span>
    </div>
  );
}

const qty = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");

/** Daftar efek yang akan terjadi, dipakai di pratinjau & dialog konfirmasi. */
export function EffectsList({ effects }: { effects: WoValidationEffects }) {
  const e = effects;
  return (
    <div className="space-y-3">
      {e.activation && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Aktivasi layanan</p>
          <Row label="Pelanggan">
            {e.customer ? `${e.customer.code} · ${e.customer.name}` : "–"}
          </Row>
          <Row label="Aktif sejak">{formatDate(e.activation.psbDate)}</Row>
          <Row label="Jatuh tempo pertama">{e.activation.isFasum ? "Fasum (tanpa jatuh tempo)" : formatDate(e.activation.nextDueDate)}</Row>
          {e.activation.packageName && <Row label="Paket">{e.activation.packageName}</Row>}
        </div>
      )}

      {(e.payment || e.paymentNote) && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Pembayaran pertama</p>
          {e.payment ? (
            <>
              <Row label="Nominal">
                {formatRupiah(e.payment.amount)}
                {e.payment.overridden && <span className="ml-1 text-xs text-amber-700">(harga paket {formatRupiah(e.payment.normalAmount)})</span>}
              </Row>
              <Row label="Masuk ke">
                {e.payment.accountName} · {PAYMENT_METHOD_LABELS[e.payment.method]}
              </Row>
              <Row label="Periode">
                {formatDate(e.payment.periodStart)} – {formatDate(e.payment.periodEnd)}
              </Row>
            </>
          ) : (
            <p className="text-sm text-slate-600">{e.paymentNote}</p>
          )}
        </div>
      )}

      {(e.onu.length > 0 || e.topology.length > 0) && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Perangkat & topologi</p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700">
            {[...e.onu, ...e.topology].map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}

      {e.stock && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            {e.stock.mode === "consume" ? "Material (stok keluar)" : "Material kembali ke gudang"}
          </p>
          {e.stock.skipped && <p className="mb-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800">Stok tidak disentuh; baris dicatat di riwayat WO. Alasan: {e.stock.reason}</p>}
          <ul className="space-y-0.5 text-sm">
            {e.stock.lines.map((l) => (
              <li key={l.itemId} className="flex justify-between gap-3">
                <span className="text-slate-700">{l.name}</span>
                <span className={l.shortage > 0 ? "font-medium text-red-600" : "text-slate-700"}>
                  {qty(l.qty)}
                  {l.unit ? ` ${l.unit}` : ""}
                  {l.balance !== null && <span className="ml-1 text-xs text-slate-400">(stok {qty(l.balance)})</span>}
                  {l.shortage > 0 && <span className="ml-1 text-xs">kurang {qty(l.shortage)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {e.fees.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Fee yang dicatat</p>
          {e.fees.map((f, i) => (
            <Row key={i} label={`${FEE_LABELS[f.type] ?? f.type}${f.staffName ? ` · ${f.staffName}` : ""}`}>
              {formatRupiah(f.amount)}
            </Row>
          ))}
        </div>
      )}

      {e.network && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Router MikroTik (setelah simpan)</p>
          <p className="text-sm text-slate-700">
            <Badge tone={e.network.mode === "live" ? "red" : "amber"}>{e.network.mode === "live" ? "LIVE" : "Dry-run"}</Badge> {e.network.description}
          </p>
        </div>
      )}

      {(e.powerReadings > 0 || e.photos > 0) && (
        <p className="text-sm text-slate-600">
          {[e.powerReadings > 0 && `${e.powerReadings} pengukuran redaman dicatat`, e.photos > 0 && `${e.photos} foto ditautkan ke data induknya`].filter(Boolean).join(" · ")}
        </p>
      )}

      {e.review.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
          <p className="mb-0.5 flex items-center gap-1 font-medium">
            <AlertTriangle className="size-4" /> Perlu ditinjau
          </p>
          <ul className="list-disc pl-5">
            {e.review.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ChecklistView({ wo }: { wo: WoDetail }) {
  const done = wo.checklist.filter((c) => c.done).length;
  return (
    <div>
      <p className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Kelengkapan hasil
        <Badge tone={done === wo.checklist.length ? "green" : "red"}>
          {done}/{wo.checklist.length}
        </Badge>
      </p>
      <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        {wo.checklist.map((c) => (
          <li key={c.key} className="flex items-center gap-2 text-sm">
            {c.done ? <CheckCircle2 className="size-4 shrink-0 text-green-600" /> : <XCircle className="size-4 shrink-0 text-red-500" />}
            <span className={c.done ? "text-slate-700" : "font-medium text-red-700"}>{c.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Satu pesan WhatsApp untuk pelanggan hasil validasi (aktivasi, tiket selesai): teks + salin / wa.me bila mode manual
 * (termasuk pesan yang ditahan karena kirim otomatis mati), atau keterangan diantrekan; gagal dibuat = peringatan.
 */
export function ValidationMessageBlock({ title, message }: { title: string; message: { ok: true; mode: "auto" | "manual"; text: string; waMeLink: string | null } | { ok: false; error: string } }) {
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Teks pesan disalin");
    } catch {
      toast.error("Gagal menyalin; pilih teks lalu salin manual");
    }
  }
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      {message.ok ? (
        <>
          <WhatsAppBubble text={message.text} />
          {message.mode === "manual" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void copy(message.text)}>
                <Copy className="size-3.5" /> Salin teks
              </Button>
              {message.waMeLink && (
                <a
                  href={message.waMeLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50"
                >
                  <ExternalLink className="size-3.5" /> Buka WhatsApp
                </a>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500">Diantrekan untuk dikirim otomatis.</p>
          )}
        </>
      ) : (
        <p className="text-sm text-amber-700">Pesan belum dibuat: {message.error}</p>
      )}
    </div>
  );
}

/** Hasil setelah validasi: aksi router & pesan untuk pelanggan (aktivasi, tiket selesai; salin / wa.me bila mode manual). */
export function ValidationResultDialog({ result, onClose }: { result: WoValidationResult; onClose: () => void }) {
  const msg = result.afterCommit.activationMessage;
  const extra = result.afterCommit.messages ?? [];
  return (
    <Dialog open onClose={onClose} title="Work order tervalidasi" description="Semua efek tersimpan dan work order ditutup otomatis." footer={<Button onClick={onClose}>Selesai</Button>}>
      <div className="space-y-4">
        <EffectsList effects={result.effects} />
        {result.afterCommit.network.length > 0 && (
          <p className="text-sm text-slate-700">
            Aksi router diantrekan ({result.afterCommit.network[0]!.mode === "dry_run" ? "dry-run: hanya dicatat" : "live"}).
          </p>
        )}
        {msg && <ValidationMessageBlock title="Pesan aktivasi untuk pelanggan" message={msg} />}
        {extra.map((m, i) => (
          <ValidationMessageBlock key={m.ok ? m.messageId : `${m.templateKey}-${i}`} title={m.label} message={m} />
        ))}
      </div>
    </Dialog>
  );
}

/** onValidated: hasil dipegang halaman induk karena halaman detail dimuat ulang (status berubah) setelah validasi. */
export function ValidationPanel({ wo, onValidated }: { wo: WoDetail; onValidated: (r: WoValidationResult) => void }) {
  const [installDate, setInstallDate] = useState("");
  const [skipStock, setSkipStock] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);

  const body: ValidateBody = { installDate: installDate || null, skipStock: skipStock && reason.trim() ? { reason: reason.trim() } : null };
  const hasDate = wo.type === "psb" || wo.type === "relocate" || wo.type === "build_rk" || wo.type === "build_odp";
  const preview = useQuery({
    queryKey: ["work-orders", "validation-preview", wo.id, wo.updatedAt, body.installDate, body.skipStock?.reason ?? null],
    queryFn: () => api<WoValidationPreview>(`/work-orders/${wo.id}/validation/preview`, { method: "POST", body }),
    retry: false,
    staleTime: 0,
  });
  const data = preview.data;
  const hasStockLines = Boolean(data?.effects?.stock?.lines.length);
  const shortage = Boolean(data?.effects?.stock?.shortages.length);

  const run = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/validate`, { method: "POST", body }),
    invalidate: WO_KEYS,
    success: "Work order divalidasi dan ditutup",
    onSuccess: (r) => {
      setConfirm(false);
      if (r.validation) onValidated(r.validation);
    },
  });

  const canSubmit = Boolean(data?.ready) && !run.isPending;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-brand-700" /> Validasi {WO_TYPE_LABELS[wo.type]}
        </CardTitle>
        {data && <Badge tone={data.ready ? "green" : "red"}>{data.ready ? "Siap divalidasi" : "Belum bisa divalidasi"}</Badge>}
      </CardHeader>
      <CardContent className="space-y-4">
        <ChecklistView wo={wo} />

        <div className="grid gap-3 sm:grid-cols-2">
          {hasDate && (
            <Field label="Tanggal pemasangan" hint="Kosong = tanggal di hasil kerja teknisi, atau tanggal hasil kerja diterima server (bukan tanggal validasi). Tidak boleh di masa depan.">
              {(id) => <Input id={id} type="date" value={installDate} onChange={(e) => setInstallDate(e.target.value)} />}
            </Field>
          )}
          {hasStockLines && (
            <div className="space-y-2 sm:col-span-2">
              <Checkbox label="Validasi tanpa potong stok (stok belum dimigrasi)" checked={skipStock} onChange={(e) => setSkipStock(e.target.checked)} />
              {skipStock && (
                <Field label="Alasan (wajib)">
                  {(id) => <Textarea id={id} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
                </Field>
              )}
            </div>
          )}
        </div>

        {preview.isPending && <LoadingBlock label="Menghitung pratinjau efek…" />}
        {preview.isError && <ErrorBlock error={preview.error} onRetry={() => void preview.refetch()} />}
        {data && data.blockers.length > 0 && (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <p className="mb-1 flex items-center gap-1 font-medium">
              <Circle className="size-3 fill-red-500 text-red-500" /> Yang menghalangi validasi
            </p>
            <ul className="list-disc space-y-0.5 pl-5">
              {data.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            {shortage && !skipStock && <p className="mt-2 text-xs">Bila stok belum dimigrasi, centang &quot;Validasi tanpa potong stok&quot; dan isi alasannya.</p>}
          </div>
        )}
        {data?.effects && (
          <div className="rounded-lg border border-slate-200 p-3">
            <p className="mb-2 text-sm font-medium text-slate-900">Yang akan terjadi saat divalidasi</p>
            <EffectsList effects={data.effects} />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!canSubmit || (skipStock && !reason.trim())} onClick={() => setConfirm(true)}>
            <ShieldCheck className="size-4" /> Validasi
          </Button>
          <p className="text-xs text-slate-500">Semua efek disimpan sekaligus; bila ada yang gagal, tidak ada yang berubah. Setelah berhasil WO ditutup otomatis.</p>
        </div>
      </CardContent>

      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Validasi ${wo.code}?`}
        description="Perubahan ini tidak bisa dibatalkan dari halaman ini."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Batal
            </Button>
            <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
              Ya, validasi
            </Button>
          </>
        }
      >
        {data?.effects ? <EffectsList effects={data.effects} /> : <p className="text-sm text-slate-600">Work order akan divalidasi dan ditutup.</p>}
      </Dialog>
    </Card>
  );
}
