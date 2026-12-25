/**
 * Panel "Validasi" di detail work order untuk validator (owner, super admin, atau role yang diizinkan di
 * Pengaturan › Work order): checklist kelengkapan, pratinjau SEMUA efek (aktivasi, pembayaran, stok, fee, router,
 * topologi), pilihan "Validasi tanpa potong stok", dan dialog konfirmasi. Pratinjau dihitung server di transaksi yang
 * dibatalkan, jadi angkanya sama dengan yang akan terjadi.
 * Mode router (Simulasi / LIVE) tampil sebagai ModeChip dari data pratinjau dan hasil validasi itu sendiri, bukan
 * dari panggilan API lain, supaya peran validator mana pun melihat mode yang benar-benar dipakai.
 */
import { formatRupiah, PAYMENT_METHOD_LABELS, WO_TYPE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Copy, ExternalLink, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  ErrorState,
  FactList,
  Field,
  Input,
  LoadingState,
  ModeChip,
  StatusGlyph,
  StatusTag,
  Textarea,
  type Fact,
} from "../../components/ui";
import { api } from "../../lib/api";
import { WO_KEYS, useApiMutation } from "../../lib/queries";
import { DEVICE_MODE } from "../../lib/status";
import type { WoDetail, WoValidationEffects, WoValidationPreview, WoValidationResult } from "../../lib/types";
import { formatDate } from "../../lib/utils";

interface ValidateBody {
  installDate: string | null;
  skipStock: { reason: string } | null;
}

const FEE_LABELS: Record<string, string> = { psb_fee: "Fee PSB teknisi", ae_fee: "Fee AE/sales", cashback: "Cashback pelanggan", other: "Lainnya" };

const qty = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");

