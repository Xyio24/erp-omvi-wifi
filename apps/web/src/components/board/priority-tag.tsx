/**
 * Tag prioritas WO dan tiket. Prioritas adalah tingkat urgensi nyata, jadi memakai keluarga status
 * (glyph + teks): mendesak = bahaya, tinggi = peringatan, rendah/normal = netral. Prioritas normal tidak
 * ditampilkan di kartu dan daftar supaya yang penting menonjol (tampilkan dengan `always` di halaman detail).
 * Label dari @omvi/core (pemanggil mengoper teksnya), peta keluarga di sini.
 * TODO(7b Finalize): pindahkan PRIORITY_FAMILY ke lib/status.ts (dibekukan selama 7b; lihat wiringNotes).
 */
import type { StatusMeta } from "../../lib/status";
import { StatusTag } from "../ui";

export type Priority = "low" | "normal" | "high" | "urgent";

const PRIORITY_FAMILY: Record<Priority, StatusMeta["family"]> = {
  low: "neutral",
  normal: "neutral",
  high: "warning",
  urgent: "danger",
};

export function priorityMeta(priority: Priority, label: string): StatusMeta {
  return { label, family: PRIORITY_FAMILY[priority] };
}

export function PriorityTag({ priority, label, always, size }: { priority: Priority; label: string; always?: boolean; size?: "sm" | "md" }) {
  if (priority === "normal" && !always) return null;
  return <StatusTag meta={priorityMeta(priority, `Prioritas ${label.toLowerCase()}`)} size={size} />;
}
