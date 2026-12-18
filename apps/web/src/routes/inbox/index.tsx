/**
 * Kotak Masuk WhatsApp: daftar percakapan, utas pesan (masuk + balasan dari antrean pesan), balas,
 * tautkan ke pelanggan, buat tiket dari pesan, tugaskan, dan tandai selesai.
 * Isi pesan adalah data pelanggan; halaman ini hanya untuk admin, kasir, noc, owner, dan super admin.
 *
 * Tata letak (R-31): dua panel setinggi layar (dvh, bukan tinggi minimum tetap) supaya kotak balasan selalu
 * terlihat tanpa menggulir halaman; daftar dan utas masing-masing menggulir di dalam panelnya. Titik fokus = utas
 * yang dibuka. Pesan keluar di tint primary-subtle (ink 16,08:1), pesan masuk putih bertepi: arah pesan terbaca dari
 * posisi dan latar, bukan warna saja. Status pesan keluar memakai satu peta (OUTBOX_STATUS) yang sama dengan menu
 * Pesan WhatsApp.
 */
import { canUseInbox, ticketDraftFromMessage, TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type TicketCategory, type TicketPriority } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, CheckCheck, Copy, Download, ExternalLink, Inbox as InboxIcon, Link2, LifeBuoy, Paperclip, Send } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Button,
  Checkbox,
  CountBadge,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  Input,
  LoadingState,
  PageHeader,
  SegmentedControl,
  Select,
  StatusGlyph,
  StatusTag,
  Textarea,
} from "../../components/ui";
import { Page } from "../../components/layout/app-shell";
import { api, errorMessage } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
import { meQuery, ticketOptionsQuery, useApiMutation } from "../../lib/queries";
import { OUTBOX_STATUS } from "../../lib/status";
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

/**
 * Tinggi panel: layar dikurangi bilah atas 56px dan jarak halaman, minimal 26rem supaya kotak balasan dan beberapa
 * pesan tetap muat di HP yang pendek. dvh mengikuti bilah alamat peramban HP yang muncul/hilang.
 */
const PANE_HEIGHT = "h-[calc(100dvh-6rem)] min-h-[26rem]";

const STATUS_OPTIONS = [
  { value: "open", label: "Terbuka" },
  { value: "done", label: "Selesai" },
  { value: "all", label: "Semua" },
] as const;

type InboxPageProps = { conversationId: string | undefined; onSelect: (id: string | undefined) => void };

export function InboxPage(props: InboxPageProps) {
  const me = useQuery(meQuery);
  // Peran tanpa akses tidak pernah memicu permintaan ke /api/inbox (langsung ForbiddenState)
  if (!me.data) {
    return (
      <Page>
        <PageHeader title="Kotak Masuk WhatsApp" />
        {me.isError ? <ErrorBlock error={me.error} onRetry={() => void me.refetch()} /> : <LoadingState />}
      </Page>
    );
  }
  if (!canUseInbox(me.data.roles)) {
    return (
      <Page>
        <PageHeader title="Kotak Masuk WhatsApp" />
        <ForbiddenState message="Menu ini untuk Admin, Kasir, dan NOC." />
      </Page>
    );
  }
  return <InboxContent {...props} />;
}

