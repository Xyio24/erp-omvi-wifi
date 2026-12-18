/**
 * Detail WO untuk teknisi di lapangan: identitas pekerjaan, pelanggan (telepon/WhatsApp), lokasi, jalur serat,
 * data awal, lalu SATU aksi berikutnya di bilah lengket bawah ("Mulai kerjakan" atau "Isi hasil kerja").
 */
import { WO_TYPE_LABELS, woChecklist } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ClipboardEdit, MapPin, MessageCircle, Navigation, Phone, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FiberPath, GlassSurface, LoadingState } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { usePageTitle } from "../../lib/page-title";
import { cn, formatDate, formatPhone } from "../../lib/utils";
import { enqueueAndFlush, useOnline, useOutboxItems } from "../../pwa/hooks";
import { draftStore, type DraftRecord } from "../../pwa/local-store";
import { mapsNavigationUrl, navigationTarget, telUrl, whatsappUrl } from "../../pwa/navigation";
import { effectiveStatus } from "../../pwa/outbox";
import { payloadSummary, revisionNote, workBlockedReason } from "../../pwa/wo-view";
import { woFiberHops, WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "../work-orders/shared";
import { toSubmission, type Draft } from "../work-orders/submission-form";
import { OutboxList } from "./outbox-list";
import { tekWoQuery } from "./queries";
import { TEK_APP } from "./shell-model";
import { BIG_OUTLINE, BIG_PRIMARY, Notice, PwaError, Section, usePwaGlassMax } from "./ui";

export function WoDetailPage({ woId }: { woId: string }) {
  const q = useQuery(tekWoQuery(woId));
  const online = useOnline();
  const { items } = useOutboxItems(woId);
  const [draft, setDraft] = useState<DraftRecord | null | undefined>(undefined);
  const glassMax = usePwaGlassMax();
  const wo = q.data;
  usePageTitle(wo ? `${wo.code} ${wo.title}` : null, TEK_APP);

  useEffect(() => {
    void draftStore.get(woId).then((d) => setDraft(d ?? null));
  }, [woId, items.length]);

  if (q.isPending) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-3">
        <BackLink />
        <LoadingState label="Memuat work order…" rows={3} />
      </div>
    );
  }
  if (!wo) {
    return (
      <div className="mx-auto max-w-2xl space-y-3 px-4 py-3">
        <BackLink />
        <PwaError title={online ? "Work order tidak bisa dibuka" : "Belum ada data tersimpan"} onRetry={() => void q.refetch()} retrying={q.isFetching}>
          {online ? errorMessage(q.error) : "Tidak ada sinyal dan work order ini belum pernah dibuka di HP ini."}
        </PwaError>
      </div>
    );
  }

  const status = effectiveStatus(wo.status, items);
  const target = navigationTarget(wo);
  const tel = telUrl(wo.customer?.phone);
  const wa = whatsappUrl(wo.customer?.phone);
  const blocked = workBlockedReason(status);
  const revision = revisionNote(wo.status, wo.events);
  const pendingStart = items.some((i) => i.op.type === "start" && i.status === "pending");
  const pendingSubmit = items.some((i) => i.op.type === "submit");
  const canWork = wo.isAssignee || wo.actions.start || wo.actions.submit;
  const summary = payloadSummary(wo.type, wo.payload);
  const hops = woFiberHops(wo);

  // Kemajuan: dari draf lokal bila ada, selain itu dari hasil di server
  const draftSubmission = draft ? toSubmission(wo.type, draft.values as Draft, wo) : null;
  const checklist = woChecklist(wo.type, draftSubmission ?? wo.submission ?? {});
  const doneCount = checklist.filter((c) => c.done).length;

  const showStart = canWork && status !== "cancelled" && status === "assigned" && !pendingStart;
  const showFill = canWork && status !== "cancelled" && (status === "in_progress" || (wo.status === "assigned" && pendingStart)) && !pendingSubmit;

  async function start() {
    if (!wo) return;
    await enqueueAndFlush({ woId, woCode: wo.code, op: { type: "start" } });
    toast.success(online ? "Mulai dikerjakan" : "Mulai kerja diantrekan; terkirim saat ada sinyal");
  }

  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col">
      <div className="flex-1 space-y-4 px-4 pt-3 pb-6">
        <BackLink />

        {/* Identitas: status, judul 24px, kode mono, jadwal */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <WoStatusBadge status={status === "in_progress" || status === "submitted" ? status : wo.status} size="md" />
            <WoPriorityBadge priority={wo.priority} size="md" />
            <WoTypeBadge type={wo.type} />
          </div>
          <h1 className="text-2xl leading-tight font-semibold tracking-[-0.01em] text-ink">{wo.title}</h1>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-ink-muted">
            <span className="font-mono text-ink">{wo.code}</span>
            <span>{wo.scheduledDate ? `Jadwal ${formatDate(wo.scheduledDate)}` : "Belum dijadwalkan"}</span>
          </p>
        </div>

        {revision && (
          <Notice tone="warn" title="Perlu revisi">
            {revision}
          </Notice>
        )}
        {blocked && !pendingSubmit && <Notice tone={wo.status === "cancelled" ? "danger" : "info"}>{blocked}</Notice>}
        {pendingSubmit && (
          <Notice tone="warn" title="Hasil kerja menunggu terkirim">
            Hasil sudah disimpan di HP dan akan dikirim otomatis begitu ada sinyal.
          </Notice>
        )}
        {!online && <Notice tone="offline">Anda sedang offline. Perubahan disimpan di HP dan dikirim saat sinyal kembali.</Notice>}

        {wo.customer && (
          <Section title="Pelanggan">
            <p className="text-lg font-semibold text-ink">{wo.customer.name}</p>
            <p className="font-mono text-sm text-ink-muted">{wo.customer.code}</p>
            {wo.customer.phone && <p className="mt-1 text-base text-ink">{formatPhone(wo.customer.phone)}</p>}
            {wo.customer.address && (
              <p className="mt-2 flex gap-2 text-base text-ink">
                <MapPin className="mt-0.5 size-5 shrink-0 text-ink-muted" aria-hidden /> <span className="min-w-0 [overflow-wrap:anywhere]">{wo.customer.address}</span>
              </p>
            )}
            {(tel || wa) && (
              <div className={cn("mt-3 grid gap-2", tel && wa ? "grid-cols-2" : "grid-cols-1")}>
                {tel && (
                  <a href={tel} className={BIG_OUTLINE}>
                    <Phone className="size-5" aria-hidden /> Telepon
                  </a>
                )}
                {wa && (
                  <a href={wa} target="_blank" rel="noreferrer" className={BIG_OUTLINE}>
                    <MessageCircle className="size-5" aria-hidden /> WhatsApp
                  </a>
                )}
              </div>
            )}
          </Section>
        )}

        {(target || wo.topology.areaName) && (
          <Section title="Lokasi">
            {wo.topology.areaName && <p className="text-base text-ink">Area {wo.topology.areaName}</p>}
            {target && (
              // Outline, bukan primer: aksi utama layar ini ada di bilah bawah (satu pil terisi per layar)
              <a href={mapsNavigationUrl(target)} target="_blank" rel="noreferrer" className={cn(BIG_OUTLINE, "mt-3 w-full")}>
                <Navigation className="size-5" aria-hidden /> Navigasi ke lokasi
              </a>
            )}
          </Section>
        )}

        {(hops || wo.subscription?.packageName) && (
          <Section title="Layanan & jaringan">
            {hops && <FiberPath hops={hops} />}
            {wo.subscription?.packageName && (
              <dl className={cn("text-base", hops && "mt-3")}>
                <Row label="Paket" value={wo.subscription.packageName} />
              </dl>
            )}
          </Section>
        )}

        {(summary.length > 0 || wo.notes) && (
          <Section title={`Data ${WO_TYPE_LABELS[wo.type]}`}>
            {summary.length > 0 && (
              <dl className="space-y-2 text-base">
                {summary.map((r) => (
                  <Row key={r.label} label={r.label} value={r.value} />
                ))}
              </dl>
            )}
            {wo.notes && <p className={cn("rounded-control bg-surface-raised p-3 text-base whitespace-pre-wrap text-ink", summary.length > 0 && "mt-3")}>{wo.notes}</p>}
          </Section>
        )}

        {items.length > 0 && (
          <Section title="Menunggu dikirim">
            <OutboxList items={items} showWo={false} />
          </Section>
        )}
      </div>

      {(showStart || showFill) && (
        // Aksi berikutnya selalu di tempat yang sama: bilah kaca lengket di bawah, satu pil terisi selebar layar.
        // Ruang gulir bawah (scroll-pb-28 di <main>) menjaga kontrol yang difokus tidak tertutup bilah ini.
        <GlassSurface variant="bar" max={glassMax} className="sticky bottom-0 z-10 space-y-2 border-t border-outline px-4 py-3">
          {showFill && (
            <p className="text-center text-sm text-ink-soft">
              {doneCount} dari {checklist.length} isian wajib terisi{draft ? ", ada draf di HP" : ""}
            </p>
          )}
          {showStart ? (
            <button type="button" onClick={() => void start()} className={cn(BIG_PRIMARY, "w-full")}>
              <Play className="size-5" aria-hidden /> Mulai kerjakan
            </button>
          ) : (
            <Link to="/teknisi/wo/$woId/isi" params={{ woId }} className={cn(BIG_PRIMARY, "w-full")}>
              <ClipboardEdit className="size-5" aria-hidden /> {draft ? "Lanjutkan mengisi" : "Isi hasil kerja"}
            </Link>
          )}
        </GlassSurface>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/teknisi" className="-ml-1 inline-flex min-h-12 items-center gap-2 rounded-chip px-1 text-base font-medium text-primary-ink hover:text-primary-active">
      <ArrowLeft className="size-5" aria-hidden /> Tugas Saya
    </Link>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere] text-ink">{value}</dd>
    </div>
  );
}
