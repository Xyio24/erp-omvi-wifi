/**
 * Detail work order: ringkasan, data awal, hasil kerja teknisi (form + checklist kelengkapan),
 * galeri foto, pesan ke grup WhatsApp (dengan salin/wa.me), timeline status, dan tombol aksi
 * yang hanya muncul untuk transisi yang sah & boleh dilakukan pengguna.
 */
import { GANGGUAN_SOURCE_LABELS, OUTBOX_STATUS_LABELS, WO_PRIORITIES, WO_PRIORITY_LABELS, WO_STATUS_LABELS, type GangguanSource, type WoPriority } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Ban, CheckCircle2, Circle, ClipboardList, Copy, ExternalLink, Pencil, Play, RotateCcw, Send, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Page } from "../../components/layout/app-shell";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { WO_KEYS, woDetailQuery, useApiMutation } from "../../lib/queries";
import type { OutboxMessage, WoDetail, WoDispatch, WoValidationResult } from "../../lib/types";
import { formatDate, formatDateTime, formatPhone } from "../../lib/utils";
import { TechnicianPicker } from "./new";
import { displayValue, useWoPermissions, WoPriorityBadge, WoStatusBadge, WoTypeBadge } from "./shared";
import { SubmissionForm, SubmissionView } from "./submission-form";
import { ValidationPanel, ValidationResultDialog } from "./validation-panel";

/** Peringatan dispatch ke grup (grup belum diatur, template nonaktif, kirim otomatis mati). */
function toastDispatch(d: WoDispatch | null | undefined) {
  if (!d) return;
  if (d.ok) toast.success("Pesan WO diantrekan ke grup teknisi");
  else toast.warning(d.skipped ? "Tidak dikirim ke grup: kirim otomatis dimatikan di Pengaturan" : `Belum terkirim ke grup teknisi: ${d.error}`);
}

// ---------------------------------------------------------------------------
// Dialog aksi
// ---------------------------------------------------------------------------

function AssignDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const [ids, setIds] = useState(wo.assignees.map((a) => a.staffId));
  const save = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/assignees`, { method: "PUT", body: { technicianIds: ids, leadTechnicianId: ids[0] ?? null } }),
    invalidate: WO_KEYS,
    success: "Teknisi disimpan",
    onSuccess: (r) => {
      toastDispatch(r.dispatch);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={wo.status === "draft" ? "Tugaskan teknisi" : "Ubah teknisi"}
      description={wo.status === "draft" ? "Setelah ditugaskan, WO dikirim ke grup WhatsApp teknisi." : "Teknisi yang dipilih pertama menjadi ketua tim."}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={ids.length === 0 && wo.status !== "draft"} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <TechnicianPicker value={ids} onChange={setIds} />
    </Dialog>
  );
}

function EditDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const [title, setTitle] = useState(wo.title);
  const [priority, setPriority] = useState<WoPriority>(wo.priority);
  const [date, setDate] = useState(wo.scheduledDate ?? "");
  const [notes, setNotes] = useState(wo.notes ?? "");
  const save = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}`, { method: "PATCH", body: { title, priority, scheduledDate: date || null, notes } }),
    invalidate: WO_KEYS,
    success: "Work order diubah",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ubah work order"
      description="Data awal (area, RK, pelanggan) tidak bisa diubah; batalkan WO lalu buat baru bila salah."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!title.trim()} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Judul">{(id) => <Input id={id} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tanggal jadwal">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <Field label="Prioritas">
            {(id) => (
              <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as WoPriority)}>
                {WO_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {WO_PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

function NoteDialog({
  wo,
  mode,
  onClose,
}: {
  wo: WoDetail;
  mode: "return" | "cancel";
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const isReturn = mode === "return";
  const run = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/${mode}`, { method: "POST", body: isReturn ? { note: text } : { reason: text } }),
    invalidate: WO_KEYS,
    success: isReturn ? "Dikembalikan ke teknisi untuk revisi" : "Work order dibatalkan",
    onSuccess: (r) => {
      for (const e of r.effects ?? []) toast.info(e);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={isReturn ? "Kembalikan untuk revisi" : "Batalkan work order"}
      description={
        isReturn
          ? "Teknisi bisa memperbaiki hasil kerja lalu mengirim ulang."
          : wo.type === "psb"
            ? "Layanan Menunggu pasang dihentikan (port ODP bebas lagi, ID pelanggan tidak dipakai ulang) dan lead kembali Dijadwalkan. Status final."
            : "Status final, tidak bisa dibuka lagi."
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button variant={isReturn ? "primary" : "danger"} disabled={!text.trim()} loading={run.isPending} onClick={() => run.mutate(undefined)}>
            {isReturn ? "Kembalikan" : "Batalkan WO"}
          </Button>
        </>
      }
    >
      <Field label={isReturn ? "Catatan revisi (wajib)" : "Alasan pembatalan (wajib)"}>
        {(id) => <Textarea id={id} rows={3} maxLength={isReturn ? 1000 : 500} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Bagian halaman
// ---------------------------------------------------------------------------

const PAYLOAD_LABELS: Record<string, string> = {
  plannedCode: "Kode rencana",
  areaPortCode: "Kode area-port",
  rkCode: "RK",
  rkNo: "Nomor RK",
  rkPort: "Port RK",
  plannedLocation: "Titik rencana",
  placement: "Penempatan",
  cableType: "Tipe kabel",
  distanceM: "Jarak (m)",
  proposedName: "Calon area",
  location: "Titik survei",
  description: "Keterangan",
  requestedDate: "Tanggal diminta",
  closingByLabel: "Closing",
  complaint: "Keluhan",
  source: "Sumber",
  sourceRef: "No. tiket / alarm",
  reason: "Alasan",
  oldOnuSn: "SN ONT lama",
  newLocation: "Lokasi baru",
  newAddress: "Alamat baru",
  newOdpCode: "ODP baru",
  newPortNo: "Port ODP baru",
};

function PayloadView({ wo }: { wo: WoDetail }) {
  const rows = Object.entries(PAYLOAD_LABELS).flatMap(([key, label]) => {
    const raw = wo.payload[key];
    if (raw === undefined || raw === null || raw === "") return [];
    const value = key === "source" ? (GANGGUAN_SOURCE_LABELS[raw as GangguanSource] ?? displayValue(raw)) : displayValue(raw);
    return [{ key, label, value }];
  });
  if (rows.length === 0 && !wo.notes) return <p className="text-sm text-slate-500">Tidak ada data awal tambahan.</p>;
  return (
    <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
      {rows.map((r) => (
        <div key={r.key} className="flex justify-between gap-3 border-b border-slate-50 py-1">
          <dt className="text-slate-500">{r.label}</dt>
          <dd className="text-right font-medium text-slate-800">{r.value}</dd>
        </div>
      ))}
      {wo.notes && (
        <div className="sm:col-span-2">
          <dt className="text-slate-500">Catatan</dt>
          <dd className="whitespace-pre-line text-slate-800">{wo.notes}</dd>
        </div>
      )}
    </dl>
  );
}

function Summary({ wo }: { wo: WoDetail }) {
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4">
      <span className="text-slate-500">{label}</span>
      <span className="text-right text-slate-800">{value}</span>
    </div>
  );
  return (
    <Card>
      <CardContent className="space-y-1.5 text-sm">
        {row("Teknisi", wo.assignees.length ? wo.assignees.map((a) => (a.isLead && wo.assignees.length > 1 ? `${a.name} (ketua)` : a.name)).join(", ") : "Belum ditugaskan")}
        {row("Jadwal", formatDate(wo.scheduledDate))}
        {row("Dibuat", `${formatDateTime(wo.createdAt)}${wo.createdByName ? ` · ${wo.createdByName}` : ""}`)}
        {wo.submittedAt && row("Hasil dikirim", formatDateTime(wo.submittedAt))}
        {wo.cancelReason && row("Alasan batal", wo.cancelReason)}
        {wo.customer &&
          row(
            "Pelanggan",
            <Link to="/customers/$customerId" params={{ customerId: wo.customer.id }} className="font-medium text-brand-700 hover:underline">
              {wo.customer.code} · {wo.customer.name}
            </Link>,
          )}
        {wo.customer?.phone && row("No. WhatsApp", formatPhone(wo.customer.phone))}
        {wo.customer?.address && row("Alamat", wo.customer.address)}
        {wo.subscription && row("Layanan", `${wo.subscription.packageName ?? "–"} · ${wo.subscription.odpCode ?? "–"} port ${wo.subscription.portNo ?? "–"}`)}
        {wo.lead &&
          row(
            "Lead asal",
            <Link to="/leads/$leadId" params={{ leadId: wo.lead.id }} className="font-medium text-brand-700 hover:underline">
              {wo.lead.name}
            </Link>,
          )}
        {wo.topology.areaId &&
          row(
            "Area",
            <Link to="/topology/areas/$areaId" params={{ areaId: wo.topology.areaId }} className="text-brand-700 hover:underline">
              {wo.topology.areaName}
            </Link>,
          )}
        {wo.topology.rkCode && row("RK", wo.topology.rkCode)}
        {wo.topology.odpCode && row("ODP", wo.topology.odpCode)}
      </CardContent>
    </Card>
  );
}

function Checklist({ wo }: { wo: WoDetail }) {
  const total = wo.checklist.length;
  const done = wo.checklist.filter((c) => c.done).length;
  const sections = [...new Set(wo.checklist.map((c) => c.section))];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Kelengkapan hasil</CardTitle>
        <Badge tone={done === total ? "green" : "amber"}>
          {done}/{total}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {sections.map((sec) => (
          <div key={sec ?? "umum"}>
            {sec && <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{sec}</p>}
            <ul className="space-y-1">
              {wo.checklist
                .filter((c) => c.section === sec)
                .map((c) => (
                  <li key={c.key} className="flex items-center gap-2 text-sm">
                    {c.done ? <CheckCircle2 className="size-4 shrink-0 text-green-600" /> : <Circle className="size-4 shrink-0 text-outline-strong" aria-hidden />}
                    <span className={c.done ? "text-slate-700" : "text-slate-500"}>{c.label}</span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Timeline({ wo }: { wo: WoDetail }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Riwayat</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="space-y-3">
          {[...wo.events].reverse().map((e) => (
            <li key={e.id} className="border-l-2 border-slate-200 pl-3 text-sm">
              <p className="text-slate-800">
                {e.fromStatus && e.fromStatus !== e.toStatus ? `${WO_STATUS_LABELS[e.fromStatus]} → ${WO_STATUS_LABELS[e.toStatus]}` : e.fromStatus ? WO_STATUS_LABELS[e.toStatus] : `Dibuat (${WO_STATUS_LABELS[e.toStatus]})`}
              </p>
              {e.note && <p className="mt-0.5 whitespace-pre-line text-xs text-slate-600">“{e.note}”</p>}
              <p className="mt-0.5 text-xs text-slate-400">
                {formatDateTime(e.at)} · {e.actorName ?? "sistem"}
              </p>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function MessageItem({ m, canMark }: { m: OutboxMessage; canMark: boolean }) {
  const mark = useApiMutation({
    fn: () => api(`/messages/${m.id}/mark-sent`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Ditandai sudah terkirim",
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(m.body);
      toast.success("Teks pesan disalin");
    } catch {
      toast.error("Gagal menyalin; pilih teks lalu salin manual");
    }
  }
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Badge tone={m.status === "sent" || m.status === "manual_done" ? "green" : m.status === "failed" || m.status === "cancelled" ? "red" : "amber"}>{OUTBOX_STATUS_LABELS[m.status]}</Badge>
        <span>
          ke {m.toLabel ?? m.toChatId} · {formatDateTime(m.createdAt)}
        </span>
      </div>
      {m.holdReason && <p className="text-xs text-amber-700">{m.holdReason}</p>}
      {m.lastError && <p className="text-xs text-red-600">{m.lastError}</p>}
      <WhatsAppBubble text={m.body} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="size-3.5" /> Salin teks
        </Button>
        <a
          href={m.waMeLink ?? `https://wa.me/?text=${encodeURIComponent(m.body)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50"
        >
          <ExternalLink className="size-3.5" /> Buka WhatsApp
        </a>
        {canMark && m.status === "manual_pending" && (
          <Button size="sm" loading={mark.isPending} onClick={() => mark.mutate(undefined)}>
            Tandai terkirim
          </Button>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------

function WoDetailView({ wo, onValidated }: { wo: WoDetail; onValidated: (r: WoValidationResult) => void }) {
  const [dialog, setDialog] = useState<"assign" | "edit" | "return" | "cancel" | null>(null);
  const { actions } = wo;
  // Admin dan NOC (keputusan owner #50) boleh mengunggah foto semua WO di semua status; hapus tetap khusus admin
  const { perms } = useWoPermissions();
  const canAddPhotos = Boolean(perms?.viewAll);

  const start = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/start`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Pekerjaan dimulai",
  });
  const resend = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/dispatch`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Pesan dikirim ulang ke antrean grup teknisi",
  });

  const showForm = wo.status === "in_progress" && actions.saveSubmission;
  const hasSubmission = Boolean(wo.submission && Object.keys(wo.submission).length);

  return (
    <Page>
      <Link to="/work-orders" search={{}} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-700">
        <ArrowLeft className="size-4" /> Semua work order
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold text-slate-500">{wo.code}</p>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{wo.title}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <WoStatusBadge status={wo.status} />
            <WoTypeBadge type={wo.type} />
            <WoPriorityBadge priority={wo.priority} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.start && (
            <Button loading={start.isPending} onClick={() => start.mutate(undefined)}>
              <Play className="size-4" /> Mulai kerjakan
            </Button>
          )}
          {actions.assign && (
            <Button variant="outline" onClick={() => setDialog("assign")}>
              <UserPlus className="size-4" /> {wo.assignees.length ? "Ubah teknisi" : "Tugaskan teknisi"}
            </Button>
          )}
          {actions.update && (
            <Button variant="outline" onClick={() => setDialog("edit")}>
              <Pencil className="size-4" /> Ubah
            </Button>
          )}
          {actions.dispatch && (
            <Button variant="outline" loading={resend.isPending} onClick={() => resend.mutate(undefined)}>
              <Send className="size-4" /> Kirim ulang ke grup
            </Button>
          )}
          {actions.return && (
            <Button variant="outline" onClick={() => setDialog("return")}>
              <RotateCcw className="size-4" /> Kembalikan untuk revisi
            </Button>
          )}
          {actions.cancel && (
            <Button variant="outline" onClick={() => setDialog("cancel")}>
              <Ban className="size-4 text-red-600" /> Batalkan
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {showForm && (
            <Card>
              <CardHeader>
                <CardTitle>Isi hasil kerja</CardTitle>
              </CardHeader>
              <CardContent>
                <SubmissionForm wo={wo} />
              </CardContent>
            </Card>
          )}

          {actions.validate && <ValidationPanel wo={wo} onValidated={onValidated} />}

          <Card>
            <CardHeader>
              <CardTitle>Data work order</CardTitle>
            </CardHeader>
            <CardContent>
              <PayloadView wo={wo} />
            </CardContent>
          </Card>

          {!showForm && (
            <Card>
              <CardHeader>
                <CardTitle>Hasil kerja</CardTitle>
              </CardHeader>
              <CardContent>{hasSubmission ? <SubmissionView wo={wo} /> : <p className="text-sm text-slate-500">Belum ada hasil kerja.</p>}</CardContent>
            </Card>
          )}

          {wo.canViewAttachments && (
            <Card>
              <CardHeader>
                <CardTitle>Foto & lampiran</CardTitle>
              </CardHeader>
              <CardContent>
                <AttachmentGallery
                  ownerType="work_order"
                  ownerId={wo.id}
                  editable={actions.saveSubmission || actions.update || canAddPhotos}
                  emptyText="Belum ada foto untuk work order ini."
                />
              </CardContent>
            </Card>
          )}

          {(wo.messages.length > 0 || actions.dispatch) && (
            <Card>
              <CardHeader>
                <CardTitle>Pesan ke grup teknisi</CardTitle>
              </CardHeader>
              <CardContent>
                {wo.messages.length === 0 ? (
                  <p className="text-sm text-slate-500">Belum ada pesan. Gunakan "Kirim ulang ke grup" untuk membuat pesan; mode kirim manual/otomatis mengikuti template.</p>
                ) : (
                  <ul className="space-y-5">
                    {wo.messages.map((m) => (
                      <MessageItem key={m.id} m={m} canMark={actions.dispatch} />
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Summary wo={wo} />
          <Checklist wo={wo} />
          <Timeline wo={wo} />
        </div>
      </div>

      {dialog === "assign" && <AssignDialog wo={wo} onClose={() => setDialog(null)} />}
      {dialog === "edit" && <EditDialog wo={wo} onClose={() => setDialog(null)} />}
      {(dialog === "return" || dialog === "cancel") && <NoteDialog wo={wo} mode={dialog} onClose={() => setDialog(null)} />}
    </Page>
  );
}

export function WorkOrderDetailPage({ woId }: { woId: string }) {
  const wo = useQuery(woDetailQuery(woId));
  // Hasil validasi dipegang di sini: WoDetailView dipasang ulang (key) saat status berubah
  const [validation, setValidation] = useState<WoValidationResult | null>(null);
  if (wo.isPending) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (wo.isError) {
    return (
      <Page>
        {wo.error instanceof ApiError && (wo.error.status === 404 || wo.error.status === 403) ? (
          <EmptyState icon={<ClipboardList className="size-8" />} title="Work order tidak ditemukan">
            Work order mungkin tidak ada, atau tidak ditugaskan kepada Anda.
          </EmptyState>
        ) : (
          <ErrorBlock error={wo.error} onRetry={() => void wo.refetch()} />
        )}
        <Link to="/work-orders" search={{}} className="mt-4 inline-block text-sm text-brand-700 hover:underline">
          Kembali ke daftar work order
        </Link>
      </Page>
    );
  }
  // key: isian form diisi ulang dari data terbaru setelah status/hasil berubah
  return (
    <>
      <WoDetailView key={`${wo.data.id}:${wo.data.updatedAt}:${wo.data.status}`} wo={wo.data} onValidated={setValidation} />
      {validation && <ValidationResultDialog result={validation} onClose={() => setValidation(null)} />}
    </>
  );
}
