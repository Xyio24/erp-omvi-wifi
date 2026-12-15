/**
 * Kartu status WhatsApp (WAHA): konfigurasi server, sesi, kirim otomatis, kuota harian, antrean,
 * dan webhook. Dipakai di Pengaturan (lengkap) dan halaman Pesan WhatsApp (ringkas).
 * API key / alamat WAHA tidak pernah dikirim ke browser.
 */
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, RefreshCw, Smartphone } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError, errorMessage } from "../lib/api";
import { whatsappStatusQuery } from "../lib/queries";
import type { WhatsappStatus } from "../lib/types";
import { formatNumber } from "../lib/utils";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Spinner } from "./ui";

type Tone = "green" | "amber" | "red" | "slate";

/** Ringkasan status sesi untuk badge. */
export function sessionSummary(s: WhatsappStatus): { tone: Tone; label: string; hint?: string } {
  if (!s.configured) return { tone: "slate", label: "Belum dikonfigurasi", hint: s.problem ?? undefined };
  if (s.sessionError) return { tone: "red", label: "Tidak terhubung", hint: s.sessionError };
  if (s.ready) return { tone: "green", label: "Siap kirim" };
  if (s.session?.status === "SCAN_QR_CODE") return { tone: "amber", label: "Belum login", hint: "Scan QR di dashboard WAHA dengan nomor WhatsApp kantor." };
  return { tone: "amber", label: `Sesi ${s.session?.status ?? "tidak diketahui"}`, hint: "Tunggu sesi WAHA berstatus WORKING." };
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b border-slate-100 py-2.5 last:border-0">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="text-right text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function phoneOf(id: string | null | undefined): string | null {
  return id ? id.replace(/@.*$/, "") : null;
}

/** Strip ringkas untuk bagian atas halaman Pesan WhatsApp. */
export function WhatsappStatusStrip() {
  const q = useQuery(whatsappStatusQuery);
  if (q.isPending) return <div className="mb-4 h-10" />;
  if (q.isError || !q.data) return null;
  const s = q.data;
  const sum = sessionSummary(s);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
      <Badge tone={sum.tone} title={sum.hint}>
        <Smartphone className="size-3" /> WAHA: {sum.label}
      </Badge>
      <Badge tone={s.autoEnabled ? "green" : "slate"}>Kirim otomatis {s.autoEnabled ? "aktif" : "mati"}</Badge>
      <Badge tone={s.remainingToday > 0 ? "blue" : "amber"}>
        Hari ini {formatNumber(s.sentToday)}/{formatNumber(s.dailyLimit)}
      </Badge>
      {s.counts.held > 0 && <Badge tone="amber">{formatNumber(s.counts.held)} ditahan</Badge>}
      {s.counts.failed > 0 && <Badge tone="red">{formatNumber(s.counts.failed)} gagal</Badge>}
      {s.counts.manual_pending > 0 && <Badge tone="purple">{formatNumber(s.counts.manual_pending)} menunggu kirim manual</Badge>}
    </div>
  );
}

export function WhatsappStatusCard() {
  const q = useQuery(whatsappStatusQuery);
  // Role tanpa akses (mis. teknisi) tidak melihat kartu ini
  if (q.error instanceof ApiError && q.error.status === 403) return null;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Status WhatsApp (WAHA)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">Dicek langsung ke server WAHA. Pesan otomatis ditahan selama WAHA belum siap.</p>
        </div>
        <Button variant="ghost" size="icon" onClick={() => void q.refetch()} disabled={q.isFetching} title="Cek ulang" aria-label="Cek ulang status WAHA">
          {q.isFetching ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />}
        </Button>
      </CardHeader>
      <CardContent>
        {q.isPending ? (
          <div className="flex items-center gap-2 py-4 text-sm text-slate-500">
            <Spinner /> Mengecek WAHA…
          </div>
        ) : q.isError ? (
          <p className="text-sm text-red-700">{errorMessage(q.error)}</p>
        ) : (
          <StatusDetails s={q.data} />
        )}
      </CardContent>
    </Card>
  );
}

function StatusDetails({ s }: { s: WhatsappStatus }) {
  const sum = sessionSummary(s);
  const me = s.session?.me;
  return (
    <dl>
      <Row label="Sesi WhatsApp">
        <Badge tone={sum.tone}>{sum.label}</Badge>
        {sum.hint && <p className="mt-1 max-w-sm text-xs text-slate-500">{sum.hint}</p>}
      </Row>
      {me?.id && (
        <Row label="Nomor pengirim">
          {me.pushName ? `${me.pushName} · ` : ""}
          <span className="font-mono">{phoneOf(me.id)}</span>
        </Row>
      )}
      <Row label="Kirim otomatis">
        {s.autoEnabled ? (
          <span className="inline-flex items-center gap-1 text-green-700">
            <CheckCircle2 className="size-4" /> Aktif
          </span>
        ) : (
          <span className="text-slate-600">Mati (pesan otomatis ditahan)</span>
        )}
      </Row>
      <Row label="Kuota hari ini (WIB)">
        {formatNumber(s.sentToday)} / {formatNumber(s.dailyLimit)} terkirim · sisa {formatNumber(s.remainingToday)}
      </Row>
      <Row label="Jeda antar pesan">
        {s.minDelaySec}–{s.maxDelaySec} detik (acak)
      </Row>
      <Row label="Antrean">
        <span className="flex flex-wrap justify-end gap-1.5">
          <Badge tone="blue">{formatNumber(s.counts.queued)} antre</Badge>
          <Badge tone="amber">{formatNumber(s.counts.held)} ditahan</Badge>
          <Badge tone="red">{formatNumber(s.counts.failed)} gagal</Badge>
          <Badge tone="purple">{formatNumber(s.counts.manual_pending)} manual</Badge>
        </span>
      </Row>
      <Row label="Webhook status baca">
        {s.webhookConfigured ? (
          <span className="inline-flex items-center gap-1 text-green-700">
            <CheckCircle2 className="size-4" /> Terverifikasi HMAC
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-amber-700">
            <CircleAlert className="size-4" /> Belum diatur (WAHA_WEBHOOK_HMAC_KEY)
          </span>
        )}
      </Row>
    </dl>
  );
}
