/** Pengelompokan daftar "Tugas Saya" (murni). */

export interface TaskLike {
  id: string;
  status: string;
  priority: string;
  scheduledDate: string | null;
  code: string;
}

export type TaskGroupKey = "overdue" | "today" | "upcoming" | "unscheduled" | "waiting";

export const TASK_GROUP_LABELS: Record<TaskGroupKey, string> = {
  overdue: "Terlambat",
  today: "Hari ini",
  upcoming: "Mendatang",
  unscheduled: "Belum dijadwalkan",
  waiting: "Menunggu validasi",
};

const GROUP_ORDER: TaskGroupKey[] = ["overdue", "today", "upcoming", "unscheduled", "waiting"];
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function taskGroupOf(t: Pick<TaskLike, "status" | "scheduledDate">, today: string): TaskGroupKey {
  if (t.status === "submitted") return "waiting";
  if (!t.scheduledDate) return "unscheduled";
  if (t.scheduledDate < today) return "overdue";
  if (t.scheduledDate === today) return "today";
  return "upcoming";
}

/**
 * Kelompokkan tugas: Terlambat, Hari ini, Mendatang, Belum dijadwalkan, Menunggu validasi.
 * Di dalam kelompok: prioritas tinggi dulu, lalu tanggal, lalu kode. `statusOf` memungkinkan status efektif
 * (mis. hasil sudah diantrekan offline = menunggu validasi).
 */
export function groupTasks<T extends TaskLike>(tasks: readonly T[], today: string, statusOf: (t: T) => string = (t) => t.status): { key: TaskGroupKey; label: string; items: T[] }[] {
  const buckets = new Map<TaskGroupKey, T[]>();
  for (const t of tasks) {
    const key = taskGroupOf({ status: statusOf(t), scheduledDate: t.scheduledDate }, today);
    buckets.set(key, [...(buckets.get(key) ?? []), t]);
  }
  return GROUP_ORDER.filter((k) => buckets.has(k)).map((key) => ({
    key,
    label: TASK_GROUP_LABELS[key],
    items: buckets.get(key)!.toSorted(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
        (a.scheduledDate ?? "9999").localeCompare(b.scheduledDate ?? "9999") ||
        a.code.localeCompare(b.code),
    ),
  }));
}
