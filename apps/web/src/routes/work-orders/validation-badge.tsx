/** Badge jumlah WO yang menunggu validasi untuk menu samping (berdiri sendiri supaya tidak mengimpor app-shell). */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";

export const pendingValidationCountQuery = queryOptions({
  queryKey: ["work-orders", "pending-validation-count"],
  queryFn: () => api<{ count: number }>("/work-orders/pending-validation/count"),
  refetchInterval: 60_000,
  retry: false,
});

/** Tersembunyi bila 0 atau pengguna tidak berhak (API menjawab 403). */
export function ValidationNavBadge() {
  const q = useQuery(pendingValidationCountQuery);
  if (!q.data?.count) return null;
  return <span className="ml-auto rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950">{q.data.count}</span>;
}