function InboxContent({ conversationId, onSelect }: InboxPageProps) {
  const [filters, setFilters] = useState<InboxFilters>({ status: "open", unread: false, mine: false, q: "" });
  const list = useQuery(inboxListQuery(filters));
  const activeCount = (filters.status !== "open" ? 1 : 0) + (filters.unread ? 1 : 0) + (filters.mine ? 1 : 0) + (filters.q.trim() ? 1 : 0);
  const clear = () => setFilters({ status: "open", unread: false, mine: false, q: "" });
  return (
    <Page>
      <PageHeader
        title="Kotak Masuk WhatsApp"
        description="Pesan dari pelanggan lewat WhatsApp. Balasan mengikuti pengaturan kirim WhatsApp: selama kirim otomatis belum menyala, balasan disiapkan untuk dikirim manual (tombol WhatsApp / salin)."
      />
      <div className="grid gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <section aria-label="Daftar percakapan" className={cn("min-w-0 lg:flex lg:h-[calc(100dvh-6rem)] lg:min-h-[26rem] lg:flex-col", conversationId && "hidden lg:flex")}>
          <FilterBar
            className="lg:shrink-0"
            search={{ label: "Cari percakapan", value: filters.q, onChange: (q) => setFilters((f) => ({ ...f, q })), placeholder: "Cari nama, ID pelanggan, atau nomor" }}
            chips={[
              { key: "unread", label: "Belum dibaca", pressed: filters.unread, onToggle: () => setFilters((f) => ({ ...f, unread: !f.unread })) },
              { key: "mine", label: "Milik saya", pressed: filters.mine, onToggle: () => setFilters((f) => ({ ...f, mine: !f.mine })) },
            ]}
            filters={
              <SegmentedControl
                label="Status percakapan"
                size="sm"
                options={STATUS_OPTIONS}
                value={filters.status}
                onChange={(status) => setFilters((f) => ({ ...f, status }))}
              />
            }
            activeCount={activeCount}
            onClear={clear}
          />
          <div className="min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {list.isPending ? (
              <LoadingState rows={4} />
            ) : list.isError && !list.data ? (
              <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
            ) : list.data.items.length === 0 ? (
              activeCount > 0 ? (
                <FilteredEmptyState onClearFilter={clear} />
              ) : (
                <EmptyState icon={<InboxIcon className="size-8" />} title="Belum ada percakapan">
                  Pesan pelanggan yang masuk ke WhatsApp kantor muncul di sini setelah webhook WAHA tersambung.
                </EmptyState>
              )
            ) : (
              <>
                {list.isError && <ErrorState title="Daftar terbaru gagal dimuat" message="Yang tampil hasil sebelumnya." onRetry={() => void list.refetch()} className="mb-3" />}
                <ul className="divide-y divide-outline overflow-hidden rounded-control border border-outline bg-surface">
                  {list.data.items.map((c) => (
                    <li key={c.id}>
                      <ConversationRow c={c} active={c.id === conversationId} onClick={() => onSelect(c.id)} />
                    </li>
                  ))}
                </ul>
                {list.data.total > list.data.items.length && (
                  <p className="mt-2 text-center text-xs text-ink-muted">
                    Menampilkan {list.data.items.length} dari {list.data.total} percakapan; persempit pencarian.
                  </p>
                )}
              </>
            )}
          </div>
        </section>

        <div className={cn("min-w-0", !conversationId && "hidden lg:block")}>
          {conversationId ? (
            <Thread id={conversationId} onBack={() => onSelect(undefined)} />
          ) : (
            <EmptyState icon={<InboxIcon className="size-8" />} title="Pilih percakapan" className={PANE_HEIGHT}>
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
  // Di atas tint primary-subtle ink-muted hanya 4,19:1; baris aktif memakai ink-soft
  const meta = active ? "text-ink-soft" : "text-ink-muted";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn("flex w-full items-start gap-3 px-4 py-3 text-left transition-colors", active ? "bg-primary-subtle" : "hover:bg-surface-raised")}
    >
      <span className="block min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={cn("truncate text-sm text-ink", c.unreadCount > 0 ? "font-semibold" : "font-medium")}>{displayName(c)}</span>
          {c.status === "done" && <StatusTag meta={{ label: "Selesai", family: "success" }} />}
        </span>
        <span className={cn("block truncate text-xs", meta)}>
          {c.customerCode ? `${c.customerCode} · ` : ""}
          {formatPhone(c.msisdn)}
        </span>
        <span className="mt-0.5 line-clamp-2 block text-sm break-words text-ink">{preview}</span>
        <span className={cn("mt-0.5 block text-xs tabular-nums", meta)}>
          {formatDateTime(c.lastMessageAt)}
          {c.assigneeName ? ` · ${c.assigneeName}` : ""}
        </span>
      </span>
      {c.unreadCount > 0 && (
        <span className="mt-0.5 inline-flex shrink-0 items-center">
          <CountBadge count={c.unreadCount} tone="alert" />
          <span className="sr-only"> pesan belum dibaca</span>
        </span>
      )}
    </button>
  );
}

