/**
 * Menu "Pesan WhatsApp": log antrean (otomatis via WAHA & manual), tulis pesan dari template
 * (Salin / Buka WhatsApp / Antrekan via WAHA), dan kelola grup tujuan (grup teknisi, grup NOC).
 * Pengiriman otomatis dilakukan worker; halaman ini hanya membaca & mengubah status antrean.
 *
 * Tata letak halaman daftar (rencana 6): h1 ringkas dengan satu tombol terisi ("Tulis pesan"), tab ARIA
 * (Log pesan / Grup tujuan), bilah filter kaca, lalu daftar pesan sebagai titik fokus. Status pesan memakai satu
 * peta (OUTBOX_STATUS di lib/status.ts) yang juga dipakai Kotak Masuk.
 */
import { ACK_LABELS, outboxActionAllowed } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Ban, CheckCheck, Copy, ExternalLink, Eye, MessageCircle, Pencil, Plus, RotateCw, Send, Trash2, UsersRound } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  Input,
  LoadingBlock,
  LoadingState,
  PageHeader,
  Pagination,
  SegmentedControl,
  Select,
  Spinner,
  StatusGlyph,
  StatusTag,
  TabPanel,
  Tabs,
} from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { WhatsAppBubble } from "../components/whatsapp-text";
import { WhatsappStatusStrip } from "../components/whatsapp-status-card";
import { api, errorMessage } from "../lib/api";
import { copyWithToast, openWhatsApp } from "../lib/clipboard";
import { meQuery, messagesQuery, templatesQuery, templateVariablesQuery, useApiMutation, waTargetsQuery } from "../lib/queries";
import { OUTBOX_STATUS, resolveStatus } from "../lib/status";
import type {
  EnqueueResult,
  MessagePreview,
  MessageRecipient,
  MessageTemplate,
  OutboxMessage,
  OutboxStatus,
  RecipientCustomer,
  StaffRole,
  WaTarget,
  WahaGroup,
} from "../lib/types";
import { cn, formatNumber } from "../lib/utils";

const SENDER_ROLES: StaffRole[] = ["owner", "super_admin", "admin", "kasir", "noc"];
const TARGET_MANAGER_ROLES: StaffRole[] = ["owner", "super_admin", "admin", "noc"];
const PAGE_SIZE = 25;
const INVALIDATE = [["messages"], ["whatsapp"]];

/** Urutan filter status (yang perlu tindakan lebih dulu). */
const STATUS_ORDER: OutboxStatus[] = ["failed", "held", "manual_pending", "queued", "sending", "sent", "manual_done", "cancelled"];

const dateTimeFmt = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
function formatDateTime(iso: string | null | undefined): string {
  return iso ? dateTimeFmt.format(new Date(iso)) : "–";
}

function chatKind(chatId: string): string {
  if (chatId.endsWith("@g.us")) return "grup";
  return chatId.replace(/@c\.us$/, "");
}

const statusLabel = (s: OutboxStatus) => resolveStatus(OUTBOX_STATUS, s).label;

function StatusBadge({ m }: { m: OutboxMessage }) {
  return <StatusTag map={OUTBOX_STATUS} value={m.status} />;
}