/** Satu kelompok efek: judul kalimat biasa (bukan huruf kapital berspasi) lalu isinya. */
function EffectGroup({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** Daftar efek yang akan terjadi, dipakai di pratinjau & dialog konfirmasi. */
export function EffectsList({ effects }: { effects: WoValidationEffects }) {
  const e = effects;
  const activationFacts: Fact[] = e.activation
    ? [
        { label: "Pelanggan", value: e.customer ? `${e.customer.code} · ${e.customer.name}` : null },
        { label: "Aktif sejak", value: formatDate(e.activation.psbDate) },
        { label: "Jatuh tempo pertama", value: e.activation.isFasum ? "Fasum (tanpa jatuh tempo)" : formatDate(e.activation.nextDueDate) },
        ...(e.activation.packageName ? [{ label: "Paket", value: e.activation.packageName }] : []),
      ]
    : [];
  const paymentFacts: Fact[] = e.payment
    ? [
        {
          label: "Nominal",
          value: (
            <>
              <span className="tabular-nums">{formatRupiah(e.payment.amount)}</span>
              {e.payment.overridden && <span className="ml-1 text-xs text-warning-ink">(harga paket {formatRupiah(e.payment.normalAmount)})</span>}
            </>
          ),
        },
        { label: "Masuk ke", value: `${e.payment.accountName} · ${PAYMENT_METHOD_LABELS[e.payment.method]}` },
        { label: "Periode", value: `${formatDate(e.payment.periodStart)} – ${formatDate(e.payment.periodEnd)}` },
      ]
    : [];
  return (
    <div className="space-y-4">
      {e.activation && (
        <EffectGroup title="Aktivasi layanan">
          <FactList facts={activationFacts} />
        </EffectGroup>
      )}

      {(e.payment || e.paymentNote) && (
        <EffectGroup title="Pembayaran pertama">{e.payment ? <FactList facts={paymentFacts} /> : <p className="text-sm text-ink">{e.paymentNote}</p>}</EffectGroup>
      )}

      {(e.onu.length > 0 || e.topology.length > 0) && (
        <EffectGroup title="Perangkat & topologi">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink">
            {[...e.onu, ...e.topology].map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </EffectGroup>
      )}

      {e.stock && (
        <EffectGroup title={e.stock.mode === "consume" ? "Material (stok keluar)" : "Material kembali ke gudang"}>
          {e.stock.skipped && (
            <p className="flex items-start gap-1.5 rounded-chip bg-warning-tint px-2 py-1 text-xs text-warning-strong">
              <StatusGlyph shape="triangle" className="mt-0.5" /> Stok tidak disentuh; baris dicatat di riwayat WO. Alasan: {e.stock.reason}
            </p>
          )}
          <ul className="divide-y divide-outline text-sm">
            {e.stock.lines.map((l) => (
              <li key={l.itemId} className="flex justify-between gap-3 py-1.5">
                <span className="text-ink">{l.name}</span>
                <span className={l.shortage > 0 ? "text-right font-medium text-danger" : "text-right text-ink"}>
                  <span className="tabular-nums">
                    {qty(l.qty)}
                    {l.unit ? ` ${l.unit}` : ""}
                  </span>
                  {l.balance !== null && <span className="ml-1 text-xs text-ink-muted">(stok {qty(l.balance)})</span>}
                  {l.shortage > 0 && (
                    <span className="ml-1 inline-flex items-center gap-1 text-xs">
                      <StatusGlyph shape="square" /> kurang {qty(l.shortage)}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </EffectGroup>
      )}

      {e.fees.length > 0 && (
        <EffectGroup title="Fee yang dicatat">
          <FactList facts={e.fees.map((f) => ({ label: `${FEE_LABELS[f.type] ?? f.type}${f.staffName ? ` · ${f.staffName}` : ""}`, value: <span className="tabular-nums">{formatRupiah(f.amount)}</span> }))} />
        </EffectGroup>
      )}

      {e.network && (
        <EffectGroup title="Router MikroTik (setelah simpan)">
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink">
            <ModeChip mode={e.network.mode} device="Router" />
            <span>{e.network.description}</span>
          </p>
          <p className="text-xs text-ink-muted">{DEVICE_MODE[e.network.mode].sentence("router")}.</p>
        </EffectGroup>
      )}

      {(e.powerReadings > 0 || e.photos > 0) && (
        <p className="text-sm text-ink">
          {[e.powerReadings > 0 && `${e.powerReadings} pengukuran redaman dicatat`, e.photos > 0 && `${e.photos} foto ditautkan ke data induknya`].filter(Boolean).join(" · ")}
        </p>
      )}

      {e.review.length > 0 && (
        <div className="rounded-control bg-warning-tint p-3 text-sm text-warning-strong">
          <p className="mb-0.5 flex items-center gap-1.5 font-semibold">
            <StatusGlyph shape="triangle" /> Perlu ditinjau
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

/** Checklist kelengkapan: setiap butir memakai glyph + teks, tidak hanya warna. */
function ChecklistView({ wo }: { wo: WoDetail }) {
  const done = wo.checklist.filter((c) => c.done).length;
  const complete = done === wo.checklist.length;
  return (
    <section aria-labelledby="validation-checklist">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 id="validation-checklist" className="text-sm font-semibold text-ink">
          Kelengkapan hasil
        </h3>
        <StatusTag meta={{ family: complete ? "success" : "danger", label: `${done} dari ${wo.checklist.length} lengkap` }} />
      </div>
      <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        {wo.checklist.map((c) => (
          <li key={c.key} className="flex items-baseline gap-2 text-sm">
            <StatusGlyph shape={c.done ? "dot" : "square"} className={c.done ? "text-success" : "text-danger"} />
            <span className={c.done ? "text-ink" : "font-medium text-danger"}>
              <span className="sr-only">{c.done ? "Lengkap: " : "Belum: "}</span>
              {c.label}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Teks pesan disalin");
  } catch {
    toast.error("Gagal menyalin; pilih teks lalu salin manual");
  }
}

/**
 * Satu pesan WhatsApp untuk pelanggan hasil validasi (aktivasi, tiket selesai): teks + salin / wa.me bila mode manual
 * (termasuk pesan yang ditahan karena kirim otomatis mati), atau keterangan diantrekan; gagal dibuat = peringatan.
 */
export function ValidationMessageBlock({ title, message }: { title: string; message: { ok: true; mode: "auto" | "manual"; text: string; waMeLink: string | null } | { ok: false; error: string } }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {message.ok ? (
        <>
          <WhatsAppBubble text={message.text} />
          {message.mode === "manual" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void copyText(message.text)}>
                <Copy className="size-4" aria-hidden /> Salin teks
              </Button>
              {message.waMeLink && (
                <a href={message.waMeLink} target="_blank" rel="noopener noreferrer" className={buttonClass("outline", "sm")}>
                  {/* ExternalLink: membuka WhatsApp di tab/aplikasi lain (tautan keluar) */}
                  <ExternalLink className="size-4" aria-hidden /> Buka WhatsApp
                </a>
              )}
            </div>
          ) : (
            <p className="text-xs text-ink-muted">Diantrekan untuk dikirim otomatis.</p>
          )}
        </>
      ) : (
        <p className="flex items-start gap-1.5 text-sm text-warning-ink">
          <StatusGlyph shape="triangle" className="mt-1" /> Pesan belum dibuat: {message.error}
        </p>
      )}
    </section>
  );
}

/** Hasil setelah validasi: aksi router & pesan untuk pelanggan (aktivasi, tiket selesai; salin / wa.me bila mode manual). */
export function ValidationResultDialog({
  result,
  onClose,
  returnFocus,
}: {
  result: WoValidationResult;
  onClose: () => void;
  /** Tombol Validasi hilang bersama panelnya setelah WO tervalidasi: target fokus saat dialog ini ditutup. */
  returnFocus?: () => HTMLElement | null;
}) {
  const msg = result.afterCommit.activationMessage;
  const extra = result.afterCommit.messages ?? [];
  const network = result.afterCommit.network;
  return (
    <Dialog
      open
      onClose={onClose}
      returnFocus={returnFocus}
      title="Work order tervalidasi"
      description="Semua efek tersimpan dan work order ditutup otomatis."
      footer={<Button onClick={onClose}>Selesai</Button>}
    >
      <div className="space-y-5">
        <EffectsList effects={result.effects} />
        {network.length > 0 && (
          <EffectGroup title="Aksi router diantrekan">
            <ul className="space-y-1.5">
              {network.map((n, i) => (
                <li key={`${n.subscriptionId}-${n.action}-${i}`} className="flex flex-wrap items-center gap-2 text-sm text-ink">
                  <ModeChip mode={n.mode} device="Router" />
                  <span>{DEVICE_MODE[n.mode].sentence("router")}</span>
                </li>
              ))}
            </ul>
          </EffectGroup>
        )}
        {msg && <ValidationMessageBlock title="Pesan aktivasi untuk pelanggan" message={msg} />}
        {extra.map((m, i) => (
          <ValidationMessageBlock key={m.ok ? m.messageId : `${m.templateKey}-${i}`} title={m.label} message={m} />
        ))}
      </div>
    </Dialog>
  );
}

/** onValidated: hasil dipegang halaman induk karena panel ini hilang (status berubah) setelah validasi. */
export function ValidationPanel({ wo, onValidated, id }: { wo: WoDetail; onValidated: (r: WoValidationResult) => void; id?: string }) {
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
    <Card id={id} className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {/* ShieldCheck: pemeriksaan sebelum efek disimpan (validasi) */}
          <ShieldCheck className="size-4 text-ink-soft" aria-hidden /> Validasi {WO_TYPE_LABELS[wo.type]}
        </CardTitle>
        {data && <StatusTag meta={data.ready ? { family: "success", label: "Siap divalidasi" } : { family: "danger", label: "Belum bisa divalidasi" }} />}
      </CardHeader>
      <CardContent className="space-y-5">
        <ChecklistView wo={wo} />

        {(hasDate || hasStockLines) && (
          <div className="grid gap-4 sm:grid-cols-2">
            {hasDate && (
              <Field label="Tanggal pemasangan" hint="Kosong = tanggal di hasil kerja teknisi, atau tanggal hasil kerja diterima server (bukan tanggal validasi). Tidak boleh di masa depan.">
                {(fid, describedBy) => <Input id={fid} aria-describedby={describedBy} type="date" value={installDate} onChange={(e) => setInstallDate(e.target.value)} />}
              </Field>
            )}
            {hasStockLines && (
              <div className="space-y-2 sm:col-span-2">
                <Checkbox label="Validasi tanpa potong stok (stok belum dimigrasi)" checked={skipStock} onChange={(e) => setSkipStock(e.target.checked)} />
                {skipStock && <Field label="Alasan (wajib)">{(fid) => <Textarea id={fid} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
              </div>
            )}
          </div>
        )}

        {preview.isPending && <LoadingState label="Menghitung pratinjau efek…" />}
        {preview.isError && <ErrorState title="Pratinjau efek gagal dimuat" error={preview.error} onRetry={() => void preview.refetch()} />}
        {data && data.blockers.length > 0 && (
          <div className="rounded-control bg-danger-tint p-3 text-sm text-danger-strong">
            <p className="mb-1 flex items-center gap-1.5 font-semibold">
              <StatusGlyph shape="square" /> Yang menghalangi validasi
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
          <section aria-labelledby="validation-effects" className="border-t border-outline pt-4">
            <h3 id="validation-effects" className="mb-3 text-base font-semibold text-ink">
              Yang akan terjadi saat divalidasi
            </h3>
            <EffectsList effects={data.effects} />
          </section>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-outline pt-4">
          <Button disabled={!canSubmit || (skipStock && !reason.trim())} onClick={() => setConfirm(true)}>
            <ShieldCheck className="size-4" aria-hidden /> Validasi
          </Button>
          <p className="min-w-0 flex-1 text-xs text-ink-muted">Semua efek disimpan sekaligus; bila ada yang gagal, tidak ada yang berubah. Setelah berhasil WO ditutup otomatis.</p>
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
        {data?.effects ? <EffectsList effects={data.effects} /> : <p className="text-sm text-ink">Work order akan divalidasi dan ditutup.</p>}
      </Dialog>
    </Card>
  );
}
