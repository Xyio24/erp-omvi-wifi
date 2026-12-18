/**
 * Tag prioritas WO dan tiket. Prioritas adalah tingkat urgensi nyata, jadi memakai keluarga status
 * (glyph + teks): mendesak = bahaya, tinggi = peringatan, rendah/normal = netral. Prioritas normal tidak
 * ditampilkan di kartu dan daftar supaya yang penting menonjol (tampilkan dengan `always` di halaman detail).
 * Label dari @omvi/core (pemanggil mengoper teksnya), peta keluarga PRIORITY_FAMILY di lib/status.ts.
 */
import { PRIORITY_FAMILY, type Priority, type StatusMeta } from "../../lib/status";
import { StatusTag } from "../ui";

export type { Priority };

export function priorityMeta(priority: Priority, label: string): StatusMeta {
  return { label, family: PRIORITY_FAMILY[priority] };
}

export function PriorityTag({ priority, label, always, size }: { priority: Priority; label: string; always?: boolean; size?: "sm" | "md" }) {
  if (priority === "normal" && !always) return null;
  return <StatusTag meta={priorityMeta(priority, `Prioritas ${label.toLowerCase()}`)} size={size} />;
}