function Thread({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useQuery(inboxDetailQuery(id));
  const options = useQuery(ticketOptionsQuery);
  const [ticketFor, setTicketFor] = useState<InboundItem | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const unread = q.data?.conversation.unreadCount ?? 0;

  const markRead = useApiMutation({ fn: () => api(`/inbox/conversations/${id}/read`, { method: "POST" }), invalidate: INBOX_KEYS });
  useEffect(() => {
    if (unread > 0 && !markRead.isPending) markRead.mutate(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, unread]);
  const total = q.data?.messages.length ?? 0;
  // Pesan terbaru di bawah: gulir panel pesan saja (bukan seluruh halaman) ke dasar
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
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

  if (q.isPending) return <LoadingState label="Memuat percakapan…" className={PANE_HEIGHT} />;
  if (q.isError && !q.data) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { conversation: c, messages, candidates } = q.data;

  return (
    <section aria-labelledby="utas-judul" className={cn("flex flex-col overflow-hidden rounded-control border border-outline bg-surface", PANE_HEIGHT)}>
      <div className="shrink-0 space-y-2 border-b border-outline p-4 max-sm:p-3">
        <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap">
          <Button size="icon" variant="ghost" className="lg:hidden" onClick={onBack} aria-label="Kembali ke daftar">
            <ArrowLeft className="size-4" aria-hidden />
          </Button>
          <div className="min-w-0 flex-1 basis-40">
            <h2 id="utas-judul" className="truncate text-base font-semibold text-ink">
              {displayName(c)}
            </h2>
            <p className="flex flex-wrap items-center gap-x-1 text-xs text-ink-muted">
              <span>
                {formatPhone(c.msisdn)} · {MATCH_LABELS[c.matchState]}
              </span>
              {c.customerId && c.customerCode && (
                <>
                  <span aria-hidden>·</span>
                  <Link
                    to="/customers/$customerId"
                    params={{ customerId: c.customerId }}
                    className="inline-flex items-center font-mono font-medium text-primary-ink hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
                  >
                    {c.customerCode}
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
            <Button size="sm" variant="outline" onClick={() => setLinkOpen(true)}>
              <Link2 className="size-3.5" aria-hidden /> {c.customerId ? "Ganti pelanggan" : "Tautkan pelanggan"}
            </Button>
            <Button size="sm" variant="outline" loading={setStatus.isPending} onClick={() => setStatus.mutate(c.status === "open" ? "done" : "open")}>
              <CheckCheck className="size-3.5" aria-hidden /> {c.status === "open" ? "Tandai selesai" : "Buka lagi"}
            </Button>
            <ExportButton id={id} msisdn={c.msisdn} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor="inbox-assignee" className="text-ink-muted">
            Penanggung jawab
          </label>
          <Select
            id="inbox-assignee"
            controlSize="sm"
            className="w-auto"
            value={c.assigneeStaffId ?? ""}
            disabled={assign.isPending || options.isError}
            onChange={(e) => assign.mutate(e.target.value || null)}
          >
            <option value="">{options.isError ? "Daftar petugas gagal dimuat" : "Belum ditentukan"}</option>
            {(options.data?.handlers ?? []).map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
          {options.isError && (
            <button type="button" className="text-sm font-semibold text-primary-ink underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => void options.refetch()}>
              Coba lagi
            </button>
          )}
        </div>
        {c.matchState === "ambiguous" && (
          <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-xs text-warning-strong">
            <StatusGlyph shape="triangle" className="mt-0.5" />
            <span>
              Nomor ini terdaftar pada {candidates.length} pelanggan{candidates.length ? ` (${candidates.map((x) => x.code).join(", ")})` : ""}. Balasan otomatis tidak memberi data apa pun;
              tautkan ke pelanggan yang benar bila sudah dipastikan.
            </span>
          </p>
        )}
        {c.matchState === "none" && (
          <p className="rounded-control bg-surface-raised px-3 py-2 text-xs text-ink">Nomor ini belum dikenali. Balasan otomatis tidak memberi data pelanggan.</p>
        )}
        {q.isError && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
            <StatusGlyph shape="square" /> Percakapan terbaru gagal dimuat; yang tampil versi sebelumnya.
            <button type="button" className="font-semibold text-primary-ink underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => void q.refetch()}>
              Coba lagi
            </button>
          </p>
        )}
      </div>

      {/* Panel pesan menggulir sendiri; tabIndex 0 supaya bisa digulir dengan papan ketik */}
      <div ref={scroller} role="log" aria-label="Isi percakapan" tabIndex={0} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-surface-raised p-4 max-sm:p-3">
        {messages.length === 0 && <p className="text-center text-sm text-ink-muted">Belum ada pesan.</p>}
        {messages.map((m) =>
          m.direction === "in" ? (
            <InboundBubble key={`i-${m.id}`} m={m} canCreateTicket={q.data.canCreateTicket && Boolean(c.customerId)} onTicket={() => setTicketFor(m)} />
          ) : (
            <OutboundBubble key={`o-${m.id}`} m={m} />
          ),
        )}
      </div>

      <ReplyBox id={id} />

      {ticketFor && <TicketDialog message={ticketFor} detail={q.data} onClose={() => setTicketFor(null)} />}
      {linkOpen && <LinkDialog detail={q.data} onClose={() => setLinkOpen(false)} />}
    </section>
  );
}

/** Tautan/tombol kecil di gelembung: tetap 12px, tetapi 44px di layar sentuh. */
const BUBBLE_ACTION = "inline-flex items-center gap-1 font-medium text-primary-ink hover:underline pointer-coarse:min-h-11";

function InboundBubble({ m, canCreateTicket, onTicket }: { m: InboundItem; canCreateTicket: boolean; onTicket: () => void }) {
  return (
    <div className="flex">
      <div className="max-w-[85%] rounded-sheet rounded-tl-chip border border-outline bg-surface px-3 py-2">
        <p className="sr-only">Pesan masuk</p>
        {m.body && <p className="text-sm break-words whitespace-pre-wrap text-ink">{m.body}</p>}
        {m.hasMedia && (
          <p className="mt-1 flex items-start gap-1 text-xs text-ink-muted">
            <Paperclip className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>
              Lampiran{m.media?.mimetype ? ` (${m.media.mimetype})` : ""}
              {m.media?.filename ? ` · ${m.media.filename}` : ""}. Berkas tidak disimpan di ERP, buka di WhatsApp.
            </span>
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
          <span className="tabular-nums">{formatDateTime(m.at)}</span>
          {m.autoAction && m.autoAction !== "none" && <span>{AUTO_ACTION_LABELS[m.autoAction] ?? m.autoAction}</span>}
          {m.ticketId ? (
            <Link to="/tickets/$ticketId" params={{ ticketId: m.ticketId }} className={BUBBLE_ACTION}>
              <LifeBuoy className="size-3" aria-hidden /> Lihat tiket
            </Link>
          ) : (
            canCreateTicket && (
              <button type="button" onClick={onTicket} className={BUBBLE_ACTION}>
                <LifeBuoy className="size-3" aria-hidden /> Buat tiket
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
      <div className="max-w-[85%] rounded-sheet rounded-tr-chip bg-primary-subtle px-3 py-2">
        <p className="sr-only">Balasan kantor</p>
        <p className="text-sm break-words whitespace-pre-wrap text-ink">{m.body}</p>
        {/* Teks di tint memakai ink-soft (6,85:1), bukan ink-muted */}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
          <span className="tabular-nums">{formatDateTime(m.at)}</span>
          {m.auto && <span>Otomatis</span>}
          <StatusTag map={OUTBOX_STATUS} value={m.status} />
        </div>
        {m.holdReason && m.status === "held" && (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-ink">
            <StatusGlyph shape="triangle" className="mt-[3px] text-warning-ink" /> {m.holdReason}
          </p>
        )}
        {manualFlow && (
          <div className="mt-2 flex flex-wrap gap-2">
            {m.waMeLink && (
              <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)}>
                <ExternalLink className="size-3.5" aria-hidden /> Buka WhatsApp
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)}>
              <Copy className="size-3.5" aria-hidden /> Salin
            </Button>
            <Button size="sm" variant="outline" loading={markSent.isPending} onClick={() => markSent.mutate(undefined)}>
              <CheckCheck className="size-3.5" aria-hidden /> Tandai terkirim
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
    <div className="shrink-0 space-y-2 border-t border-outline p-4 max-sm:p-3">
      {last && !last.sent && (
        <div className="flex flex-wrap items-center gap-2 rounded-control bg-warning-tint px-3 py-2 text-xs text-warning-strong">
          <StatusGlyph shape="triangle" />
          <span className="flex-1">Kirim otomatis WhatsApp belum menyala: balasan ini belum terkirim. Kirim sendiri lalu tandai terkirim.</span>
          {last.waMeLink && (
            <Button size="sm" variant="outline" onClick={() => openWhatsApp(last.waMeLink!)}>
              <ExternalLink className="size-3.5" aria-hidden /> Buka WhatsApp
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => void copyWithToast(last.text)}>
            <Copy className="size-3.5" aria-hidden /> Salin
          </Button>
        </div>
      )}
      <label htmlFor={`balasan-${id}`} className="block text-sm font-medium text-ink">
        Isi balasan
      </label>
      <div className="flex items-end gap-2">
        <Textarea
          id={`balasan-${id}`}
          rows={2}
          className="min-h-[2.75rem] min-w-0 flex-1"
          maxLength={2000}
          placeholder="Tulis balasan…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button disabled={!text.trim()} loading={send.isPending} onClick={() => send.mutate(undefined)}>
          <Send className="size-4" aria-hidden /> Balas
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
    <Button size="icon" variant="ghost" loading={busy} onClick={() => void download()} aria-label="Unduh percakapan" title="Unduh percakapan (tercatat di audit log)">
      <Download className="size-4" aria-hidden />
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
            <Button variant="outline" loading={save.isPending && save.variables === null} onClick={() => save.mutate(null)}>
              Lepas tautan
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!customerId} loading={save.isPending && save.variables !== null} onClick={() => save.mutate(customerId)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {detail.candidates.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-ink">Pelanggan dengan nomor ini</p>
            <div className="flex flex-wrap gap-2">
              {detail.candidates.map((x) => (
                <Button
                  key={x.id}
                  size="sm"
                  variant={customerId === x.id ? "primary" : "outline"}
                  aria-pressed={customerId === x.id}
                  onClick={() => {
                    setCustomerId(x.id);
                    setLabel(`${x.code} · ${x.name}`);
                  }}
                >
                  {x.code} · {x.name}
                </Button>
              ))}
            </div>
          </div>
        )}
        <Field label="Pelanggan">
          {(id) => (
            <CustomerPicker
              id={id}
              value={customerId}
              label={label}
              onChange={(cid, l) => {
                setCustomerId(cid);
                setLabel(l);
              }}
            />
          )}
        </Field>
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
      </div>
    </Dialog>
  );
}