/** Catatan di dalam detail (alasan ditahan, galat terakhir): tint plus glyph, bukan warna saja. */
function Notice({ tone, children }: { tone: "warning" | "danger"; children: ReactNode }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-control px-3 py-2 text-sm", tone === "warning" ? "bg-warning-tint text-warning-strong" : "bg-danger-tint text-danger-strong")}>
      <StatusGlyph shape={tone === "warning" ? "triangle" : "square"} className="mt-1" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

// ---------------------------------------------------------------------------
// Aksi pesan (dipakai daftar & detail)
// ---------------------------------------------------------------------------
function useMessageActions() {
  const { confirm } = useConfirm();
  const retry = useApiMutation({
    fn: (id: string) => api<OutboxMessage>(`/messages/${id}/retry`, { method: "POST" }),
    invalidate: INVALIDATE,
    success: (m) => (m.status === "held" ? `Diantrekan ulang, tapi ditahan: ${m.holdReason ?? ""}` : "Pesan diantrekan ulang"),
  });
  const cancel = useApiMutation({
    fn: (id: string) => api<OutboxMessage>(`/messages/${id}/cancel`, { method: "POST" }),
    invalidate: INVALIDATE,
    success: "Pesan dibatalkan",
  });
  const markSent = useApiMutation({
    fn: (id: string) => api<OutboxMessage>(`/messages/${id}/mark-sent`, { method: "POST" }),
    invalidate: INVALIDATE,
    success: "Ditandai terkirim",
  });
  return {
    retry: async (m: OutboxMessage) => {
      const uncertain = (m.lastError ?? "").includes("tidak pasti");
      if (uncertain && !(await confirm({ title: "Tetap kirim ulang?", message: "Pesan ini mungkin sudah terkirim. Periksa WhatsApp dulu.", confirmLabel: "Kirim ulang" }))) return;
      retry.mutate(m.id);
    },
    cancel: async (m: OutboxMessage) => {
      if (await confirm({ title: "Batalkan pesan ini?", message: "Pesan tidak akan dikirim.", confirmLabel: "Batalkan pesan", destructive: true })) cancel.mutate(m.id);
    },
    markSent: (m: OutboxMessage) => markSent.mutate(m.id),
    pending: retry.isPending || cancel.isPending || markSent.isPending,
  };
}

function MessageActions({ m, actions, compact }: { m: OutboxMessage; actions: ReturnType<typeof useMessageActions>; compact?: boolean }) {
  const manualFlow = m.status === "manual_pending" || m.status === "failed" || m.status === "held";
  return (
    <>
      {m.waMeLink && manualFlow && (
        // ExternalLink: tombol membuka aplikasi/tab WhatsApp di luar ERP
        <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)} title="Buka chat di WhatsApp">
          <ExternalLink className="size-3.5" aria-hidden /> {compact ? "WA" : "Buka WhatsApp"}
        </Button>
      )}
      {!compact && (
        <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)}>
          <Copy className="size-3.5" aria-hidden /> Salin
        </Button>
      )}
      {outboxActionAllowed("markSent", m) && (m.status === "manual_pending" || !compact) && (
        <Button size="sm" variant="outline" disabled={actions.pending} onClick={() => actions.markSent(m)} title="Sudah dikirim manual">
          <CheckCheck className="size-3.5" aria-hidden /> {compact ? "Terkirim" : "Tandai terkirim"}
        </Button>
      )}
      {outboxActionAllowed("retry", m) && (
        <Button size="sm" variant="outline" disabled={actions.pending} onClick={() => actions.retry(m)}>
          <RotateCw className="size-3.5" aria-hidden /> Coba ulang
        </Button>
      )}
      {outboxActionAllowed("cancel", m) && !compact && (
        <Button size="sm" variant="ghost" className="text-danger-strong" disabled={actions.pending} onClick={() => actions.cancel(m)}>
          <Ban className="size-3.5" aria-hidden /> Batalkan
        </Button>
      )}
    </>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2 py-1.5 text-sm max-sm:grid-cols-1 max-sm:gap-0.5">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="break-words text-ink">{children}</dd>
    </div>
  );
}

