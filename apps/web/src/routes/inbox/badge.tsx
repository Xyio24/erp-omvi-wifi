/** Lencana pesan belum dibaca untuk menu samping (berdiri sendiri supaya tidak mengimpor app-shell). */
import { useQuery } from "@tanstack/react-query";
import { CountBadge } from "../../components/ui";
import { inboxUnreadQuery } from "./shared";

/**
 * Tersembunyi bila 0 atau pengguna tidak berhak (API menjawab 403). `descriptionId`: rincian untuk
 * aria-describedby tautan menu, supaya nama tautan tetap "Inbox WhatsApp N".
 */
export function InboxNavBadge({ descriptionId }: { descriptionId?: string } = {}) {
  const q = useQuery(inboxUnreadQuery);
  const count = q.data?.messages ?? 0;
  const hidden = descriptionId ? (
    <span id={descriptionId} hidden>
      {count ? `${count} pesan belum dibaca` : ""}
    </span>
  ) : null;
  if (!count) return hidden;
  return (
    <>
      <CountBadge count={count} />
      {hidden}
    </>
  );
}
