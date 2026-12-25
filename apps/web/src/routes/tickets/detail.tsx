/**
 * Detail tiket: ringkasan & SLA, timeline dengan kotak komentar (internal / untuk pelanggan),
 * lampiran, pesan WhatsApp ke pelanggan, dan tombol aksi yang hanya muncul untuk transisi yang sah.
 * Tata letak "Detail" (rencana 6): subjek 32px, StatusTag, chip nomor tiket, jalur serat layanan (bila ada),
 * satu tombol langkah berikutnya, aksi lain di menu "Aksi lain", isi 2/3 dan rail fakta tonal 1/3.
 */
import {
  canUseTickets,
  canUseWorkOrders,
  OUTBOX_STATUS_LABELS,
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  TICKET_CHANNEL_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  WO_STATUS_LABELS,
  type TicketCategory,
  type TicketPriority,
  type TicketStatus,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, Copy, ExternalLink, Play, Wrench } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { mapQuery } from "../../components/board/query-helpers";
import { Timeline } from "../../components/board/timeline";
import { Page } from "../../components/layout/app-shell";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import {
  Badge,
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  FiberPath,
  Field,
  focusWhenLost,
  ForbiddenState,
  Input,
  LoadingState,
  PageHeader,
  pageHeading,
  Panel,
  QuerySelect,
  SegmentedControl,
  Select,
  StatusGlyph,
  StatusTag,
  Textarea,
  type Fact,
  type MenuEntry,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { TICKET_KEYS, ticketDetailQuery, ticketOptionsQuery, useApiMutation } from "../../lib/queries";
import { OUTBOX_STATUS, WO_STATUS } from "../../lib/status";
import type { OutboxMessage, TicketDetail, TicketEvent } from "../../lib/types";
import { formatDateTime, formatPhone } from "../../lib/utils";
import { TechnicianPicker } from "../work-orders/new";
import { useWoPermissions } from "../work-orders/shared";
import { toastNotify } from "./new-dialog";
import { SlaBadge, TicketPriorityBadge, TicketStatusBadge, ticketStatusMeta, useTicketPermissions } from "./shared";

/** Tautan teks kecil: 44px di layar sentuh tanpa mengubah kepadatan desktop. */
const TEXT_LINK = "inline-flex items-center gap-1.5 font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";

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
      returnFocus={pageHeading}
      title="Penanggung jawab tiket"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan penanggung jawab
          </Button>
        </>
      }
    >
      <Field label="Ditangani oleh">
        {(id) => (
          <QuerySelect
            id={id}
            query={mapQuery(options, (o) => o.handlers)}
            placeholder="Belum ditentukan"
            emptyLabel="Belum ada pegawai penanggung jawab"
            optionValue={(h) => h.id}
            optionLabel={(h) => h.name}
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
          />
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
      returnFocus={pageHeading}
      title="Ubah tiket"
      description="Mengganti prioritas menghitung ulang target penyelesaian dari awal SLA."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={subject.trim().length < 3} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan perubahan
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
  cancelled: "Batalkan tiket",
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
      // Setelah status berganti, tombol utama atau item menu yang membuka dialog ini bisa hilang
      returnFocus={pageHeading}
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
            {(id, describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={2} maxLength={500} value={customerNote} onChange={(e) => setCustomerNote(e.target.value)} />}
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
      returnFocus={pageHeading}
      title="Buka tiket lagi"
      description="Target penyelesaian (SLA) dihitung ulang dari sekarang."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            Buka tiket lagi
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
      // "Buat WO gangguan" hilang setelah WO dibuat
      returnFocus={pageHeading}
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
      <div className="space-y-5">
        <fieldset aria-describedby="wo-tech-hint" className="space-y-1.5">
          <legend className="text-sm font-medium text-ink">Teknisi</legend>
          <TechnicianPicker value={ids} onChange={setIds} fromTickets />
          <p id="wo-tech-hint" className="text-xs text-ink-muted">
            Kosongkan untuk menyimpan sebagai draf; setelah ditugaskan WO dikirim ke grup teknisi.
          </p>
        </fieldset>
        <Field label="Tanggal jadwal (opsional)">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Catatan untuk teknisi (opsional)">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Bagian halaman
// ---------------------------------------------------------------------------

/** Kode WO tertaut: tautan ke halaman WO hanya bila peran punya akses menu Work Order (kasir tidak; hanya kode). */
function WoLink({ wo, className, children }: { wo: { id: string }; className: string; children: ReactNode }) {
  const { perms } = useWoPermissions();
  if (!perms || !canUseWorkOrders(perms)) return <span className="inline-flex items-center gap-1.5 font-medium text-ink">{children}</span>;
  return (
    <Link to="/work-orders/$woId" params={{ woId: wo.id }} className={className}>
      {children}
    </Link>
  );
}

function summaryFacts(t: TicketDetail): Fact[] {
  const facts: Fact[] = [
    { label: "Kategori", value: TICKET_CATEGORY_LABELS[t.category] },
    { label: "Saluran", value: TICKET_CHANNEL_LABELS[t.channel] },
    { label: "Penanggung jawab", value: t.assignee?.name ?? "Belum ditentukan" },
    { label: "Target selesai", value: formatDateTime(t.slaDueAt) },
    { label: "Tanggapan pertama", value: t.firstResponseAt ? formatDateTime(t.firstResponseAt) : "Belum ada" },
  ];
  if (t.resolvedAt) facts.push({ label: "Diselesaikan", value: formatDateTime(t.resolvedAt) });
  facts.push({ label: "Dibuat", value: `${formatDateTime(t.createdAt)}${t.createdByName ? ` · ${t.createdByName}` : ""}` });
  if (t.cancelReason) facts.push({ label: "Alasan batal", value: t.cancelReason });
  if (t.customer)
    facts.push({
      label: "Pelanggan",
      value: (
        <Link to="/customers/$customerId" params={{ customerId: t.customer.id }} className={TEXT_LINK}>
          {t.customer.code} · {t.customer.name}
        </Link>
      ),
    });
  if (t.customer?.phone) facts.push({ label: "No. WhatsApp", value: formatPhone(t.customer.phone) });
  if (t.customer?.address) facts.push({ label: "Alamat", value: t.customer.address });
  if (t.subscription) {
    facts.push({ label: "Paket", value: t.subscription.packageName ?? "–" });
    facts.push({ label: "PPPoE", value: t.subscription.pppoeUsername, mono: true });
  }
  return facts;
}

function eventText(e: TicketEvent): string {
  switch (e.kind) {
    case "created":
      return e.body ?? "Tiket dibuat";
    case "status":
      return e.fromStatus && e.toStatus ? `${TICKET_STATUS_LABELS[e.fromStatus]} → ${TICKET_STATUS_LABELS[e.toStatus]}` : (e.body ?? "Status berubah");
    case "comment":
      return "Komentar";
    default:
      return e.body ?? "";
  }
}

/** Label jenis kejadian sebagai teks (bukan warna garis): komentar internal vs untuk pelanggan, WO, penugasan. */
function eventTags(e: TicketEvent): ReactNode {
  if (e.kind === "comment") return e.visibility === "customer" ? <Badge tone="blue">Untuk pelanggan</Badge> : <Badge tone="slate">Internal</Badge>;
  if (e.kind === "status" && e.toStatus) return <StatusTag meta={ticketStatusMeta(e.toStatus)} />;
  if (e.kind === "work_order") return <Badge tone="slate">Work order</Badge>;
  if (e.kind === "assignment") return <Badge tone="slate">Penugasan</Badge>;
  return null;
}

function TicketTimeline({ t, canComment }: { t: TicketDetail; canComment: boolean }) {
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"internal" | "customer">("internal");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const send = useApiMutation({
    fn: () => api<TicketDetail>(`/tickets/${t.id}/comments`, { method: "POST", body: { body, visibility } }),
    invalidate: TICKET_KEYS,
    success: "Komentar ditambahkan",
    onSuccess: () => {
      setBody("");
      // Kotak kosong membuat "Kirim" nonaktif: fokus kembali ke kotak komentar untuk catatan berikutnya
      focusWhenLost(() => commentRef.current);
    },
  });
  const entries = [...t.events].reverse().map((e) => {
    const text = eventText(e);
    const showBody = (e.kind === "comment" || e.kind === "status") && e.body && e.body !== text;
    return {
      key: e.id,
      tags: eventTags(e),
      title: e.kind === "comment" ? <span className="sr-only">{text}</span> : text,
      body: showBody ? e.body : undefined,
      meta: `${formatDateTime(e.at)} · ${e.actorName ?? "sistem"}`,
    };
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Riwayat & komentar</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {canComment && (
          <Panel className="space-y-3">
            <Field label="Komentar">
              {(id) => <Textarea id={id} ref={commentRef} rows={3} maxLength={4000} value={body} placeholder="Tulis catatan penanganan…" onChange={(e) => setBody(e.target.value)} />}
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                label="Jenis komentar"
                size="sm"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { value: "internal", label: "Internal" },
                  { value: "customer", label: "Untuk pelanggan" },
                ]}
              />
              <Button size="sm" disabled={!body.trim()} loading={send.isPending} onClick={() => send.mutate(undefined)}>
                Kirim
              </Button>
            </div>
            {visibility === "customer" && <p className="text-xs text-ink-muted">Catatan "untuk pelanggan" ditandai agar mudah disampaikan; komentar tidak otomatis dikirim lewat WhatsApp.</p>}
          </Panel>
        )}
        <Timeline label="Riwayat tiket" entries={entries} />
      </CardContent>
    </Card>
  );
}

function MessageItem({ m, canMark }: { m: OutboxMessage; canMark: boolean }) {
  const copyRef = useRef<HTMLButtonElement>(null);
  const mark = useApiMutation({
    fn: () => api(`/messages/${m.id}/mark-sent`, { method: "POST", body: {} }),
    invalidate: TICKET_KEYS,
    success: "Ditandai sudah terkirim",
    // "Tandai terkirim" hilang setelah ini: fokus ke "Salin teks" pesan yang sama
    onSuccess: () => focusWhenLost(() => copyRef.current),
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
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <StatusTag meta={{ ...(OUTBOX_STATUS[m.status] ?? { family: "neutral" }), label: OUTBOX_STATUS_LABELS[m.status] }} />
        <span>
          ke {m.toLabel ?? m.toChatId} · {formatDateTime(m.createdAt)}
        </span>
      </div>
      {m.holdReason && <p className="text-xs text-warning-ink">{m.holdReason}</p>}
      {m.lastError && <p className="text-xs text-danger">{m.lastError}</p>}
      <WhatsAppBubble text={m.body} />
      <div className="flex flex-wrap gap-2">
        <Button ref={copyRef} size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="size-4" aria-hidden /> Salin teks
        </Button>
        <a href={m.waMeLink ?? `https://wa.me/?text=${encodeURIComponent(m.body)}`} target="_blank" rel="noopener noreferrer" className={buttonClass("outline", "sm")}>
          {/* ExternalLink: membuka WhatsApp di tab/aplikasi lain (tautan keluar) */}
          <ExternalLink className="size-4" aria-hidden /> Buka WhatsApp
        </a>
        {canMark && m.status === "manual_pending" && (
          <Button size="sm" variant="secondary" loading={mark.isPending} onClick={() => mark.mutate(undefined)}>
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

  // Satu langkah berikutnya sebagai tombol terisi; sisanya di menu "Aksi lain"
  const primaryStatus: TicketStatus | null = actions.createWorkOrder ? null : statusButtons.includes("resolved") ? "resolved" : statusButtons.includes("in_progress") ? "in_progress" : null;
  const primary = actions.createWorkOrder ? (
    <Button onClick={() => setDialog("workorder")}>
      {/* Wrench: pekerjaan perbaikan di lapangan */}
      <Wrench className="size-4" aria-hidden /> Buat WO gangguan
    </Button>
  ) : primaryStatus ? (
    <Button onClick={() => setDialog({ status: primaryStatus })}>
      {primaryStatus === "resolved" ? <CircleCheck className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />} {STATUS_ACTION_LABELS[primaryStatus]}
    </Button>
  ) : null;

  const overflow: MenuEntry[] = [];
  if (actions.assign) overflow.push({ label: t.assignee ? "Ubah penanggung jawab" : "Tugaskan", onSelect: () => setDialog("assign") });
  if (actions.update) overflow.push({ label: "Ubah tiket", onSelect: () => setDialog("edit") });
  for (const s of statusButtons) {
    if (s === "cancelled" || s === primaryStatus) continue;
    overflow.push({ label: STATUS_ACTION_LABELS[s], onSelect: () => setDialog({ status: s }) });
  }
  if (actions.reopen) overflow.push({ label: "Buka tiket lagi", onSelect: () => setDialog("reopen") });
  if (statusButtons.includes("cancelled")) overflow.push({ type: "separator" }, { label: STATUS_ACTION_LABELS.cancelled, destructive: true, onSelect: () => setDialog({ status: "cancelled" }) });

  const fiberHops = t.subscription?.odpCode
    ? [{ label: "ODP 1:8", value: t.subscription.odpCode }, ...(t.subscription.portNo ? [{ label: "Port", value: String(t.subscription.portNo) }] : [])]
    : null;

  return (
    <Page>
      <PageHeader
        size="display"
        breadcrumb={[
          <Link key="tickets" to="/tickets" search={{}}>
            Tiket
          </Link>,
        ]}
        title={t.subject}
        meta={
          <>
            <span className="rounded-chip bg-surface-sunken px-2 py-0.5 font-mono text-sm text-ink">{t.code}</span>
            <TicketStatusBadge status={t.status} size="md" />
            <TicketPriorityBadge priority={t.priority} always size="md" />
            <SlaBadge sla={t.sla} size="md" />
            {fiberHops && <FiberPath hops={fiberHops} className="basis-full" />}
          </>
        }
        actions={primary}
        overflowActions={overflow}
      />

      {!actions.createWorkOrder && actions.update && t.customer && !t.subscriptionId && (
        <p className="mb-6 flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-warning-strong">
          <StatusGlyph shape="triangle" className="mt-1" /> Tiket belum tertaut ke layanan pelanggan, jadi WO gangguan belum bisa dibuat.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Keluhan</CardTitle>
            </CardHeader>
            <CardContent>
              {t.description ? <p className="whitespace-pre-line text-sm text-ink">{t.description}</p> : <p className="text-sm text-ink-muted">Tidak ada keterangan tambahan.</p>}
              {t.resolution && (
                <div className="mt-3 rounded-control bg-success-tint px-3 py-2 text-sm text-success">
                  <p className="flex items-center gap-1.5 text-xs font-semibold">
                    <StatusGlyph shape="dot" /> Catatan penyelesaian (internal)
                  </p>
                  <p className="mt-1 whitespace-pre-line">{t.resolution}</p>
                </div>
              )}
            </CardContent>
          </Card>

          <TicketTimeline t={t} canComment={actions.comment} />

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
                <ul className="space-y-6">
                  {t.messages.map((m) => (
                    <MessageItem key={m.id} m={m} canMark={actions.comment} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        <Panel as="aside" aria-labelledby="ticket-facts" className="space-y-5 lg:sticky lg:top-20 lg:self-start">
          <div>
            <h2 id="ticket-facts" className="text-base font-semibold text-ink">
              Ringkasan
            </h2>
            <FactList className="mt-2" facts={summaryFacts(t)} />
          </div>
          {t.workOrder && (
            <div>
              <h2 className="text-base font-semibold text-ink">Work order tertaut</h2>
              <div className="mt-2 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <WoLink wo={t.workOrder} className={`${TEXT_LINK} font-mono text-sm`}>
                    {t.workOrder.code}
                  </WoLink>
                  <StatusTag meta={{ ...WO_STATUS[t.workOrder.status]!, label: WO_STATUS_LABELS[t.workOrder.status] }} />
                </div>
                <p className="text-sm text-ink-muted">{t.workOrder.title}</p>
              </div>
            </div>
          )}
        </Panel>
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
  // Role tanpa menu Tiket (sales) melihat ForbiddenState tanpa permintaan 403, sama dengan daftar tiket
  const { perms } = useTicketPermissions();
  const canView = perms ? canUseTickets(perms) : false;
  const ticket = useQuery({ ...ticketDetailQuery(ticketId), enabled: canView });
  if (perms && !canView) {
    return (
      <Page>
        <ForbiddenState page message="Menu Tiket hanya untuk admin, kasir, NOC, teknisi (tiket work order miliknya), super admin, dan owner." />
      </Page>
    );
  }
  if (!perms || ticket.isPending) {
    return (
      <Page>
        <LoadingState label="Memuat tiket…" />
      </Page>
    );
  }
  if (ticket.isError) {
    return (
      <Page>
        {ticket.error instanceof ApiError && (ticket.error.status === 404 || ticket.error.status === 403) ? (
          <EmptyState
            page
            title="Tiket tidak ditemukan"
            action={
              <Link to="/tickets" search={{}} className={TEXT_LINK}>
                Kembali ke daftar tiket
              </Link>
            }
          >
            Tiket mungkin tidak ada, atau tidak terhubung ke work order Anda.
          </EmptyState>
        ) : (
          <>
            <PageHeader title="Detail tiket" />
            <ErrorBlock error={ticket.error} onRetry={() => void ticket.refetch()} />
          </>
        )}
      </Page>
    );
  }
  // key hanya id: dialog dipasang saat dibuka sehingga isiannya selalu dari data terbaru. Memasang ulang seluruh
  // tampilan setelah setiap perubahan menghapus pembuka dialog dan kotak komentar, dan fokus jatuh ke body.
  return <TicketDetailView key={ticket.data.id} t={ticket.data} />;
}
