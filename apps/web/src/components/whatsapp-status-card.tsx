/**
 * Status WhatsApp (WAHA): konfigurasi server, sesi, kirim otomatis, kuota harian, antrean, dan webhook.
 * Dipakai di Pengaturan > WhatsApp (blok lengkap) dan halaman Pesan WhatsApp (strip ringkas).
 * API key / alamat WAHA tidak pernah dikirim ke browser.
 *
 * Status memakai StatusTag (glyph + teks); jumlah antrean memakai peta OUTBOX_STATUS yang sama dengan daftar pesan.
 */
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { ApiError } from "../lib/api";
import { whatsappStatusQuery } from "../lib/queries";
import { OUTBOX_STATUS, type StatusMeta } from "../lib/status";
import type { WhatsappStatus } from "../lib/types";
import { formatNumber } from "../lib/utils";
import { blockDomId } from "./settings/anchors";
import { SettingsBlock } from "./settings/settings-layout";
import { Button, ErrorState, FactList, LoadingState, StatusGlyph, StatusTag } from "./ui";

/** Ringkasan status sesi untuk StatusTag. */
export function sessionSummary(s: WhatsappStatus): StatusMeta & { hint?: string } {
  if (!s.configured) return { family: "neutral", label: "Belum dikonfigurasi", hint: s.problem ?? undefined };
  if (s.sessionError) return { family: "danger", label: "Tidak terhubung", hint: s.sessionError };
  if (s.ready) return { family: "success", label: "Siap kirim" };
  if (s.session?.status === "SCAN_QR_CODE") return { family: "warning", label: "Belum login", hint: "Scan QR di dashboard WAHA dengan nomor WhatsApp kantor." };
  return { family: "warning", label: `Sesi ${s.session?.status ?? "tidak diketahui"}`, hint: "Tunggu sesi WAHA berstatus WORKING." };
}

function phoneOf(id: string | null | undefined): string | null {
  return id ? id.replace(/@.*$/, "") : null;
}

const count = (key: keyof WhatsappStatus["counts"], n: number): StatusMeta => ({ ...OUTBOX_STATUS[key]!, label: `${formatNumber(n)} ${OUTBOX_STATUS[key]!.label.toLowerCase()}` });

/** Strip ringkas untuk bagian atas halaman Pesan WhatsApp. */
export function WhatsappStatusStrip() {
  const q = useQuery(whatsappStatusQuery);
  // Tinggi tetap selama memuat supaya isi halaman tidak bergeser (CLS)
  if (q.isPending) return <div className="mb-4 h-10" aria-hidden />;
  if (q.error instanceof ApiError && q.error.status === 403) return null;
  if (q.isError || !q.data) {
    return (
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-ink">
        <StatusGlyph shape="square" className="text-danger" /> Status WAHA gagal dimuat.
        <button
          type="button"
          className="font-semibold text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11"
          onClick={() => void q.refetch()}
        >
          Coba lagi
        </button>
      </p>
    );
  }
  const s = q.data;
  const sum = sessionSummary(s);
  return (
    <div className="mb-4 flex min-h-10 flex-wrap items-center gap-2 text-sm">
      <StatusTag meta={sum} label={`WAHA: ${sum.label}`} title={sum.hint} />
      <StatusTag meta={s.autoEnabled ? { label: "Kirim otomatis aktif", family: "success" } : { label: "Kirim otomatis mati", family: "neutral" }} />
      <StatusTag
        meta={{
          label: `Hari ini ${formatNumber(s.sentToday)}/${formatNumber(s.dailyLimit)}`,
          family: s.remainingToday > 0 ? "neutral" : "warning",
        }}
      />
      {s.counts.held > 0 && <StatusTag meta={count("held", s.counts.held)} />}
      {s.counts.failed > 0 && <StatusTag meta={count("failed", s.counts.failed)} />}
      {s.counts.manual_pending > 0 && <StatusTag meta={count("manual_pending", s.counts.manual_pending)} />}
    </div>
  );
}

export function WhatsappStatusCard() {
  const q = useQuery(whatsappStatusQuery);
  // Role tanpa akses (mis. teknisi) tidak melihat blok ini
  if (q.error instanceof ApiError && q.error.status === 403) return null;

  return (
    <SettingsBlock
      id={blockDomId("whatsapp_status")}
      title="Status WhatsApp (WAHA)"
      description="Dicek langsung ke server WAHA. Pesan otomatis ditahan selama WAHA belum siap."
      status={
        <Button variant="outline" size="sm" onClick={() => void q.refetch()} loading={q.isFetching && !q.isPending}>
          {!q.isFetching && <RefreshCw className="size-4" aria-hidden />} Cek ulang
        </Button>
      }
    >
      {q.isPending ? (
        <LoadingState label="Mengecek WAHA…" />
      ) : q.isError ? (
        <ErrorState title="Status WAHA gagal dimuat" error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <StatusDetails s={q.data} />
      )}
    </SettingsBlock>
  );
}

function StatusDetails({ s }: { s: WhatsappStatus }) {
  const sum = sessionSummary(s);
  const me = s.session?.me;
  return (
    <FactList
      facts={[
        {
          label: "Sesi WhatsApp",
          value: (
            <>
              <StatusTag meta={sum} />
              {sum.hint && <span className="mt-1 block max-w-sm text-xs text-ink-muted">{sum.hint}</span>}
            </>
          ),
        },
        ...(me?.id
          ? [
              {
                label: "Nomor pengirim",
                value: (
                  <>
                    {me.pushName ? `${me.pushName} · ` : ""}
                    <span className="font-mono">{phoneOf(me.id)}</span>
                  </>
                ),
              },
            ]
          : []),
        {
          label: "Kirim otomatis",
          value: s.autoEnabled ? <StatusTag meta={{ label: "Aktif", family: "success" }} /> : <StatusTag meta={{ label: "Mati (pesan otomatis ditahan)", family: "neutral" }} />,
        },
        { label: "Kuota hari ini (WIB)", value: `${formatNumber(s.sentToday)} / ${formatNumber(s.dailyLimit)} terkirim · sisa ${formatNumber(s.remainingToday)}` },
        { label: "Jeda antar pesan", value: `${s.minDelaySec}-${s.maxDelaySec} detik (acak)` },
        {
          label: "Antrean",
          value: (
            <span className="inline-flex flex-wrap justify-end gap-1.5">
              <StatusTag meta={count("queued", s.counts.queued)} />
              <StatusTag meta={count("held", s.counts.held)} />
              <StatusTag meta={count("failed", s.counts.failed)} />
              <StatusTag meta={{ ...OUTBOX_STATUS.manual_pending!, label: `${formatNumber(s.counts.manual_pending)} manual` }} />
            </span>
          ),
        },
        {
          label: "Webhook status baca",
          value: s.webhookConfigured ? (
            <StatusTag meta={{ label: "Terverifikasi HMAC", family: "success" }} />
          ) : (
            <StatusTag meta={{ label: "Belum diatur (WAHA_WEBHOOK_HMAC_KEY)", family: "warning" }} />
          ),
        },
      ]}
    />
  );
}
