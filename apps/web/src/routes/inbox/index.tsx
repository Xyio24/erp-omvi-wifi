/**
 * Kotak Masuk WhatsApp: daftar percakapan, utas pesan (masuk + balasan dari antrean pesan), balas,
 * tautkan ke pelanggan, buat tiket dari pesan, tugaskan, dan tandai selesai.
 * Isi pesan adalah data pelanggan; halaman ini hanya untuk admin, kasir, noc, owner, dan super admin.
 */
import { ticketDraftFromMessage, TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type TicketCategory, type TicketPriority } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, CheckCheck, Copy, Download, ExternalLink, Inbox as InboxIcon, Link2, LifeBuoy, Paperclip, Send, UserCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, PageHeader, Select, Spinner, Textarea } from "../../components/ui";
import { Page } from "../../components/layout/app-shell";
import { api, errorMessage } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
import { ticketOptionsQuery, useApiMutation } from "../../lib/queries";
import { cn, formatDateTime, formatPhone } from "../../lib/utils";
import { CustomerPicker } from "../finance/shared";
import {
  AUTO_ACTION_LABELS,
  inboxDetailQuery,
  inboxListQuery,
  MATCH_LABELS,
  type ConversationDetail,
  type ConversationSummary,
  type InboxFilters,
  type InboundItem,
  type OutboundItem,
  type ReplyResult,
} from "./shared";

const INBOX_KEYS = [["inbox"]];

const STATUS_TONE: Record<string, "green" | "amber" | "red" | "slate"> = { queued: "amber", held: "amber", manual_pending: "amber", sent: "green", failed: "red", cancelled: "slate", sending: "amber" };
const STATUS_LABEL: Record<string, string> = {
  queued: "Antre kirim",
  held: "Ditahan",
  manual_pending: "Menunggu dikirim manual",
  sent: "Terkirim",
  failed: "Gagal",
  cancelled: "Dibatalkan",
  sending: "Mengirim",
};

export function InboxPage({ conversationId, onSelect }: { conversationId: string | undefined; onSelect: (id: string | undefined) => void }) {
  const [filters, setFilters] = useState<InboxFilters>({ status: "open", unread: false, mine: false, q: "" });
  const list = useQuery(inboxListQuery(filters));
  return (
    <Page className="max-w-7xl">
      <PageHeader
        title="Kotak Masuk WhatsApp"
        description="Pesan dari pelanggan lewat WhatsApp. Balasan mengikuti pengaturan kirim WhatsApp: selama kirim otomatis belum menyala, balasan disiapkan untuk dikirim manual (tombol WhatsApp / salin)."
      />
      <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
        <div className={cn("space-y-3", conversationId && "hidden lg:block")}>
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <Input
              placeholder="Cari nama, ID pelanggan, atau nomor"
              value={filters.q}
              onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
              aria-label="Cari percakapan"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Select
                className="h-8 w-auto"
                value={filters.status}
                onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value as InboxFilters["status"] }))}
                aria-label="Status percakapan"
              >
                <option value="open">Terbuka</option>
                <option value="done">Selesai</option>
                <option value="all">Semua</option>
              </Select>
              <Checkbox checked={filters.unread} onChange={(e) => setFilters((f) => ({ ...f, unread: e.target.checked }))} label="Belum dibaca" />
              <Checkbox checked={filters.mine} onChange={(e) => setFilters((f) => ({ ...f, mine: e.target.checked }))} label="Milik saya" />
            </div>
          </div>
          {list.isPending ? (
            <LoadingBlock />
          ) : list.isError ? (
            <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
          ) : list.data.items.length === 0 ? (
            <EmptyState icon={<InboxIcon className="size-8" />} title="Belum ada percakapan">
              Pesan pelanggan yang masuk ke WhatsApp kantor muncul di sini setelah webhook WAHA tersambung.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
              {list.data.items.map((c) => (
                <li key={c.id}>
                  <ConversationRow c={c} active={c.id === conversationId} onClick={() => onSelect(c.id)} />
                </li>
              ))}
            </ul>
          )}
          {list.data && list.data.total > list.data.items.length && (
            <p className="text-center text-xs text-slate-500">Menampilkan {list.data.items.length} dari {list.data.total} percakapan; persempit pencarian.</p>
          )}
        </div>

        <div className={cn(!conversationId && "hidden lg:block")}>
          {conversationId ? (
            <Thread id={conversationId} onBack={() => onSelect(undefined)} />
          ) : (
            <EmptyState icon={<InboxIcon className="size-8" />} title="Pilih percakapan">
              Pilih salah satu percakapan di kiri untuk membaca dan membalas.
            </EmptyState>
          )}
        </div>
      </div>
    </Page>
  );
}

function displayName(c: ConversationSummary): string {
  return c.customerName ?? c.displayName ?? formatPhone(c.msisdn);
}