function MessageDetailDialog({ m, templateName, onClose }: { m: OutboxMessage; templateName?: string; onClose: () => void }) {
  const actions = useMessageActions();
  return (
    <Dialog open onClose={onClose} wide title={m.toLabel ?? chatKind(m.toChatId)} description={templateName ?? m.templateKey ?? "Pesan"}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge m={m} />
          <Badge tone="slate">{m.channel === "waha" ? "Otomatis (WAHA)" : "Manual"}</Badge>
          {m.ack !== null && <StatusTag meta={{ label: ACK_LABELS[m.ack] ?? `ack ${m.ack}`, family: m.ack < 0 ? "danger" : "success" }} />}
        </div>
        {m.holdReason && <Notice tone="warning">{m.holdReason}</Notice>}
        {m.lastError && <Notice tone="danger">{m.lastError}</Notice>}
        <WhatsAppBubble text={m.body} />
        <dl className="divide-y divide-outline">
          <DetailRow label="Chat ID">
            <span className="font-mono text-xs">{m.toChatId}</span>
          </DetailRow>
          <DetailRow label="Dibuat">
            {formatDateTime(m.createdAt)}
            {m.createdByName ? ` oleh ${m.createdByName}` : ""}
          </DetailRow>
          {m.channel === "waha" && (
            <>
              <DetailRow label="Jadwal kirim">{formatDateTime(m.scheduledAt)}</DetailRow>
              <DetailRow label="Percobaan">
                {m.attempts}× {m.attemptedAt ? `(terakhir ${formatDateTime(m.attemptedAt)})` : ""}
              </DetailRow>
            </>
          )}
          <DetailRow label="Terkirim">{formatDateTime(m.sentAt)}</DetailRow>
          {m.ackAt && <DetailRow label="Status baca">{`${ACK_LABELS[m.ack ?? 0] ?? ""} · ${formatDateTime(m.ackAt)}`}</DetailRow>}
          {m.refType && <DetailRow label="Rujukan">{m.refType}</DetailRow>}
        </dl>
        <div className="flex flex-wrap justify-end gap-2 border-t border-outline pt-3">
          <MessageActions m={m} actions={actions} />
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Log pesan
// ---------------------------------------------------------------------------
function MessageLog() {
  const [status, setStatus] = useState<OutboxStatus | undefined>();
  const [templateKey, setTemplateKey] = useState("");
  const [target, setTarget] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);
  const q = useDeferredValue(search.trim());

  useEffect(() => setPage(1), [status, templateKey, target, q]);

  const list = useQuery({
    ...messagesQuery({
      status,
      templateKey: templateKey || undefined,
      target: target || undefined,
      q: q || undefined,
      page,
      pageSize: PAGE_SIZE,
    }),
    placeholderData: keepPreviousData,
  });
  const templates = useQuery(templatesQuery);
  const targets = useQuery(waTargetsQuery);
  const actions = useMessageActions();
  const templateNames = useMemo(() => new Map((templates.data ?? []).map((t) => [t.key, t.name])), [templates.data]);

  const counts = list.data?.counts;
  const allCount = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined;
  const detail = list.data?.items.find((m) => m.id === detailId);
  const activeCount = [status, templateKey, target, q].filter(Boolean).length;
  const clear = () => {
    setStatus(undefined);
    setTemplateKey("");
    setTarget("");
    setSearch("");
  };
  const withCount = (label: string, n: number | undefined) => (n === undefined ? label : `${label} (${formatNumber(n)})`);

  return (
    <div className="space-y-4">
      <FilterBar
        search={{ label: "Cari pesan", value: search, onChange: setSearch, placeholder: "Cari tujuan, nomor, atau isi pesan…" }}
        chips={[
          { key: "semua", label: withCount("Semua", allCount), pressed: !status, onToggle: () => setStatus(undefined) },
          ...STATUS_ORDER.map((s) => ({
            key: s,
            label: withCount(statusLabel(s), counts?.[s]),
            pressed: status === s,
            onToggle: () => setStatus((cur) => (cur === s ? undefined : s)),
          })),
        ]}
        filters={
          <>
            <Field label="Template" className="w-full sm:w-52">
              {(id) => (
                <Select id={id} controlSize="sm" value={templateKey} disabled={templates.isError} onChange={(e) => setTemplateKey(e.target.value)}>
                  <option value="">{templates.isError ? "Daftar template gagal dimuat" : "Semua template"}</option>
                  {(templates.data ?? []).map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Grup tujuan" className="w-full sm:w-48">
              {(id) => (
                <Select id={id} controlSize="sm" value={target} disabled={targets.isError} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">{targets.isError ? "Daftar grup gagal dimuat" : "Semua tujuan"}</option>
                  {(targets.data ?? []).map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </>
        }
        activeCount={activeCount}
        resultCount={list.data ? `${formatNumber(list.data.total)} pesan` : undefined}
        onClear={clear}
      />

      {list.isPending ? (
        <LoadingState rows={5} />
      ) : list.isError && !list.data ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        activeCount > 0 ? (
          <FilteredEmptyState onClearFilter={clear} />
        ) : (
          <EmptyState icon={<MessageCircle className="size-8" />} title="Belum ada pesan">
            Pesan yang dikirim dari menu ini atau modul lain akan tercatat di sini.
          </EmptyState>
        )
      ) : (
        <>
          {list.isError && <ErrorState title="Daftar terbaru gagal dimuat" message="Yang tampil hasil sebelumnya." onRetry={() => void list.refetch()} />}
          <Card className={cn("divide-y divide-outline", list.isPlaceholderData && "opacity-60")} aria-busy={list.isPlaceholderData || undefined}>
            {list.data.items.map((m) => (
              <div key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
                <button type="button" className="min-w-0 flex-1 rounded-chip text-left" onClick={() => setDetailId(m.id)}>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusBadge m={m} />
                    <span className="font-medium text-ink">{m.toLabel ?? chatKind(m.toChatId)}</span>
                    <span className="text-xs text-ink-muted">{chatKind(m.toChatId)}</span>
                    {m.channel === "waha" && m.attempts > 0 && <span className="text-xs text-ink-muted">· {m.attempts}× dicoba</span>}
                    {m.ack !== null && m.ack >= 2 && <span className="text-xs text-success">· {ACK_LABELS[m.ack]}</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-ink">
                    <span className="text-ink-muted">{(m.templateKey && templateNames.get(m.templateKey)) ?? m.templateKey ?? "Pesan"} · </span>
                    {m.body.replace(/\s+/g, " ")}
                  </span>
                  {m.holdReason && <span className="mt-0.5 block text-xs text-warning-ink">{m.holdReason}</span>}
                  {m.lastError && m.status !== "sent" && <span className="mt-0.5 block text-xs text-danger">{m.lastError}</span>}
                </button>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-col sm:items-end">
                  <span className="text-xs text-ink-muted tabular-nums" title={`Dibuat ${formatDateTime(m.createdAt)}`}>
                    {formatDateTime(m.sentAt ?? m.createdAt)}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <MessageActions m={m} actions={actions} compact />
                    <Button size="icon" variant="ghost" onClick={() => setDetailId(m.id)} aria-label="Detail pesan" title="Detail">
                      <Eye className="size-4" aria-hidden />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </Card>
          <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPageChange={setPage} />
        </>
      )}

      {detail && <MessageDetailDialog m={detail} templateName={detail.templateKey ? templateNames.get(detail.templateKey) : undefined} onClose={() => setDetailId(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tulis pesan
// ---------------------------------------------------------------------------
type RecipientType = MessageRecipient["type"];
const COMPANY_VARIABLES = ["nama_perusahaan", "info_rekening"];
const AUTO_VARIABLES: Record<RecipientType, string[]> = {
  customer: ["nama", "id_pelanggan", "alamat", "no_wa"],
  phone: ["no_wa"],
  group: [],
};
const RECIPIENT_LABEL: Record<RecipientType, string> = { customer: "Pelanggan", phone: "Nomor lain", group: "Grup" };

function CustomerPicker({ value, onChange }: { value: RecipientCustomer | null; onChange: (c: RecipientCustomer | null) => void }) {
  const [term, setTerm] = useState("");
  const q = useDeferredValue(term.trim());
  const results = useQuery({
    queryKey: ["messages", "recipients", q],
    queryFn: ({ signal }) => api<RecipientCustomer[]>(`/messages/recipients?q=${encodeURIComponent(q)}`, { signal }),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-control bg-surface-raised px-3 py-2">
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium text-ink">
            {value.name} <span className="font-mono text-xs text-ink-muted">{value.code}</span>
          </p>
          <p className="truncate text-xs text-ink-muted">{value.phone ?? "tanpa nomor"}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
          Ganti
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Field label="Cari pelanggan">
        {(id) => <Input id={id} placeholder="Nama, ID pelanggan, atau nomor…" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus />}
      </Field>
      {q.length >= 2 && (
        <div className="max-h-56 overflow-y-auto rounded-control border border-outline">
          {results.isPending ? (
            <LoadingState label="Mencari…" className="py-3" />
          ) : results.isError ? (
            <ErrorState title="Pencarian gagal" error={results.error} onRetry={() => void results.refetch()} className="rounded-none" />
          ) : results.data.length === 0 ? (
            <p className="px-3 py-2 text-sm text-ink-muted">Pelanggan tidak ditemukan</p>
          ) : (
            results.data.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={!c.hasValidPhone}
                onClick={() => onChange(c)}
                className="flex min-h-11 w-full items-center justify-between gap-3 border-b border-outline px-3 py-2 text-left text-sm text-ink last:border-0 not-disabled:hover:bg-surface-raised disabled:opacity-50"
              >
                <span className="min-w-0 truncate">
                  {c.name} <span className="font-mono text-xs text-ink-muted">{c.code}</span>
                </span>
                <span className="shrink-0 text-xs text-ink-muted">{c.hasValidPhone ? c.phone : "nomor tidak valid"}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ComposeDialog({ onClose }: { onClose: () => void }) {
  const templates = useQuery(templatesQuery);
  const variablesMeta = useQuery(templateVariablesQuery);
  const targets = useQuery(waTargetsQuery);

  const [templateKey, setTemplateKey] = useState("");
  const [type, setType] = useState<RecipientType>("customer");
  const [customer, setCustomer] = useState<RecipientCustomer | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneName, setPhoneName] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [result, setResult] = useState<EnqueueResult | null>(null);

  const active = useMemo(() => (templates.data ?? []).filter((t) => t.active), [templates.data]);
  const template: MessageTemplate | undefined = active.find((t) => t.key === templateKey);

  function chooseTemplate(key: string) {
    const t = active.find((x) => x.key === key);
    setTemplateKey(key);
    if (!t) return;
    // Nilai variabel yang sama dipertahankan saat berganti template
    setVariables((v) => Object.fromEntries(Object.entries(v).filter(([k]) => t.usedVariables.includes(k))));
    if (t.audience === "customer") setType((cur) => (cur === "group" ? "customer" : cur));
    else {
      setType("group");
      if ((targets.data ?? []).some((g) => g.key === t.audience)) setTargetKey(t.audience);
    }
  }

  const recipient: MessageRecipient | null =
    type === "customer"
      ? customer
        ? { type, customerId: customer.id }
        : null
      : type === "phone"
        ? phone.replace(/\D/g, "").length >= 9
          ? { type, phone: phone.trim(), name: phoneName.trim() || null }
          : null
        : targetKey
          ? { type, targetKey }
          : null;

  const deferredVars = useDeferredValue(variables);
  const previewInput = template && recipient ? { templateKey: template.key, to: recipient, variables: deferredVars } : null;
  const preview = useQuery({
    queryKey: ["messages", "preview", previewInput],
    queryFn: ({ signal }) => api<MessagePreview>("/messages/preview", { method: "POST", body: previewInput, signal }),
    enabled: previewInput !== null && !result,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const p = previewInput ? preview.data : undefined;
  const upToDate = Boolean(p) && !preview.isFetching && !preview.isPlaceholderData && deferredVars === variables;
  const ready = upToDate && p!.missing.length === 0;

  const auto = new Set([...COMPANY_VARIABLES, ...AUTO_VARIABLES[type], ...(type === "phone" && phoneName.trim() ? ["nama"] : [])]);
  const fields = template
    ? [...new Set([...template.usedVariables.filter((v) => !auto.has(v)), ...(p?.missing ?? []), ...Object.keys(variables)])].filter((v) =>
        template.usedVariables.includes(v),
      )
    : [];
  const varLabel = new Map((variablesMeta.data ?? []).map((v) => [v.key, v]));

  const send = useApiMutation({
    fn: (mode: "auto" | "manual") =>
      api<EnqueueResult>("/messages", { method: "POST", body: { templateKey: template!.key, to: recipient, variables, mode } }),
    invalidate: INVALIDATE,
    onSuccess: setResult,
  });

  async function sendManual(action: "copy" | "open") {
    if (!p) return;
    // Disalin / dibuka langsung dari klik (sebelum request) supaya tidak diblokir browser.
    if (action === "copy") await copyWithToast(p.text);
    else if (p.waMeLink) openWhatsApp(p.waMeLink);
    send.mutate("manual");
  }

  const canAuto = template && template.sendMode !== "manual";
  const canManual = template && template.sendMode !== "auto";
  const markSent = useApiMutation({
    fn: (id: string) => api("/messages/" + id + "/mark-sent", { method: "POST" }),
    invalidate: INVALIDATE,
    success: "Ditandai terkirim",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title="Tulis pesan WhatsApp"
      description="Pilih template dan tujuan, periksa pratinjau, lalu kirim manual atau antrekan via WAHA."
      footer={
        result ? (
          <>
            <Button variant="outline" onClick={() => setResult(null)}>
              Tulis pesan lain
            </Button>
            {result.message.status === "manual_pending" && (
              <Button loading={markSent.isPending} onClick={() => markSent.mutate(result.message.id)}>
                <CheckCheck className="size-4" aria-hidden /> Tandai terkirim
              </Button>
            )}
            <Button variant={result.message.status === "manual_pending" ? "ghost" : "primary"} onClick={onClose}>
              Selesai
            </Button>
          </>
        ) : (
          <>
            {canManual && (
              <>
                <Button variant="outline" disabled={!ready || send.isPending} onClick={() => void sendManual("copy")}>
                  <Copy className="size-4" aria-hidden /> Salin
                </Button>
                <Button
                  variant="outline"
                  disabled={!ready || send.isPending || !p?.waMeLink}
                  title={type === "group" ? "Grup tidak bisa dibuka lewat wa.me: salin lalu tempel di grup" : undefined}
                  onClick={() => void sendManual("open")}
                >
                  <ExternalLink className="size-4" aria-hidden /> Buka WhatsApp
                </Button>
              </>
            )}
            {canAuto && (
              <Button disabled={!ready} loading={send.isPending && send.variables === "auto"} onClick={() => send.mutate("auto")}>
                <Send className="size-4" aria-hidden /> Antrekan via WAHA
              </Button>
            )}
          </>
        )
      }
    >
      {result ? (
        <ComposeResult result={result} />
      ) : templates.isPending ? (
        <LoadingBlock />
      ) : templates.isError ? (
        <ErrorBlock error={templates.error} onRetry={() => void templates.refetch()} />
      ) : (
        <div className="space-y-4">
          <Field label="Template">
            {(id) => (
              <Select id={id} value={templateKey} onChange={(e) => chooseTemplate(e.target.value)}>
                <option value="">Pilih template</option>
                {active.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {template && (
            <>
              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">Tujuan</p>
                {/* Pilihan tunggal tanpa panel tab: tombol aria-pressed, bukan role=tab */}
                <SegmentedControl
                  label="Jenis tujuan"
                  size="sm"
                  options={(Object.keys(RECIPIENT_LABEL) as RecipientType[]).map((t) => ({ value: t, label: RECIPIENT_LABEL[t] }))}
                  value={type}
                  onChange={setType}
                />
                {type === "customer" && <CustomerPicker value={customer} onChange={setCustomer} />}
                {type === "phone" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Nomor WhatsApp">
                      {(id) => <Input id={id} placeholder="08… / 62…" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
                    </Field>
                    <Field label="Nama penerima (opsional)">{(id) => <Input id={id} value={phoneName} onChange={(e) => setPhoneName(e.target.value)} />}</Field>
                  </div>
                )}
                {type === "group" && (
                  <Field label="Grup tujuan">
                    {(id) => (
                      <Select id={id} value={targetKey} disabled={targets.isError} onChange={(e) => setTargetKey(e.target.value)}>
                        <option value="">{targets.isError ? "Daftar grup gagal dimuat" : "Pilih grup"}</option>
                        {(targets.data ?? [])
                          .filter((g) => g.active)
                          .map((g) => (
                            <option key={g.key} value={g.key} disabled={!g.chatId}>
                              {g.name}
                              {g.chatId ? "" : " (chat ID belum diatur)"}
                            </option>
                          ))}
                      </Select>
                    )}
                  </Field>
                )}
              </div>

              {fields.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {fields.map((key) => {
                    const meta = varLabel.get(key);
                    const missing = upToDate && p?.missing.includes(key);
                    return (
                      <Field key={key} label={meta?.label ?? key} error={missing ? "Wajib diisi" : undefined}>
                        {(id, describedBy) => (
                          <Input
                            id={id}
                            value={variables[key] ?? ""}
                            placeholder={meta?.example}
                            aria-invalid={missing || undefined}
                            aria-describedby={describedBy}
                            onChange={(e) => setVariables((v) => ({ ...v, [key]: e.target.value }))}
                          />
                        )}
                      </Field>
                    );
                  })}
                </div>
              )}

              <section aria-labelledby="pratinjau-pesan">
                <h3 id="pratinjau-pesan" className="mb-1.5 flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                  Pratinjau {p && <span className="font-normal text-ink-muted">untuk {p.recipient.label}</span>}
                  {preview.isFetching && p && <Spinner className="size-3.5" label="Memperbarui pratinjau" />}
                </h3>
                {!recipient ? (
                  <p className="rounded-control border border-dashed border-outline-strong px-3 py-6 text-center text-sm text-ink-muted">Pilih tujuan untuk melihat pratinjau.</p>
                ) : preview.isError ? (
                  <ErrorState title="Pratinjau gagal dimuat" error={preview.error} onRetry={() => void preview.refetch()} />
                ) : p ? (
                  <>
                    <WhatsAppBubble text={p.text} />
                    {p.missing.length > 0 && (
                      <p className="mt-2 flex items-start gap-1.5 text-xs text-warning-ink">
                        <StatusGlyph shape="triangle" className="mt-[3px]" /> Isi dulu variabel yang disorot: {p.missing.map((m) => `{{${m}}}`).join(", ")}
                      </p>
                    )}
                  </>
                ) : (
                  <LoadingState label="Menyiapkan pratinjau…" className="py-6" />
                )}
              </section>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function ComposeResult({ result }: { result: EnqueueResult }) {
  const m = result.message;
  return (
    <div className="space-y-4">
      {m.status === "manual_pending" ? (
        <div className="rounded-control bg-primary-subtle px-3 py-2 text-sm text-ink">
          Pesan dicatat sebagai <strong>menunggu kirim manual</strong>. Kirim lewat WhatsApp, lalu klik <strong>Tandai terkirim</strong>.
          {!result.waMeLink && " Untuk grup: tempel teks yang sudah disalin di grup WhatsApp."}
        </div>
      ) : m.status === "held" ? (
        <Notice tone="warning">
          Pesan masuk antrean tapi <strong>ditahan</strong>: {m.holdReason}. Pesan dikirim otomatis begitu kendalanya beres.
        </Notice>
      ) : (
        <p className="flex items-start gap-2 rounded-control bg-success-tint px-3 py-2 text-sm text-success">
          <StatusGlyph shape="dot" className="mt-1" /> Pesan masuk antrean WAHA dan akan dikirim worker dengan jeda acak.
        </p>
      )}
      {!result.created && <p className="text-sm text-ink-muted">Pesan yang sama sudah pernah dibuat; pesan lama ditampilkan.</p>}
      <p className="text-sm text-ink">
        Ke <strong>{m.toLabel}</strong>
      </p>
      <WhatsAppBubble text={result.text} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copyWithToast(result.text)}>
          <Copy className="size-3.5" aria-hidden /> Salin lagi
        </Button>
        {result.waMeLink && (
          <Button size="sm" variant="outline" onClick={() => openWhatsApp(result.waMeLink!)}>
            <ExternalLink className="size-3.5" aria-hidden /> Buka WhatsApp
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grup tujuan
// ---------------------------------------------------------------------------
function TargetDialog({ target, onClose }: { target: WaTarget | null; onClose: () => void }) {
  const [form, setForm] = useState({
    key: target?.key ?? "",
    name: target?.name ?? "",
    chatId: target?.chatId ?? "",
    active: target?.active ?? true,
  });
  const [picking, setPicking] = useState(false);
  const groups = useQuery({
    queryKey: ["whatsapp", "groups"],
    queryFn: () => api<WahaGroup[]>("/whatsapp/groups"),
    enabled: picking,
    retry: false,
    staleTime: 60_000,
  });
  const save = useApiMutation({
    fn: () =>
      target
        ? api<WaTarget>(`/wa-targets/${target.id}`, { method: "PATCH", body: { name: form.name, chatId: form.chatId, active: form.active } })
        : api<WaTarget>("/wa-targets", { method: "POST", body: form }),
    invalidate: [["wa-targets"]],
    success: target ? "Grup tujuan disimpan" : "Grup tujuan ditambahkan",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={target ? `Ubah ${target.name}` : "Grup tujuan baru"}
      description="Chat ID grup bisa dipilih dari daftar grup WAHA (nomor WAHA harus sudah bergabung di grup)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name.trim() || (!target && !form.key)} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!target && (
          <Field label="Kunci" hint="Huruf kecil, angka, garis bawah. Dipakai modul lain, tidak bisa diubah. Contoh: grup_sales">
            {(id) => (
              <Input
                id={id}
                className="font-mono"
                value={form.key}
                onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })}
              />
            )}
          </Field>
        )}
        <Field label="Nama">{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Chat ID" hint="Grup: 1203…@g.us. Bisa juga nomor pribadi (08… / 62…). Kosongkan bila belum ada.">
          {(id) => (
            <div className="flex gap-2">
              <Input id={id} className="min-w-0 font-mono" value={form.chatId} placeholder="120363000000000000@g.us" onChange={(e) => setForm({ ...form, chatId: e.target.value })} />
              <Button variant="outline" onClick={() => setPicking(true)} title="Ambil daftar grup dari WAHA">
                <UsersRound className="size-4" aria-hidden /> Pilih
              </Button>
            </div>
          )}
        </Field>
        {picking && (
          <div className="max-h-56 overflow-y-auto rounded-control border border-outline">
            {groups.isPending ? (
              <LoadingState label="Mengambil grup dari WAHA…" className="py-3" />
            ) : groups.isError ? (
              <ErrorState title="Daftar grup WAHA gagal dimuat" error={groups.error} onRetry={() => void groups.refetch()} className="rounded-none" />
            ) : groups.data.length === 0 ? (
              <p className="px-3 py-2 text-sm text-ink-muted">Nomor WAHA belum bergabung di grup mana pun.</p>
            ) : (
              groups.data.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setForm((f) => ({ ...f, chatId: g.id, name: f.name || g.name }));
                    setPicking(false);
                  }}
                  className="flex min-h-11 w-full items-center justify-between gap-3 border-b border-outline px-3 py-2 text-left text-sm text-ink last:border-0 hover:bg-surface-raised"
                >
                  <span className="truncate">{g.name}</span>
                  <span className="shrink-0 font-mono text-xs text-ink-muted">{g.id}</span>
                </button>
              ))
            )}
          </div>
        )}
        <Checkbox label="Aktif" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
      </div>
    </Dialog>
  );
}

function TargetsPanel({ canManage }: { canManage: boolean }) {
  const targets = useQuery(waTargetsQuery);
  const { confirm } = useConfirm();
  const [editing, setEditing] = useState<WaTarget | "new" | null>(null);
  const remove = useApiMutation({
    fn: (id: string) => api(`/wa-targets/${id}`, { method: "DELETE" }),
    invalidate: [["wa-targets"]],
    success: "Grup tujuan dihapus",
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Grup bawaan dipakai work order (grup teknisi) dan alarm NOC (grup NOC).</p>
        {canManage && (
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus className="size-3.5" aria-hidden /> Grup tujuan
          </Button>
        )}
      </div>
      {targets.isPending ? (
        <LoadingState rows={3} />
      ) : targets.isError ? (
        <ErrorBlock error={targets.error} onRetry={() => void targets.refetch()} />
      ) : targets.data.length === 0 ? (
        <EmptyState icon={<UsersRound className="size-8" />} title="Belum ada grup tujuan" />
      ) : (
        <Card className="divide-y divide-outline">
          {targets.data.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                  {t.name}
                  {t.isBuiltIn && <Badge tone="slate">Bawaan</Badge>}
                  {!t.active && <StatusTag meta={{ label: "Nonaktif", family: "neutral" }} />}
                </p>
                <p className="mt-0.5 font-mono text-xs break-all text-ink-muted">
                  {t.key} ·{" "}
                  {t.chatId ?? (
                    <span className="inline-flex items-center gap-1 font-sans text-warning-ink">
                      <StatusGlyph shape="triangle" /> chat ID belum diatur
                    </span>
                  )}
                </p>
              </div>
              {canManage && (
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => setEditing(t)}>
                    <Pencil className="size-3.5" aria-hidden /> Ubah
                  </Button>
                  {!t.isBuiltIn && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="text-danger-strong"
                      disabled={remove.isPending}
                      onClick={async () => {
                        if (await confirm({ title: `Hapus grup tujuan "${t.name}"?`, confirmLabel: "Hapus grup", destructive: true })) remove.mutate(t.id);
                      }}
                      aria-label={`Hapus ${t.name}`}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </Card>
      )}
      {editing && <TargetDialog target={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------
const TABS = [
  { key: "log", label: "Log pesan" },
  { key: "targets", label: "Grup tujuan" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const TAB_BASE = "pesan";

export function MessagesPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const canSend = roles.some((r) => SENDER_ROLES.includes(r));
  const canManageTargets = roles.some((r) => TARGET_MANAGER_ROLES.includes(r));
  const [tab, setTab] = useState<TabKey>("log");
  const [composing, setComposing] = useState(false);

  // Peran tanpa akses tidak pernah memicu permintaan ke /api/messages (langsung ForbiddenState)
  if (!me.data) {
    return (
      <Page>
        <PageHeader title="Pesan WhatsApp" />
        {me.isError ? <ErrorBlock error={me.error} onRetry={() => void me.refetch()} /> : <LoadingState />}
      </Page>
    );
  }
  if (!canSend) {
    return (
      <Page>
        <PageHeader title="Pesan WhatsApp" />
        <ForbiddenState message="Menu ini untuk Admin, Kasir, dan NOC." />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Pesan WhatsApp"
        description="Antrean otomatis via WAHA, kirim manual lewat wa.me, dan log semua pesan."
        actions={
          <Button onClick={() => setComposing(true)}>
            <Send className="size-4" aria-hidden /> Tulis pesan
          </Button>
        }
      />
      <WhatsappStatusStrip />
      <Tabs items={TABS} value={tab} onChange={setTab} label="Bagian pesan" idBase={TAB_BASE} className="mb-4" />
      <TabPanel idBase={TAB_BASE} tabKey={tab}>
        {tab === "log" ? <MessageLog /> : <TargetsPanel canManage={canManageTargets} />}
      </TabPanel>
      {composing && <ComposeDialog onClose={() => setComposing(false)} />}
    </Page>
  );
}
