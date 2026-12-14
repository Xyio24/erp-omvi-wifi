/**
 * Query khusus PWA teknisi. networkMode "always": saat offline permintaan tetap dicoba supaya service worker
 * bisa menjawab dari cache (bawaan TanStack Query malah menjeda semua query ketika offline).
 */
import { queryOptions } from "@tanstack/react-query";
import { attachmentsQuery } from "../../lib/attachments";
import { woDetailQuery, woListQuery, woOptionsQuery } from "../../lib/queries";

export const TASK_STATUSES = "assigned,in_progress,submitted";

export const tekTasksQuery = queryOptions({
  ...woListQuery({ mine: "1", status: TASK_STATUSES, pageSize: 100 }),
  networkMode: "always",
  refetchInterval: 60_000,
  staleTime: 15_000,
});

export const tekWoQuery = (woId: string) => queryOptions({ ...woDetailQuery(woId), networkMode: "always", staleTime: 10_000 });

export const tekOptionsQuery = queryOptions({ ...woOptionsQuery, networkMode: "always", staleTime: 10 * 60_000 });

export const tekAttachmentsQuery = (woId: string) => queryOptions({ ...attachmentsQuery("work_order", woId), networkMode: "always" });
