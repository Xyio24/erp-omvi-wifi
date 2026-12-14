/**
 * Menu "Pesan WhatsApp": log antrean (otomatis via WAHA & manual), tulis pesan dari template
 * (Salin / Buka WhatsApp / Antrekan via WAHA), dan kelola grup tujuan (grup teknisi, grup NOC).
 * Pengiriman otomatis dilakukan worker; halaman ini hanya membaca & mengubah status antrean.
 */
import { ACK_LABELS, OUTBOX_STATUS_LABELS, outboxActionAllowed } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Ban,
  CheckCheck,
  Copy,
  ExternalLink,
  Eye,
  MessageCircle,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Send,
  Trash2,
  UsersRound,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Page } from "../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Spinner,
} from "../components/ui";
import { WhatsAppBubble } from "../components/whatsapp-text";
import { WhatsappStatusStrip } from "../components/whatsapp-status-card";
import { api, errorMessage } from "../lib/api";
import { meQuery, messagesQuery, templatesQuery, templateVariablesQuery, useApiMutation, waTargetsQuery } from "../lib/queries";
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

type Tone = "slate" | "green" | "red" | "amber" | "blue" | "brand" | "purple";
const STATUS_TONE: Record<OutboxStatus, Tone> = {
  queued: "blue",
  held: "amber",
  sending: "blue",
  sent: "green",
  failed: "red",
  manual_pending: "purple",
  manual_done: "green",
  cancelled: "slate",
};
/** Urutan filter status (yang perlu tindakan lebih dulu). */
const STATUS_ORDER: OutboxStatus[] = ["failed", "held", "manual_pending", "queued", "sending", "sent", "manual_done", "cancelled"];

const dateTimeFmt = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
function formatDateTime(iso: string | null | undefined): string {
  return iso ? dateTimeFmt.format(new Date(iso)) : "–";
}

