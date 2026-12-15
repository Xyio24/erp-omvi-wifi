/** Tipe & query Kotak Masuk WhatsApp (mengikuti bentuk respons apps/api/src/routes/inbox.ts). */
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api";

export type MatchState = "single" | "ambiguous" | "none" | "manual";

export interface ConversationSummary {
  id: string;
  msisdn: string;
  displayName: string | null;
  matchState: MatchState;
  status: "open" | "done";
  lastMessageAt: string;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  assigneeStaffId: string | null;
  assigneeName: string | null;
  unreadCount: number;
  lastBody: string | null;
  lastHasMedia: boolean | null;
  lastMediaType: string | null;
}

export interface ConversationList {
  items: ConversationSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface InboundItem {
  direction: "in";
  id: string;
  at: string;
  body: string;
  hasMedia: boolean;
  media: { mimetype: string | null; filename: string | null; size: number | null } | null;
  read: boolean;
  autoAction: string | null;
  ticketId: string | null;
}

export interface OutboundItem {
  direction: "out";
  id: string;
  at: string;
  body: string;
  auto: boolean;
  templateKey: string | null;
  status: string;
  channel: string;
  holdReason: string | null;
  waMeLink: string | null;
}

export type ThreadItem = InboundItem | OutboundItem;

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ThreadItem[];
  candidates: { id: string; code: string; name: string }[];
  liveSubscriptions: { id: string; status: string }[];
  canCreateTicket: boolean;
}

export interface ReplyResult {
  message: { id: string; status: string; holdReason: string | null };
  text: string;
  waMeLink: string | null;
  sent: boolean;
}

export interface InboxFilters {
  status: "open" | "done" | "all";
  unread: boolean;
  mine: boolean;
  q: string;
}

export const inboxListQuery = (f: InboxFilters) => {
  const p = new URLSearchParams({ status: f.status, pageSize: "50" });
  if (f.unread) p.set("unread", "1");
  if (f.mine) p.set("mine", "1");
  if (f.q.trim()) p.set("q", f.q.trim());
  return queryOptions({
    queryKey: ["inbox", "list", f],
    queryFn: () => api<ConversationList>(`/inbox/conversations?${p}`),
    refetchInterval: 20_000,
  });
};

export const inboxDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["inbox", "detail", id],
    queryFn: () => api<ConversationDetail>(`/inbox/conversations/${id}`),
    refetchInterval: 15_000,
  });

export const inboxUnreadQuery = queryOptions({
  queryKey: ["inbox", "unread"],
  queryFn: () => api<{ messages: number; conversations: number }>("/inbox/unread-count"),
  refetchInterval: 30_000,
  retry: false,
});

export const MATCH_LABELS: Record<MatchState, string> = {
  single: "Pelanggan dikenali",
  manual: "Ditautkan manual",
  ambiguous: "Nomor dipakai beberapa pelanggan",
  none: "Nomor tidak dikenal",
};

export const AUTO_ACTION_LABELS: Record<string, string> = {
  bill: "Balasan otomatis: tagihan",
  ticket: "Balasan otomatis: tiket gangguan",
  menu: "Balasan otomatis: menu",
  outside_hours: "Balasan otomatis: di luar jam kerja",
  unknown_sender: "Balasan otomatis: nomor tidak dikenal",
  rate_limited: "Balasan otomatis ditahan (batas per jam)",
  error: "Balasan otomatis gagal",
};
