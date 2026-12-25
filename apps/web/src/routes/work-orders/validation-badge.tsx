/** Badge jumlah WO yang menunggu validasi untuk menu samping (berdiri sendiri supaya tidak mengimpor app-shell). */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CountBadge } from "../../components/ui";
import { api } from "../../lib/api";

export const pendingValidationCountQuery = queryOptions({
  queryKey: ["work-orders", "pending-validation-count"],
  queryFn: () => api<{ count: number }>("/work-orders/pending-validation/count"),
  refetchInterval: 60_000,
  retry: false,
});

/**
 * Tersembunyi bila 0 atau pengguna tidak berhak (API menjawab 403). `descriptionId`: rincian untuk
 * aria-describedby tautan menu, supaya nama tautan tetap "Menunggu Validasi N".
 */
export function ValidationNavBadge({ descriptionId }: { descriptionId?: string } = {}) {
  const q = useQuery(pendingValidationCountQuery);
  const count = q.data?.count ?? 0;
  const hidden = descriptionId ? (
    <span id={descriptionId} hidden>
      {count ? `${count} work order menunggu validasi` : ""}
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