/** Salin ke clipboard; cadangan execCommand untuk akses lewat http di jaringan lokal. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    return ok;
  }
}

async function copyWithToast(text: string) {
  if (await copyText(text)) toast.success("Teks pesan disalin");
  else toast.error("Gagal menyalin; salin manual dari pratinjau");
}

function openWhatsApp(link: string) {
  window.open(link, "_blank", "noopener,noreferrer");
}

function chatKind(chatId: string): string {
  if (chatId.endsWith("@g.us")) return "grup";
  return chatId.replace(/@c\.us$/, "");
}

function StatusBadge({ m }: { m: OutboxMessage }) {
  return <Badge tone={STATUS_TONE[m.status]}>{OUTBOX_STATUS_LABELS[m.status]}</Badge>;
}

// ---------------------------------------------------------------------------
// Aksi pesan (dipakai daftar & detail)
// ---------------------------------------------------------------------------
function useMessageActions() {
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
    retry: (m: OutboxMessage) => {
      const uncertain = (m.lastError ?? "").includes("tidak pasti");
      if (uncertain && !window.confirm("Pesan ini mungkin sudah terkirim. Periksa WhatsApp dulu. Tetap kirim ulang?")) return;
      retry.mutate(m.id);
    },
    cancel: (m: OutboxMessage) => {
      if (window.confirm("Batalkan pesan ini? Pesan tidak akan dikirim.")) cancel.mutate(m.id);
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
        <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)} title="Buka chat di WhatsApp">
          <ExternalLink className="size-3.5" /> {compact ? "WA" : "Buka WhatsApp"}
        </Button>
      )}
      {!compact && (
        <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)}>
          <Copy className="size-3.5" /> Salin
        </Button>
      )}
      {outboxActionAllowed("markSent", m) && (m.status === "manual_pending" || !compact) && (
        <Button size="sm" variant="outline" disabled={actions.pending} onClick={() => actions.markSent(m)} title="Sudah dikirim manual">
          <CheckCheck className="size-3.5" /> {compact ? "Terkirim" : "Tandai terkirim"}
        </Button>
      )}
      {outboxActionAllowed("retry", m) && (
        <Button size="sm" variant="outline" disabled={actions.pending} onClick={() => actions.retry(m)}>
          <RotateCw className="size-3.5" /> Coba ulang
        </Button>
      )}
      {outboxActionAllowed("cancel", m) && !compact && (
        <Button size="sm" variant="ghost" className="text-red-700 hover:bg-red-50" disabled={actions.pending} onClick={() => actions.cancel(m)}>
          <Ban className="size-3.5" /> Batalkan
        </Button>
      )}
    </>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_minmax(0,1fr)] gap-2 py-1 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-words text-slate-900">{children}</dd>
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
          {m.ack !== null && <Badge tone={m.ack < 0 ? "red" : "green"}>{ACK_LABELS[m.ack] ?? `ack ${m.ack}`}</Badge>}
        </div>
        {m.holdReason && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{m.holdReason}</p>}
        {m.lastError && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{m.lastError}</p>}
        <WhatsAppBubble text={m.body} />
        <dl className="divide-y divide-slate-100">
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
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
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
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const detail = list.data?.items.find((m) => m.id === detailId);

  return (
    <div className="space-y-4">
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        <FilterPill active={!status} onClick={() => setStatus(undefined)} label="Semua" count={allCount} />
        {STATUS_ORDER.map((s) => (
          <FilterPill key={s} active={status === s} onClick={() => setStatus(s)} label={OUTBOX_STATUS_LABELS[s]} count={counts?.[s]} tone={STATUS_TONE[s]} />
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px_180px]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <Input className="pl-8" placeholder="Cari tujuan, nomor, atau isi pesan…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Cari pesan" />
        </div>
        <Select value={templateKey} onChange={(e) => setTemplateKey(e.target.value)} aria-label="Filter template">
          <option value="">Semua template</option>
          {(templates.data ?? []).map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </Select>
        <Select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Filter grup tujuan">
          <option value="">Semua tujuan</option>
          {(targets.data ?? []).map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </Select>
      </div>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<MessageCircle className="size-8" />} title="Belum ada pesan">
          {status || templateKey || target || q ? "Tidak ada pesan yang cocok dengan filter." : "Pesan yang dikirim dari menu ini atau modul lain akan tercatat di sini."}
        </EmptyState>
      ) : (
        <Card className={cn("divide-y divide-slate-100", list.isPlaceholderData && "opacity-60")}>
          {list.data.items.map((m) => (
            <div key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetailId(m.id)}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <StatusBadge m={m} />
                  <span className="font-medium text-slate-900">{m.toLabel ?? chatKind(m.toChatId)}</span>
                  <span className="text-xs text-slate-500">{m.toChatId.endsWith("@g.us") ? "grup" : chatKind(m.toChatId)}</span>
                  {m.channel === "waha" && m.attempts > 0 && <span className="text-xs text-slate-500">· {m.attempts}× dicoba</span>}
                  {m.ack !== null && m.ack >= 2 && <span className="text-xs text-green-700">· {ACK_LABELS[m.ack]}</span>}
                </div>
                <p className="mt-0.5 truncate text-sm text-slate-600">
                  <span className="text-slate-500">{(m.templateKey && templateNames.get(m.templateKey)) ?? m.templateKey ?? "Pesan"} · </span>
                  {m.body.replace(/\s+/g, " ")}
                </p>
                {m.holdReason && <p className="mt-0.5 text-xs text-amber-700">{m.holdReason}</p>}
                {m.lastError && m.status !== "sent" && <p className="mt-0.5 text-xs text-red-700">{m.lastError}</p>}
              </button>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-col sm:items-end">
                <span className="text-xs text-slate-500" title={`Dibuat ${formatDateTime(m.createdAt)}`}>
                  {formatDateTime(m.sentAt ?? m.createdAt)}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <MessageActions m={m} actions={actions} compact />
                  <Button size="sm" variant="ghost" onClick={() => setDetailId(m.id)} aria-label="Detail pesan" title="Detail">
                    <Eye className="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </Card>
      )}

      {list.data && list.data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
          <span>
            {formatNumber((page - 1) * PAGE_SIZE + 1)}–{formatNumber(Math.min(page * PAGE_SIZE, list.data.total))} dari {formatNumber(list.data.total)} pesan
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Sebelumnya
            </Button>
            <span>
              {page}/{totalPages}
            </span>
            <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
              Berikutnya
            </Button>
          </div>
        </div>
      )}

      {detail && <MessageDetailDialog m={detail} templateName={detail.templateKey ? templateNames.get(detail.templateKey) : undefined} onClose={() => setDetailId(null)} />}
    </div>
  );
}

function FilterPill({ active, onClick, label, count, tone }: { active: boolean; onClick: () => void; label: string; count?: number; tone?: Tone }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors",
        active ? "border-brand-700 bg-brand-700 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
      )}
    >
      {label}
      {count !== undefined && (
        <span
          className={cn(
            "rounded-full px-1.5 text-xs",
            active ? "bg-white/20" : count > 0 && (tone === "red" || tone === "amber") ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-600",
          )}
        >
          {formatNumber(count)}
        </span>
      )}
    </button>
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
      <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium text-slate-900">
            {value.name} <span className="font-mono text-xs text-slate-500">{value.code}</span>
          </p>
          <p className="truncate text-xs text-slate-500">{value.phone ?? "tanpa nomor"}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
          Ganti
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
        <Input className="pl-8" placeholder="Nama, ID pelanggan, atau nomor…" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Cari pelanggan" autoFocus />
      </div>
      {q.length >= 2 && (
        <div className="max-h-56 overflow-y-auto rounded-md border border-slate-200">
          {results.isPending ? (
            <div className="flex items-center gap-2 px-3 py-2 text-sm text-slate-500">
              <Spinner className="size-4" /> Mencari…
            </div>
          ) : results.isError ? (
            <p className="px-3 py-2 text-sm text-red-700">{errorMessage(results.error)}</p>
          ) : results.data.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-500">Pelanggan tidak ditemukan</p>
          ) : (
            results.data.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={!c.hasValidPhone}
                onClick={() => onChange(c)}
                className="flex w-full items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="min-w-0 truncate">
                  {c.name} <span className="font-mono text-xs text-slate-500">{c.code}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">{c.hasValidPhone ? c.phone : "nomor tidak valid"}</span>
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
                <CheckCheck className="size-4" /> Tandai terkirim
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
                  <Copy className="size-4" /> Salin
                </Button>
                <Button
                  variant="outline"
                  disabled={!ready || send.isPending || !p?.waMeLink}
                  title={type === "group" ? "Grup tidak bisa dibuka lewat wa.me: salin lalu tempel di grup" : undefined}
                  onClick={() => void sendManual("open")}
                >
                  <ExternalLink className="size-4" /> Buka WhatsApp
                </Button>
              </>
            )}
            {canAuto && (
              <Button disabled={!ready} loading={send.isPending && send.variables === "auto"} onClick={() => send.mutate("auto")}>
                <Send className="size-4" /> Antrekan via WAHA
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
      ) : (
        <div className="space-y-4">
          <Field label="Template">
            {(id) => (
              <Select id={id} value={templateKey} onChange={(e) => chooseTemplate(e.target.value)}>
                <option value="">Pilih template…</option>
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
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-slate-700">Tujuan</p>
                <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5" role="tablist">
                  {(Object.keys(RECIPIENT_LABEL) as RecipientType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={type === t}
                      onClick={() => setType(t)}
                      className={cn("rounded px-3 py-1 text-sm", type === t ? "bg-white font-medium text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900")}
                    >
                      {RECIPIENT_LABEL[t]}
                    </button>
                  ))}
                </div>
                {type === "customer" && <CustomerPicker value={customer} onChange={setCustomer} />}
                {type === "phone" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input placeholder="Nomor WhatsApp (08… / 62…)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Nomor WhatsApp" />
                    <Input placeholder="Nama (opsional)" value={phoneName} onChange={(e) => setPhoneName(e.target.value)} aria-label="Nama penerima" />
                  </div>
                )}
                {type === "group" && (
                  <Select value={targetKey} onChange={(e) => setTargetKey(e.target.value)} aria-label="Grup tujuan">
                    <option value="">Pilih grup…</option>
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
              </div>

              {fields.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {fields.map((key) => {
                    const meta = varLabel.get(key);
                    const missing = upToDate && p?.missing.includes(key);
                    return (
                      <Field key={key} label={meta?.label ?? key} error={missing ? "Wajib diisi" : undefined}>
                        {(id) => (
                          <Input
                            id={id}
                            value={variables[key] ?? ""}
                            placeholder={meta?.example}
                            aria-invalid={missing || undefined}
                            onChange={(e) => setVariables((v) => ({ ...v, [key]: e.target.value }))}
                          />
                        )}
                      </Field>
                    );
                  })}
                </div>
              )}

              <div>
                <p className="mb-1.5 flex items-center gap-2 text-sm font-medium text-slate-700">
                  Pratinjau {p && <span className="font-normal text-slate-500">→ {p.recipient.label}</span>}
                  {preview.isFetching && <Spinner className="size-3.5" />}
                </p>
                {!recipient ? (
                  <p className="rounded-md border border-dashed border-slate-300 px-3 py-6 text-center text-sm text-slate-500">Pilih tujuan untuk melihat pratinjau.</p>
                ) : preview.isError ? (
                  <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{errorMessage(preview.error)}</p>
                ) : p ? (
                  <>
                    <WhatsAppBubble text={p.text} />
                    {p.missing.length > 0 && (
                      <p className="mt-2 text-xs text-amber-700">Isi dulu variabel yang disorot: {p.missing.map((m) => `{{${m}}}`).join(", ")}</p>
                    )}
                  </>
                ) : (
                  <LoadingBlock label="Menyiapkan pratinjau…" />
                )}
              </div>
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
        <div className="rounded-md bg-purple-50 px-3 py-2 text-sm text-purple-900">
          Pesan dicatat sebagai <strong>menunggu kirim manual</strong>. Kirim lewat WhatsApp, lalu klik <strong>Tandai terkirim</strong>.
          {!result.waMeLink && " Untuk grup: tempel teks yang sudah disalin di grup WhatsApp."}
        </div>
      ) : m.status === "held" ? (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Pesan masuk antrean tapi <strong>ditahan</strong>: {m.holdReason}. Pesan dikirim otomatis begitu kendalanya beres.
        </div>
      ) : (
        <div className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-900">Pesan masuk antrean WAHA dan akan dikirim worker dengan jeda acak.</div>
      )}
      {!result.created && <p className="text-sm text-slate-500">Pesan yang sama sudah pernah dibuat; pesan lama ditampilkan.</p>}
      <p className="text-sm text-slate-600">
        Ke <strong>{m.toLabel}</strong>
      </p>
      <WhatsAppBubble text={result.text} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copyWithToast(result.text)}>
          <Copy className="size-3.5" /> Salin lagi
        </Button>
        {result.waMeLink && (
          <Button size="sm" variant="outline" onClick={() => openWhatsApp(result.waMeLink!)}>
            <ExternalLink className="size-3.5" /> Buka WhatsApp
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
              <Input id={id} className="font-mono" value={form.chatId} placeholder="120363000000000000@g.us" onChange={(e) => setForm({ ...form, chatId: e.target.value })} />
              <Button variant="outline" onClick={() => setPicking(true)} title="Ambil daftar grup dari WAHA">
                <UsersRound className="size-4" /> Pilih
              </Button>
            </div>
          )}
        </Field>
        {picking && (
          <div className="max-h-56 overflow-y-auto rounded-md border border-slate-200">
            {groups.isPending ? (
              <div className="flex items-center gap-2 px-3 py-2 text-sm text-slate-500">
                <Spinner className="size-4" /> Mengambil grup dari WAHA…
              </div>
            ) : groups.isError ? (
              <p className="px-3 py-2 text-sm text-red-700">{errorMessage(groups.error)}</p>
            ) : groups.data.length === 0 ? (
              <p className="px-3 py-2 text-sm text-slate-500">Nomor WAHA belum bergabung di grup mana pun.</p>
            ) : (
              groups.data.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setForm((f) => ({ ...f, chatId: g.id, name: f.name || g.name }));
                    setPicking(false);
                  }}
                  className="flex w-full items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-slate-50"
                >
                  <span className="truncate">{g.name}</span>
                  <span className="shrink-0 font-mono text-xs text-slate-500">{g.id}</span>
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
  const [editing, setEditing] = useState<WaTarget | "new" | null>(null);
  const remove = useApiMutation({
    fn: (id: string) => api(`/wa-targets/${id}`, { method: "DELETE" }),
    invalidate: [["wa-targets"]],
    success: "Grup tujuan dihapus",
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">Grup bawaan dipakai work order (grup teknisi) dan alarm NOC (grup NOC).</p>
        {canManage && (
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus className="size-3.5" /> Grup tujuan
          </Button>
        )}
      </div>
      {targets.isPending ? (
        <LoadingBlock />
      ) : targets.isError ? (
        <ErrorBlock error={targets.error} onRetry={() => void targets.refetch()} />
      ) : targets.data.length === 0 ? (
        <EmptyState icon={<UsersRound className="size-8" />} title="Belum ada grup tujuan" />
      ) : (
        <Card className="divide-y divide-slate-100">
          {targets.data.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                  {t.name}
                  {t.isBuiltIn && <Badge tone="brand">bawaan</Badge>}
                  {!t.active && <Badge tone="slate">nonaktif</Badge>}
                </p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {t.key} · {t.chatId ?? <span className="font-sans text-amber-700">chat ID belum diatur</span>}
                </p>
              </div>
              {canManage && (
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => setEditing(t)}>
                    <Pencil className="size-3.5" /> Ubah
                  </Button>
                  {!t.isBuiltIn && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-700 hover:bg-red-50"
                      disabled={remove.isPending}
                      onClick={() => window.confirm(`Hapus grup tujuan "${t.name}"?`) && remove.mutate(t.id)}
                      aria-label={`Hapus ${t.name}`}
                    >
                      <Trash2 className="size-3.5" />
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
export function MessagesPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const canSend = roles.some((r) => SENDER_ROLES.includes(r));
  const canManageTargets = roles.some((r) => TARGET_MANAGER_ROLES.includes(r));
  const [tab, setTab] = useState<"log" | "targets">("log");
  const [composing, setComposing] = useState(false);

  if (me.data && !canSend) {
    return (
      <Page>
        <PageHeader title="Pesan WhatsApp" />
        <EmptyState icon={<MessageCircle className="size-8" />} title="Tidak ada akses">
          Menu ini untuk Admin, Kasir, dan NOC.
        </EmptyState>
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
            <Send className="size-4" /> Tulis pesan
          </Button>
        }
      />
      <WhatsappStatusStrip />
      <div className="mb-4 flex gap-4 border-b border-slate-200" role="tablist">
        {(
          [
            ["log", "Log pesan"],
            ["targets", "Grup tujuan"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={cn(
              "-mb-px border-b-2 px-1 pb-2 text-sm",
              tab === key ? "border-brand-700 font-medium text-brand-800" : "border-transparent text-slate-500 hover:text-slate-800",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "log" ? <MessageLog /> : <TargetsPanel canManage={canManageTargets} />}
      {composing && <ComposeDialog onClose={() => setComposing(false)} />}
    </Page>
  );
}

