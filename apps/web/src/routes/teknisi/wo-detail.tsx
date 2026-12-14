/** Detail WO untuk teknisi di lapangan: pelanggan, tombol telepon/WhatsApp/navigasi, data awal, mulai kerja, isi hasil. */
import { WO_TYPE_LABELS, woChecklist } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Cable, ClipboardEdit, MapPin, MessageCircle, Navigation, Phone, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { LoadingBlock } from "../../components/ui";
import { formatDate, formatPhone } from "../../lib/utils";
import { enqueueAndFlush, useOnline, useOutboxItems } from "../../pwa/hooks";
import { draftStore, type DraftRecord } from "../../pwa/local-store";
import { mapsNavigationUrl, navigationTarget, telUrl, whatsappUrl } from "../../pwa/navigation";
import { effectiveStatus } from "../../pwa/outbox";
import { payloadSummary, revisionNote, workBlockedReason } from "../../pwa/wo-view";
import { WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "../work-orders/shared";
import { toSubmission, type Draft } from "../work-orders/submission-form";
import { OutboxList } from "./outbox-list";
import { tekWoQuery } from "./queries";
import { BIG_OUTLINE, BIG_PRIMARY, Notice, Section } from "./ui";

export function WoDetailPage({ woId }: { woId: string }) {
  const q = useQuery(tekWoQuery(woId));
  const online = useOnline();
  const { items } = useOutboxItems(woId);
  const [draft, setDraft] = useState<DraftRecord | null | undefined>(undefined);
  const wo = q.data;

  useEffect(() => {
    void draftStore.get(woId).then((d) => setDraft(d ?? null));
  }, [woId, items.length]);

  if (q.isPending) return <LoadingBlock />;
  if (q.isError || !wo) {
    return (
      <div className="space-y-3 p-4">
        <BackLink />
        <Notice tone="danger" title={online ? "Work order tidak bisa dibuka" : "Belum ada data tersimpan"}>
          {online ? (q.error?.message ?? "Gagal memuat") : "Tidak ada sinyal dan work order ini belum pernah dibuka di HP ini."}
        </Notice>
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

  // Kemajuan: dari draf lokal bila ada, selain itu dari hasil di server
  const draftSubmission = draft ? toSubmission(wo.type, draft.values as Draft, wo) : null;
  const checklist = woChecklist(wo.type, draftSubmission ?? wo.submission ?? {});
  const doneCount = checklist.filter((c) => c.done).length;

  async function start() {
    if (!wo) return;
    await enqueueAndFlush({ woId, woCode: wo.code, op: { type: "start" } });
    toast.success(online ? "Mulai dikerjakan" : "Mulai kerja diantrekan; terkirim saat ada sinyal");
  }

  return (
    <div className="mx-auto max-w-2xl space-y-3 p-4 pb-8">
      <BackLink />

      <div>
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <WoStatusBadge status={status === "in_progress" || status === "submitted" ? status : wo.status} />
          <WoTypeBadge type={wo.type} />
          <WoPriorityBadge priority={wo.priority} />
          <span className="ml-auto font-mono text-xs text-slate-500">{wo.code}</span>
        </div>
        <h1 className="text-xl font-bold text-slate-900">{wo.title}</h1>
        <p className="text-sm text-slate-500">{wo.scheduledDate ? `Jadwal ${formatDate(wo.scheduledDate)}` : "Belum dijadwalkan"}</p>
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
          <p className="text-lg font-semibold text-slate-900">{wo.customer.name}</p>
          <p className="font-mono text-xs text-slate-500">{wo.customer.code}</p>
          {wo.customer.phone && <p className="mt-1 text-sm text-slate-700">{formatPhone(wo.customer.phone)}</p>}
          {wo.customer.address && (
            <p className="mt-2 flex gap-1.5 text-sm text-slate-700">
              <MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden /> {wo.customer.address}
            </p>
          )}
          <div className="mt-3 grid grid-cols-2 gap-2">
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
        </Section>
      )}

      {(target || wo.topology.areaName) && (
        <Section title="Lokasi">
          {wo.topology.areaName && <p className="text-sm text-slate-700">Area {wo.topology.areaName}</p>}
          {target && (
            <a href={mapsNavigationUrl(target)} target="_blank" rel="noreferrer" className={`${BIG_PRIMARY} mt-3 w-full`}>
              <Navigation className="size-5" aria-hidden /> Navigasi ke lokasi
            </a>
          )}
        </Section>
      )}

      {(wo.subscription || wo.topology.odpCode || wo.topology.rkCode) && (
        <Section title="Layanan & jaringan">
          <dl className="space-y-1.5 text-sm">
            {wo.subscription?.packageName && <Row label="Paket" value={wo.subscription.packageName} />}
            {wo.subscription?.odpCode && <Row label="ODP / port" value={`${wo.subscription.odpCode}${wo.subscription.portNo ? ` · port ${wo.subscription.portNo}` : ""}`} />}
            {!wo.subscription?.odpCode && wo.topology.odpCode && <Row label="ODP" value={wo.topology.odpCode} />}
            {wo.topology.rkCode && <Row label="RK" value={wo.topology.rkCode} />}
          </dl>
        </Section>
      )}

      {(summary.length > 0 || wo.notes) && (
        <Section title={`Data ${WO_TYPE_LABELS[wo.type]}`}>
          <dl className="space-y-1.5 text-sm">
            {summary.map((r) => (
              <Row key={r.label} label={r.label} value={r.value} />
            ))}
          </dl>
          {wo.notes && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-sm text-slate-700">{wo.notes}</p>}
        </Section>
      )}

      {items.length > 0 && (
        <Section title="Menunggu dikirim">
          <OutboxList items={items} showWo={false} />
        </Section>
      )}

      {canWork && status !== "cancelled" && (
        <div className="space-y-2">
          {status === "assigned" && !pendingStart && (
            <button type="button" onClick={() => void start()} className={`${BIG_PRIMARY} w-full`}>
              <Play className="size-5" aria-hidden /> Mulai kerjakan
            </button>
          )}
          {(status === "in_progress" || (wo.status === "assigned" && pendingStart)) && !pendingSubmit && (
            <>
              <Link to="/teknisi/wo/$woId/isi" params={{ woId }} className={`${BIG_PRIMARY} w-full`}>
                <ClipboardEdit className="size-5" aria-hidden /> {draft ? "Lanjutkan mengisi" : "Isi hasil kerja"}
              </Link>
              <p className="flex items-center justify-center gap-1.5 text-center text-sm text-slate-500">
                <Cable className="size-4" aria-hidden />
                {doneCount} dari {checklist.length} isian wajib terisi{draft ? " · ada draf di HP" : ""}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/teknisi" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand-700">
      <ArrowLeft className="size-4" aria-hidden /> Tugas Saya
    </Link>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-800">{value}</dd>
    </div>
  );
}
