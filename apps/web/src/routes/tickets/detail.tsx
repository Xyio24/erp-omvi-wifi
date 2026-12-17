/**
 * Detail tiket: ringkasan & SLA, timeline dengan kotak komentar (internal / untuk pelanggan),
 * lampiran, pesan WhatsApp ke pelanggan, dan tombol aksi yang hanya muncul untuk transisi yang sah.
 */
import { canUseWorkOrders, OUTBOX_STATUS_LABELS, TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_CHANNEL_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, WO_STATUS_LABELS, type TicketCategory, type TicketPriority, type TicketStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Ban, CheckCircle2, ClipboardList, Copy, ExternalLink, LifeBuoy, MessageSquare, Pencil, RotateCcw, UserPlus, Wrench } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Page } from "../../components/layout/app-shell";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { TICKET_KEYS, ticketDetailQuery, ticketOptionsQuery, useApiMutation } from "../../lib/queries";
import type { OutboxMessage, TicketDetail, TicketEvent } from "../../lib/types";
import { cn, formatDateTime, formatPhone } from "../../lib/utils";
import { useWoPermissions, WO_STATUS_TONE } from "../work-orders/shared";
import { TechnicianPicker } from "../work-orders/new";
import { toastNotify } from "./new-dialog";
import { SlaBadge, TICKET_STATUS_TONE, TicketPriorityBadge, TicketStatusBadge } from "./shared";

// ---------------------------------------------------------------------------
// Dialog aksi
// ---------------------------------------------------------------------------