function ConversationRow({ c, active, onClick }: { c: ConversationSummary; active: boolean; onClick: () => void }) {
  const preview = c.lastBody?.trim() ? c.lastBody.trim().replace(/\s+/g, " ") : c.lastHasMedia ? `[Lampiran${c.lastMediaType ? `: ${c.lastMediaType}` : ""}]` : "";
  return (
    <button type="button" onClick={onClick} className={cn("flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50", active && "bg-brand-50")}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className={cn("truncate text-sm", c.unreadCount > 0 ? "font-semibold text-slate-900" : "font-medium text-slate-800")}>{displayName(c)}</p>
          {c.status === "done" && <Badge tone="slate">Selesai</Badge>}
        </div>
        <p className="truncate text-xs text-slate-500">
          {c.customerCode ? `${c.customerCode} · ` : ""}
          {formatPhone(c.msisdn)}
        </p>
        <p className="mt-0.5 line-clamp-2 break-words text-sm text-slate-600">{preview}</p>
        <p className="mt-0.5 text-[11px] text-slate-400">
          {formatDateTime(c.lastMessageAt)}
          {c.assigneeName ? ` · ${c.assigneeName}` : ""}
        </p>
      </div>
      {c.unreadCount > 0 && <span className="mt-1 rounded-full bg-emerald-500 px-1.5 text-[11px] font-semibold text-white">{c.unreadCount}</span>}
    </button>
  );
}

