/** Lencana pesan belum dibaca untuk menu samping (berdiri sendiri supaya tidak mengimpor app-shell). */
import { useQuery } from "@tanstack/react-query";
import { inboxUnreadQuery } from "./shared";

/** Tersembunyi bila 0 atau pengguna tidak berhak (API menjawab 403). */
export function InboxNavBadge() {
  const q = useQuery(inboxUnreadQuery);
  if (!q.data?.messages) return null;
  return (
    <span className="ml-auto rounded-full bg-emerald-400 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-950" title={`${q.data.messages} pesan belum dibaca`}>
      {q.data.messages > 99 ? "99+" : q.data.messages}
    </span>
  );
}
