/**
 * Status Server: peta status (StatusTag) dan satu kalimat putusan di atas halaman. Murni supaya bisa diuji.
 *
 * Putusan menggabungkan backup malam, uji restore, reboot, dan (bila boleh dilihat) antrean job latar menjadi
 * satu label: "Server sehat", "Perlu dicek", "Bermasalah", atau "Belum terpasang". Label ini yang dirujuk
 * checklist cutover ("Status Server: Server sehat").
 */
import type { StatusFamily, StatusMeta } from "../lib/status";
import type { JobStatus, QueueHealth, QueueStatusReport, RebootStatus, SystemStatus } from "../lib/types";

export const VERDICT_LABEL = {
  success: "Server sehat",
  warning: "Perlu dicek",
  danger: "Bermasalah",
  neutral: "Belum terpasang",
} as const;

/** Status job backup/uji restore. */
export function jobStatusMeta(job: JobStatus): StatusMeta {
  if (!job.available || !job.state) return { label: "Belum ada data", family: "neutral" };
  if (job.state === "running") return job.warning === "stuck" ? { label: "Berjalan terlalu lama", family: "danger" } : { label: "Sedang berjalan", family: "info" };
  if (job.state === "failed") return { label: "Gagal", family: "danger" };
  return job.warning === "overdue" ? { label: "Terlambat", family: "warning" } : { label: "Berhasil", family: "success" };
}

const REBOOT_FAMILY: Record<RebootStatus["state"], StatusFamily> = {
  none: "success",
  pending: "warning",
  approved: "info",
  rebooting: "info",
};

export function rebootStatusMeta(reboot: RebootStatus, labels: Record<RebootStatus["state"], string>): StatusMeta {
  if (!reboot.available) return { label: "Pemantau belum terpasang", family: "neutral" };
  return { label: labels[reboot.state], family: REBOOT_FAMILY[reboot.state] };
}

export const QUEUE_HEALTH: Record<QueueHealth, StatusMeta> = {
  ok: { label: "Normal", family: "success" },
  warn: { label: "Perlu dicek", family: "warning" },
  error: { label: "Bermasalah", family: "danger" },
};

export interface SystemVerdict {
  family: keyof typeof VERDICT_LABEL;
  label: string;
  /** Satu kalimat utuh untuk titik fokus halaman. */
  sentence: string;
}

type Issue = { level: "warning" | "danger"; text: string };

function jobIssues(name: string, job: JobStatus, missing: string): Issue[] {
  if (!job.available || !job.state) return [{ level: "warning", text: missing }];
  if (job.state === "failed") return [{ level: "danger", text: `${name} terakhir gagal` }];
  if (job.state === "running" && job.warning === "stuck") return [{ level: "danger", text: `${name} berjalan terlalu lama` }];
  if (job.warning === "overdue") return [{ level: "warning", text: `${name} terlambat` }];
  return [];
}

/**
 * Putusan Status Server. `queues` undefined = peran ini tidak melihat antrean (tidak dihitung);
 * null = antrean masih dimuat atau gagal dimuat (tidak dihitung; halaman menampilkan keadaannya sendiri).
 */
export function systemVerdict(status: SystemStatus, queues?: QueueStatusReport | null): SystemVerdict {
  if (!status.configured) {
    return { family: "neutral", label: VERDICT_LABEL.neutral, sentence: "Status server belum bisa dibaca karena folder status server belum dipasang." };
  }
  const issues: Issue[] = [
    ...jobIssues("backup malam", status.backup, "belum ada hasil backup malam"),
    ...jobIssues("uji restore", status.restoreTest, "belum ada hasil uji restore"),
  ];
  const r = status.reboot;
  if (r.available && r.stale) issues.push({ level: "warning", text: "pemantau reboot tidak memperbarui status lebih dari 30 menit" });
  if (r.available && r.state === "pending") issues.push({ level: "warning", text: "reboot setelah update kernel menunggu persetujuan" });
  if (queues) {
    if (!queues.available) issues.push({ level: "danger", text: "Valkey tidak terjangkau sehingga antrean job tidak terbaca" });
    else {
      const bad = queues.queues.filter((q) => q.health === "error");
      const warn = queues.queues.filter((q) => q.health === "warn");
      if (bad.length) issues.push({ level: "danger", text: `antrean ${bad.map((q) => q.label).join(", ")} bermasalah` });
      if (warn.length) issues.push({ level: "warning", text: `antrean ${warn.map((q) => q.label).join(", ")} perlu dicek` });
    }
  }
  if (issues.length === 0) {
    const parts = ["backup malam dan uji restore terakhir berhasil"];
    parts.push(!r.available || r.state === "none" ? "tidak ada reboot tertunda" : r.state === "rebooting" ? "server sedang reboot terjadwal" : "reboot sudah disetujui");
    if (queues?.available) parts.push("antrean job normal");
    const last = parts.pop()!;
    const list = parts.length === 1 ? `${parts[0]} dan ${last}` : `${parts.join(", ")}, dan ${last}`;
    return { family: "success", label: VERDICT_LABEL.success, sentence: `${list.charAt(0).toUpperCase()}${list.slice(1)}.` };
  }
  const family = issues.some((i) => i.level === "danger") ? "danger" : "warning";
  // Masalah paling berat lebih dulu; satu kalimat, butir dipisah titik koma
  const ordered = [...issues.filter((i) => i.level === "danger"), ...issues.filter((i) => i.level === "warning")].map((i) => i.text);
  const joined = ordered.join("; ");
  return { family, label: VERDICT_LABEL[family], sentence: `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.` };
}