function Thread({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useQuery(inboxDetailQuery(id));
  const options = useQuery(ticketOptionsQuery);
  const [ticketFor, setTicketFor] = useState<InboundItem | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const unread = q.data?.conversation.unreadCount ?? 0;

  const markRead = useApiMutation({ fn: () => api(`/inbox/conversations/${id}/read`, { method: "POST" }), invalidate: INBOX_KEYS });
  useEffect(() => {
    if (unread > 0 && !markRead.isPending) markRead.mutate(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, unread]);
  const total = q.data?.messages.length ?? 0;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [id, total]);

  const setStatus = useApiMutation({
    fn: (status: "open" | "done") => api(`/inbox/conversations/${id}/status`, { method: "PUT", body: { status } }),
    invalidate: INBOX_KEYS,
    success: "Percakapan diperbarui",
  });
  const assign = useApiMutation({
    fn: (assigneeStaffId: string | null) => api(`/inbox/conversations/${id}/assignee`, { method: "PUT", body: { assigneeStaffId } }),
    invalidate: INBOX_KEYS,
    success: "Penanggung jawab diperbarui",
  });

  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { conversation: c, messages, candidates } = q.data;

  return (
    <div className="flex min-h-[32rem] flex-col rounded-xl border border-slate-200 bg-white">
      <div className="space-y-2 border-b border-slate-200 p-4">
        <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap">
          <Button size="icon" variant="ghost" className="lg:hidden" onClick={onBack} aria-label="Kembali ke daftar">
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1 basis-40">
            <h2 className="truncate text-base font-semibold text-slate-900">{displayName(c)}</h2>
            <p className="text-xs text-slate-500">
              {formatPhone(c.msisdn)} · {MATCH_LABELS[c.matchState]}
              {c.customerId && c.customerCode && (
                <>
                  {" · "}
                  <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className="text-brand-700 hover:underline">
                    {c.customerCode}
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
            <Button size="sm" variant="outline" onClick={() => setLinkOpen(true)}>
              <Link2 className="size-3.5" /> {c.customerId ? "Ganti pelanggan" : "Tautkan pelanggan"}
            </Button>
            <Button size="sm" variant="outline" loading={setStatus.isPending} onClick={() => setStatus.mutate(c.status === "open" ? "done" : "open")}>
              <CheckCheck className="size-3.5" /> {c.status === "open" ? "Tandai selesai" : "Buka lagi"}
            </Button>
            <ExportButton id={id} msisdn={c.msisdn} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <UserCheck className="size-4 text-slate-400" aria-hidden />
          <label htmlFor="inbox-assignee" className="text-slate-500">
            Penanggung jawab
          </label>
          <Select
            id="inbox-assignee"
            className="h-8 w-auto"
            value={c.assigneeStaffId ?? ""}
            disabled={assign.isPending}
            onChange={(e) => assign.mutate(e.target.value || null)}
          >
            <option value="">Belum ditentukan</option>
            {(options.data?.handlers ?? []).map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        </div>
        {c.matchState === "ambiguous" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Nomor ini terdaftar pada {candidates.length} pelanggan{candidates.length ? ` (${candidates.map((x) => x.code).join(", ")})` : ""}. Balasan otomatis tidak memberi data apa pun;
            tautkan ke pelanggan yang benar bila sudah dipastikan.
          </p>
        )}
        {c.matchState === "none" && (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">Nomor ini belum dikenali. Balasan otomatis tidak memberi data pelanggan.</p>
        )}
      </div>

      <div className="max-h-[28rem] flex-1 space-y-3 overflow-y-auto bg-slate-50 p-4">
        {messages.length === 0 && <p className="text-center text-sm text-slate-500">Belum ada pesan.</p>}
        {messages.map((m) =>
          m.direction === "in" ? (
            <InboundBubble key={`i-${m.id}`} m={m} canCreateTicket={q.data.canCreateTicket && Boolean(c.customerId)} onTicket={() => setTicketFor(m)} />
          ) : (
            <OutboundBubble key={`o-${m.id}`} m={m} />
          ),
        )}
        <div ref={bottom} />
      </div>

      <ReplyBox id={id} />

      {ticketFor && <TicketDialog message={ticketFor} detail={q.data} onClose={() => setTicketFor(null)} />}
      {linkOpen && <LinkDialog detail={q.data} onClose={() => setLinkOpen(false)} />}
    </div>
  );
}

function InboundBubble({ m, canCreateTicket, onTicket }: { m: InboundItem; canCreateTicket: boolean; onTicket: () => void }) {
  return (
    <div className="flex">
      <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3 py-2 shadow-xs">
        {m.body && <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{m.body}</p>}
        {m.hasMedia && (
          <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
            <Paperclip className="size-3" /> Lampiran{m.media?.mimetype ? ` (${m.media.mimetype})` : ""}
            {m.media?.filename ? ` · ${m.media.filename}` : ""} — berkas tidak disimpan di ERP, buka di WhatsApp.
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
          <span>{formatDateTime(m.at)}</span>
          {m.autoAction && m.autoAction !== "none" && <span>{AUTO_ACTION_LABELS[m.autoAction] ?? m.autoAction}</span>}
          {m.ticketId ? (
            <Link to="/tickets/$ticketId" params={{ ticketId: m.ticketId }} className="inline-flex items-center gap-1 text-brand-700 hover:underline">
              <LifeBuoy className="size-3" /> Lihat tiket
            </Link>
          ) : (
            canCreateTicket && (
              <button type="button" onClick={onTicket} className="inline-flex items-center gap-1 text-brand-700 hover:underline">
                <LifeBuoy className="size-3" /> Buat tiket
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}

function OutboundBubble({ m }: { m: OutboundItem }) {
  const manualFlow = m.status === "manual_pending" || m.status === "held" || m.status === "failed";
  const markSent = useApiMutation({ fn: () => api(`/messages/${m.id}/mark-sent`, { method: "POST" }), invalidate: [["inbox"], ["messages"]], success: "Ditandai terkirim" });
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-brand-100 px-3 py-2">
        <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{m.body}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
          <span>{formatDateTime(m.at)}</span>
          {m.auto && <span>Otomatis</span>}
          <Badge tone={STATUS_TONE[m.status] ?? "slate"}>{STATUS_LABEL[m.status] ?? m.status}</Badge>
        </div>
        {m.holdReason && m.status === "held" && <p className="mt-1 text-[11px] text-amber-700">{m.holdReason}</p>}
        {manualFlow && (
          <div className="mt-2 flex flex-wrap gap-2">
            {m.waMeLink && (
              <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)}>
                <ExternalLink className="size-3.5" /> Buka WhatsApp
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)}>
              <Copy className="size-3.5" /> Salin
            </Button>
            <Button size="sm" variant="outline" loading={markSent.isPending} onClick={() => markSent.mutate(undefined)}>
              <CheckCheck className="size-3.5" /> Tandai terkirim
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function ReplyBox({ id }: { id: string }) {
  const [text, setText] = useState("");
  const [last, setLast] = useState<ReplyResult | null>(null);
  const send = useApiMutation({
    fn: () => api<ReplyResult>(`/inbox/conversations/${id}/reply`, { method: "POST", body: { text } }),
    invalidate: [["inbox"], ["messages"]],
    onSuccess: (r) => {
      setText("");
      setLast(r);
    },
    success: (r) => (r.sent ? "Balasan diantrekan untuk dikirim" : "Balasan disiapkan; kirim manual lewat WhatsApp"),
  });
  return (
    <div className="space-y-2 border-t border-slate-200 p-4">
      {last && !last.sent && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="flex-1">Kirim otomatis WhatsApp belum menyala: balasan ini belum terkirim. Kirim sendiri lalu tandai terkirim.</span>
          {last.waMeLink && (
            <Button size="sm" variant="outline" onClick={() => openWhatsApp(last.waMeLink!)}>
              <ExternalLink className="size-3.5" /> Buka WhatsApp
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => void copyWithToast(last.text)}>
            <Copy className="size-3.5" /> Salin
          </Button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <Textarea rows={2} className="min-h-[2.5rem] min-w-0 flex-1" maxLength={2000} placeholder="Tulis balasan…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Isi balasan" />
        <Button disabled={!text.trim()} loading={send.isPending} onClick={() => send.mutate(undefined)}>
          <Send className="size-4" /> Balas
        </Button>
      </div>
    </div>
  );
}

function ExportButton({ id, msisdn }: { id: string; msisdn: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const data = await api<unknown>(`/inbox/conversations/${id}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `percakapan-${msisdn}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? errorMessage(e) : "Gagal mengunduh");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" variant="ghost" loading={busy} onClick={() => void download()} title="Unduh percakapan (admin; tercatat di audit log)">
      <Download className="size-3.5" />
    </Button>
  );
}

function LinkDialog({ detail, onClose }: { detail: ConversationDetail; onClose: () => void }) {
  const c = detail.conversation;
  const [customerId, setCustomerId] = useState(c.customerId ?? "");
  const [label, setLabel] = useState(c.customerName ?? "");
  const save = useApiMutation({
    fn: (cid: string | null) => api(`/inbox/conversations/${c.id}/customer`, { method: "PUT", body: { customerId: cid } }),
    invalidate: INBOX_KEYS,
    success: "Tautan pelanggan disimpan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Tautkan ke pelanggan"
      description="Pilih pelanggan pemilik nomor ini. Balasan otomatis (tagihan, gangguan) akan memakai data pelanggan yang ditautkan, jadi pastikan orangnya benar."
      footer={
        <>
          {c.customerId && (
            <Button variant="outline" loading={save.isPending} onClick={() => save.mutate(null)}>
              Lepas tautan
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!customerId} loading={save.isPending} onClick={() => save.mutate(customerId)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {detail.candidates.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {detail.candidates.map((x) => (
              <Button key={x.id} size="sm" variant={customerId === x.id ? "primary" : "outline"} onClick={() => { setCustomerId(x.id); setLabel(`${x.code} · ${x.name}`); }}>
                {x.code} · {x.name}
              </Button>
            ))}
          </div>
        )}
        <Field label="Pelanggan">{(id) => <CustomerPicker id={id} value={customerId} label={label} onChange={(cid, l) => { setCustomerId(cid); setLabel(l); }} />}</Field>
      </div>
    </Dialog>
  );
}

function TicketDialog({ message, detail, onClose }: { message: InboundItem; detail: ConversationDetail; onClose: () => void }) {
  const draft = useMemo(() => ticketDraftFromMessage(message.body), [message.body]);
  const [category, setCategory] = useState<TicketCategory>("internet_mati");
  const [priority, setPriority] = useState<TicketPriority>("normal");
  const [subject, setSubject] = useState(draft.subject);
  const [description, setDescription] = useState(draft.description);
  const [subscriptionId, setSubscriptionId] = useState("");
  const [notify, setNotify] = useState(true);
  const subs = detail.liveSubscriptions;
  const save = useApiMutation({
    fn: () =>
      api<{ ticket: { id: string; code: string } }>(`/inbox/messages/${message.id}/ticket`, {
        method: "POST",
        body: { category, priority, subject, description: description || null, subscriptionId: subscriptionId || (subs.length === 1 ? subs[0]!.id : null), notifyCustomer: notify },
      }),
    invalidate: [["inbox"], ["tickets"], ["messages"]],
    success: (r) => `Tiket ${r.ticket.code} dibuat`,
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title="Buat tiket dari pesan"
      description={`Pelanggan: ${detail.conversation.customerCode ?? ""} ${detail.conversation.customerName ?? ""}. Saluran tiket: WhatsApp.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={subject.trim().length < 3} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Buat tiket
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kategori">
            {(id) => (
              <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
                {TICKET_CATEGORIES.map((x) => (
                  <option key={x} value={x}>
                    {TICKET_CATEGORY_LABELS[x]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Prioritas">
            {(id) => (
              <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>
                {TICKET_PRIORITIES.map((x) => (
                  <option key={x} value={x}>
                    {TICKET_PRIORITY_LABELS[x]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {subs.length > 1 && (
          <Field label="Layanan yang bermasalah" hint="Kosongkan bila belum jelas layanan mana.">
            {(id) => (
              <Select id={id} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)}>
                <option value="">Belum ditentukan</option>
                {subs.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    Layanan {i + 1} ({s.status})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Subjek">{(id) => <Input id={id} value={subject} maxLength={160} onChange={(e) => setSubject(e.target.value)} />}</Field>
        <Field label="Keterangan">{(id) => <Textarea id={id} rows={4} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <Checkbox checked={notify} onChange={(e) => setNotify(e.target.checked)} label="Antrekan pesan konfirmasi tiket ke pelanggan (WhatsApp)" />
        {save.isPending && <Spinner />}
      </div>
    </Dialog>
  );
}