function AssignDialog({ ticket, onClose }: { ticket: TicketDetail; onClose: () => void }) {
  const options = useQuery(ticketOptionsQuery);
  const [staffId, setStaffId] = useState(ticket.assigneeStaffId ?? "");
  const save = useApiMutation({
    fn: () => api<TicketDetail>(`/tickets/${ticket.id}/assignee`, { method: "PUT", body: { assigneeStaffId: staffId || null } }),
    invalidate: TICKET_KEYS,
    success: "Penanggung jawab disimpan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Penanggung jawab tiket"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <Field label="Ditangani oleh">
        {(id) => (
          <Select id={id} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Belum ditentukan</option>
            {(options.data?.handlers ?? []).map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </Dialog>
  );
}

function EditDialog({ ticket, onClose }: { ticket: TicketDetail; onClose: () => void }) {
  const [subject, setSubject] = useState(ticket.subject);
  const [description, setDescription] = useState(ticket.description ?? "");
  const [category, setCategory] = useState<TicketCategory>(ticket.category);
  const [priority, setPriority] = useState<TicketPriority>(ticket.priority);
  const save = useApiMutation({
    fn: () => api<TicketDetail>(`/tickets/${ticket.id}`, { method: "PATCH", body: { subject, description, category, priority } }),
    invalidate: TICKET_KEYS,
    success: "Tiket diubah",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ubah tiket"
      description="Mengganti prioritas menghitung ulang target penyelesaian dari awal SLA."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={subject.trim().length < 3} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Subjek">{(id) => <Input id={id} value={subject} maxLength={160} onChange={(e) => setSubject(e.target.value)} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kategori">
            {(id) => (
              <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
                {TICKET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {TICKET_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Prioritas">
            {(id) => (
              <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>
                {TICKET_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {TICKET_PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Keterangan">{(id) => <Textarea id={id} rows={4} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

const STATUS_ACTION_LABELS: Record<TicketStatus, string> = {
  open: "Kembalikan ke Baru",
  in_progress: "Mulai proses",
  waiting_customer: "Menunggu pelanggan",
  resolved: "Selesaikan",
  closed: "Tutup tiket",
  cancelled: "Batalkan",
};

function StatusDialog({ ticket, to, onClose }: { ticket: TicketDetail; to: TicketStatus; onClose: () => void }) {
  const needsNote = to === "resolved" || to === "cancelled";
  const [note, setNote] = useState("");
  const [customerNote, setCustomerNote] = useState("");
  const [notify, setNotify] = useState(true);
  const run = useApiMutation({
    fn: () =>
      api<TicketDetail>(`/tickets/${ticket.id}/status`, {
        method: "POST",
        body: { status: to, note: note || undefined, customerNote: to === "resolved" && notify ? customerNote || undefined : undefined, notifyCustomer: notify },
      }),
    invalidate: TICKET_KEYS,
    success: `Status tiket: ${TICKET_STATUS_LABELS[to]}`,
    onSuccess: (r) => {
      toastNotify(r.notify, "Pesan tiket selesai");
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={STATUS_ACTION_LABELS[to]}
      description={to === "cancelled" ? "Status final: dipakai untuk tiket salah atau ganda." : to === "resolved" ? "Tiket selesai bisa dibuka lagi dalam 7 hari." : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button variant={to === "cancelled" ? "danger" : "primary"} disabled={needsNote && !note.trim()} loading={run.isPending} onClick={() => run.mutate(undefined)}>
            {STATUS_ACTION_LABELS[to]}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={to === "resolved" ? "Catatan penyelesaian internal (wajib, tidak dikirim ke pelanggan)" : to === "cancelled" ? "Alasan pembatalan (wajib)" : "Catatan (opsional)"}>
          {(id) => <Textarea id={id} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {to === "resolved" && ticket.customer && <Checkbox checked={notify} onChange={(e) => setNotify(e.target.checked)} label="Antrekan pesan tiket selesai ke pelanggan (WhatsApp)" />}
        {to === "resolved" && ticket.customer && notify && (
          <Field label="Hasil penanganan untuk pelanggan (opsional)" hint='Isi pesan WhatsApp ke pelanggan. Kosong = "Sudah ditangani".'>
            {(id) => <Textarea id={id} rows={2} maxLength={500} value={customerNote} onChange={(e) => setCustomerNote(e.target.value)} />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function ReopenDialog({ ticket, onClose }: { ticket: TicketDetail; onClose: () => void }) {
  const [note, setNote] = useState("");
  const run = useApiMutation({
    fn: () => api<TicketDetail>(`/tickets/${ticket.id}/reopen`, { method: "POST", body: { note: note || undefined } }),
    invalidate: TICKET_KEYS,
    success: "Tiket dibuka lagi",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Buka tiket lagi"
      description="Target penyelesaian (SLA) dihitung ulang dari sekarang."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            Buka lagi
          </Button>
        </>
      }
    >
      <Field label="Alasan (opsional)">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    </Dialog>
  );
}

function WorkOrderDialog({ ticket, onClose }: { ticket: TicketDetail; onClose: () => void }) {
  const [ids, setIds] = useState<string[]>([]);
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const run = useApiMutation({
    fn: () =>
      api<TicketDetail>(`/tickets/${ticket.id}/work-order`, {
        method: "POST",
        body: { technicianIds: ids, leadTechnicianId: ids[0] ?? null, scheduledDate: date || null, notes: notes || null },
      }),
    invalidate: TICKET_KEYS,
    success: (r) => `WO gangguan ${r.workOrder?.code ?? ""} dibuat`,
    onSuccess: (r) => {
      if (r.dispatch && !r.dispatch.ok) toast.warning(r.dispatch.skipped ? "WO tidak dikirim ke grup: kirim otomatis dimatikan" : `Belum terkirim ke grup teknisi: ${r.dispatch.error}`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Buat WO gangguan"
      description="Work order gangguan dibuat untuk layanan pelanggan ini dan tertaut ke tiket. Tiket otomatis selesai saat WO divalidasi."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            Buat WO
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Teknisi" hint="Kosongkan untuk menyimpan sebagai draf; setelah ditugaskan WO dikirim ke grup teknisi.">
          {() => <TechnicianPicker value={ids} onChange={setIds} fromTickets />}
        </Field>
        <Field label="Tanggal jadwal">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Catatan untuk teknisi">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Bagian halaman
// ---------------------------------------------------------------------------

/** Kode WO tertaut: tautan ke halaman WO hanya bila peran punya akses menu Work Order (kasir tidak; hanya kode). */
function WoLink({ wo, className, children }: { wo: { id: string }; className: string; children: React.ReactNode }) {
  const { perms } = useWoPermissions();
  if (!perms || !canUseWorkOrders(perms)) return <span className="inline-flex items-center gap-2 font-medium text-slate-800">{children}</span>;
  return (
    <Link to="/work-orders/$woId" params={{ woId: wo.id }} className={className}>
      {children}
    </Link>
  );
}

function Summary({ t }: { t: TicketDetail }) {
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4">
      <span className="text-slate-500">{label}</span>
      <span className="text-right text-slate-800">{value}</span>
    </div>
  );
  return (
    <Card>
      <CardContent className="space-y-1.5 text-sm">
        {row("Kategori", TICKET_CATEGORY_LABELS[t.category])}
        {row("Saluran", TICKET_CHANNEL_LABELS[t.channel])}
        {row("Penanggung jawab", t.assignee?.name ?? "Belum ditentukan")}
        {row("Target selesai", formatDateTime(t.slaDueAt))}
        {row("Tanggapan pertama", t.firstResponseAt ? formatDateTime(t.firstResponseAt) : "Belum ada")}
        {t.resolvedAt && row("Diselesaikan", formatDateTime(t.resolvedAt))}
        {row("Dibuat", `${formatDateTime(t.createdAt)}${t.createdByName ? ` · ${t.createdByName}` : ""}`)}
        {t.cancelReason && row("Alasan batal", t.cancelReason)}
        {t.customer &&
          row(
            "Pelanggan",
            <Link to="/customers/$customerId" params={{ customerId: t.customer.id }} className="font-medium text-brand-700 hover:underline">
              {t.customer.code} · {t.customer.name}
            </Link>,
          )}
        {t.customer?.phone && row("No. WhatsApp", formatPhone(t.customer.phone))}
        {t.customer?.address && row("Alamat", t.customer.address)}
        {t.subscription && row("Layanan", `${t.subscription.packageName ?? "–"} · ${t.subscription.odpCode ?? "–"} port ${t.subscription.portNo ?? "–"}`)}
        {t.workOrder &&
          row(
            "WO gangguan",
            <WoLink wo={t.workOrder} className="font-medium text-brand-700 hover:underline">
              {t.workOrder.code}
            </WoLink>,
          )}
      </CardContent>
    </Card>
  );
}

function eventText(e: TicketEvent): string {
  switch (e.kind) {
    case "created":
      return e.body ?? "Tiket dibuat";
    case "status":
      return e.fromStatus && e.toStatus ? `${TICKET_STATUS_LABELS[e.fromStatus]} → ${TICKET_STATUS_LABELS[e.toStatus]}` : (e.body ?? "Status berubah");
    default:
      return e.body ?? "";
  }
}

function Timeline({ t, canComment }: { t: TicketDetail; canComment: boolean }) {
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"internal" | "customer">("internal");
  const send = useApiMutation({
    fn: () => api<TicketDetail>(`/tickets/${t.id}/comments`, { method: "POST", body: { body, visibility } }),
    invalidate: TICKET_KEYS,
    success: "Komentar ditambahkan",
    onSuccess: () => setBody(""),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Riwayat & komentar</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {canComment && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <Textarea aria-label="Komentar" rows={3} maxLength={4000} value={body} placeholder="Tulis catatan penanganan…" onChange={(e) => setBody(e.target.value)} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label="Jenis komentar">
                <Button size="sm" variant={visibility === "internal" ? "secondary" : "ghost"} onClick={() => setVisibility("internal")}>
                  Internal
                </Button>
                <Button size="sm" variant={visibility === "customer" ? "secondary" : "ghost"} onClick={() => setVisibility("customer")}>
                  Untuk pelanggan
                </Button>
              </div>
              <Button size="sm" disabled={!body.trim()} loading={send.isPending} onClick={() => send.mutate(undefined)}>
                <MessageSquare className="size-3.5" /> Kirim
              </Button>
            </div>
            {visibility === "customer" && <p className="text-xs text-slate-500">Catatan "untuk pelanggan" ditandai agar mudah disampaikan; komentar tidak otomatis dikirim lewat WhatsApp.</p>}
          </div>
        )}
        <ol className="space-y-3">
          {[...t.events].reverse().map((e) => (
            <li key={e.id} className={cn("border-l-2 pl-3 text-sm", e.kind === "comment" ? (e.visibility === "customer" ? "border-brand-400" : "border-slate-300") : "border-slate-200")}>
              <div className="flex flex-wrap items-center gap-1.5">
                {e.kind === "comment" && <Badge tone={e.visibility === "customer" ? "brand" : "slate"}>{e.visibility === "customer" ? "Untuk pelanggan" : "Internal"}</Badge>}
                {e.kind === "status" && e.toStatus && <Badge tone={TICKET_STATUS_TONE[e.toStatus]}>{TICKET_STATUS_LABELS[e.toStatus]}</Badge>}
                {e.kind === "work_order" && <Badge tone="blue">Work order</Badge>}
                {e.kind === "assignment" && <Badge tone="purple">Penugasan</Badge>}
                {e.kind === "status" && <span className="text-slate-800">{eventText(e)}</span>}
                {e.kind !== "status" && e.kind !== "comment" && <span className="text-slate-800">{eventText(e)}</span>}
              </div>
              {(e.kind === "comment" || e.kind === "status") && e.body && e.body !== eventText(e) && <p className="mt-0.5 whitespace-pre-line text-slate-700">{e.body}</p>}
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
    invalidate: TICKET_KEYS,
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

type DialogKind = "assign" | "edit" | "reopen" | "workorder" | { status: TicketStatus } | null;

function TicketDetailView({ t }: { t: TicketDetail }) {
  const [dialog, setDialog] = useState<DialogKind>(null);
  const { actions } = t;
  const statusButtons = actions.transitions.filter((s) => s !== "closed" || t.status === "resolved");

  return (
    <Page>
      <Link to="/tickets" search={{}} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-700">
        <ArrowLeft className="size-4" /> Semua tiket
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold text-slate-500">{t.code}</p>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t.subject}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <TicketStatusBadge status={t.status} />
            <TicketPriorityBadge priority={t.priority} always />
            <SlaBadge sla={t.sla} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.createWorkOrder && (
            <Button onClick={() => setDialog("workorder")}>
              <Wrench className="size-4" /> Buat WO gangguan
            </Button>
          )}
          {actions.assign && (
            <Button variant="outline" onClick={() => setDialog("assign")}>
              <UserPlus className="size-4" /> {t.assignee ? "Ubah penanggung jawab" : "Tugaskan"}
            </Button>
          )}
          {actions.update && (
            <Button variant="outline" onClick={() => setDialog("edit")}>
              <Pencil className="size-4" /> Ubah
            </Button>
          )}
          {statusButtons
            .filter((s) => s !== "cancelled")
            .map((s) => (
              <Button key={s} variant={s === "resolved" ? "primary" : "outline"} onClick={() => setDialog({ status: s })}>
                {s === "resolved" && <CheckCircle2 className="size-4" />} {STATUS_ACTION_LABELS[s]}
              </Button>
            ))}
          {actions.reopen && (
            <Button variant="outline" onClick={() => setDialog("reopen")}>
              <RotateCcw className="size-4" /> Buka lagi
            </Button>
          )}
          {statusButtons.includes("cancelled") && (
            <Button variant="outline" onClick={() => setDialog({ status: "cancelled" })}>
              <Ban className="size-4 text-red-600" /> Batalkan
            </Button>
          )}
        </div>
      </div>

      {!actions.createWorkOrder && actions.update && t.customer && !t.subscriptionId && (
        <p className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Tiket belum tertaut ke layanan pelanggan, jadi WO gangguan belum bisa dibuat.</p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Keluhan</CardTitle>
            </CardHeader>
            <CardContent>
              {t.description ? <p className="whitespace-pre-line text-sm text-slate-800">{t.description}</p> : <p className="text-sm text-slate-500">Tidak ada keterangan tambahan.</p>}
              {t.resolution && (
                <div className="mt-3 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
                  <p className="text-xs font-semibold uppercase tracking-wide">Catatan penyelesaian (internal)</p>
                  <p className="whitespace-pre-line">{t.resolution}</p>
                </div>
              )}
            </CardContent>
          </Card>

          <Timeline t={t} canComment={actions.comment} />

          {t.canViewAttachments && (
            <Card>
              <CardHeader>
                <CardTitle>Foto & lampiran</CardTitle>
              </CardHeader>
              <CardContent>
                <AttachmentGallery ownerType="ticket" ownerId={t.id} editable={actions.comment} emptyText="Belum ada lampiran untuk tiket ini." />
              </CardContent>
            </Card>
          )}

          {t.messages.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Pesan ke pelanggan</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-5">
                  {t.messages.map((m) => (
                    <MessageItem key={m.id} m={m} canMark={actions.comment} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Summary t={t} />
          {t.workOrder && (
            <Card>
              <CardHeader>
                <CardTitle>Work order tertaut</CardTitle>
                <Badge tone={WO_STATUS_TONE[t.workOrder.status]}>{WO_STATUS_LABELS[t.workOrder.status]}</Badge>
              </CardHeader>
              <CardContent className="text-sm">
                <WoLink wo={t.workOrder} className="flex items-center gap-2 font-medium text-brand-700 hover:underline">
                  <ClipboardList className="size-4" /> {t.workOrder.code}
                </WoLink>
                <p className="mt-1 text-slate-600">{t.workOrder.title}</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {dialog === "assign" && <AssignDialog ticket={t} onClose={() => setDialog(null)} />}
      {dialog === "edit" && <EditDialog ticket={t} onClose={() => setDialog(null)} />}
      {dialog === "reopen" && <ReopenDialog ticket={t} onClose={() => setDialog(null)} />}
      {dialog === "workorder" && <WorkOrderDialog ticket={t} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && <StatusDialog ticket={t} to={dialog.status} onClose={() => setDialog(null)} />}
    </Page>
  );
}

export function TicketDetailPage({ ticketId }: { ticketId: string }) {
  const ticket = useQuery(ticketDetailQuery(ticketId));
  if (ticket.isPending) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (ticket.isError) {
    return (
      <Page>
        {ticket.error instanceof ApiError && (ticket.error.status === 404 || ticket.error.status === 403) ? (
          <EmptyState icon={<LifeBuoy className="size-8" />} title="Tiket tidak ditemukan">
            Tiket mungkin tidak ada, atau tidak terhubung ke work order Anda.
          </EmptyState>
        ) : (
          <ErrorBlock error={ticket.error} onRetry={() => void ticket.refetch()} />
        )}
        <Link to="/tickets" search={{}} className="mt-4 inline-block text-sm text-brand-700 hover:underline">
          Kembali ke daftar tiket
        </Link>
      </Page>
    );
  }
  // key: isian dialog diisi ulang dari data terbaru setelah tiket berubah
  return <TicketDetailView key={`${ticket.data.id}:${ticket.data.updatedAt}:${ticket.data.status}`} t={ticket.data} />;
}

