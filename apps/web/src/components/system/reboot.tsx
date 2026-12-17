import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PowerOff } from "lucide-react";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { meQuery, systemStatusQuery, useApiMutation } from "../../lib/queries";
import type { RebootStatus, StaffRole } from "../../lib/types";
import { Button, Dialog, StatusGlyph } from "../ui";

/** Yang melihat status reboot & penanda di bilah atas (sama dengan requireRole API: owner & super admin selalu boleh). */
export function canSeeReboot(roles: readonly StaffRole[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || r === "noc");
}

/** Ringkasan jendela reboot, mis. "02:30 WIB (selama 150 menit)". */
export function windowText(s: Pick<RebootStatus, "windowStart" | "windowMinutes">): string {
  if (!s.windowStart) return "malam ini";
  return `pukul ${s.windowStart} WIB${s.windowMinutes ? ` (jendela ${s.windowMinutes} menit)` : ""}`;
}

export const REBOOT_STATE_LABEL: Record<RebootStatus["state"], string> = {
  none: "Tidak ada reboot tertunda",
  pending: "Menunggu persetujuan NOC",
  approved: "Disetujui, menunggu jendela reboot",
  rebooting: "Sedang reboot",
};

export function ApproveRebootDialog({ status, onClose }: { status: RebootStatus; onClose: () => void }) {
  const approve = useApiMutation({
    fn: () => api("/system/reboot/approve", { method: "POST", body: { requestId: status.requestId } }),
    invalidate: [["system"]],
    success: "Reboot disetujui. Server reboot otomatis pada jendela pemeliharaan.",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Setujui reboot malam ini?"
      description={`Server di-reboot otomatis ${windowText(status)}, setelah backup malam selesai.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" loading={approve.isPending} onClick={() => approve.mutate(undefined)}>
            <PowerOff className="size-4" aria-hidden /> Setujui reboot
          </Button>
        </>
      }
    >
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-muted">
        <li>Semua layanan ERP berhenti beberapa menit selama server restart, lalu menyala sendiri.</li>
        <li>Internet pelanggan tidak melewati server ERP sehingga tidak terputus; hanya ERP, peta, dan antrean WhatsApp yang berhenti sebentar.</li>
        {status.packages.length > 0 && <li>Pemicu: {status.packages.join(", ")}.</li>}
        <li>Anda bisa membatalkan persetujuan dari menu Status Server sebelum jendela reboot dimulai.</li>
      </ul>
    </Dialog>
  );
}

export function useCancelReboot() {
  return useApiMutation({
    fn: () => api("/system/reboot/cancel", { method: "POST" }),
    invalidate: [["system"]],
    success: "Persetujuan reboot dibatalkan",
  });
}

/** Teks penanda reboot di bilah atas per keadaan (murni). */
export const REBOOT_CHIP_LABEL: Record<Exclude<RebootStatus["state"], "none">, string> = {
  pending: "Server perlu reboot",
  approved: "Reboot disetujui",
  rebooting: "Server sedang reboot",
};

/**
 * Penanda reboot di bilah atas (hanya noc/owner/super admin), menggantikan banner lebar lama. Ukurannya tetap di
 * dalam bilah 56px sehingga tidak pernah mendorong isi halaman (R-40). Mengarah ke Status Server, tempat rincian,
 * "Setujui reboot malam ini", dan "Batalkan persetujuan" berada. role="status" (bukan alert): spec 12 menghitung
 * 0 alert di kerangka.
 */
export function RebootChip({ className }: { className?: string }) {
  const { data: me } = useQuery(meQuery);
  const allowed = canSeeReboot(me?.roles ?? []);
  const { data } = useQuery({ ...systemStatusQuery, enabled: allowed });
  const reboot = data?.reboot;
  if (!allowed || !data || !reboot?.available || reboot.state === "none") return null;

  const label = REBOOT_CHIP_LABEL[reboot.state];
  const detail =
    reboot.state === "pending"
      ? `${data.canApprove ? "Perlu persetujuan Anda" : "Menunggu persetujuan NOC"}, reboot ${windowText(reboot)}`
      : reboot.state === "approved"
        ? `Disetujui oleh ${reboot.approvedBy ?? "NOC"}, reboot ${windowText(reboot)}`
        : "Layanan ERP kembali dalam beberapa menit";
  return (
    <div role="status" className={cn("flex", className)}>
      <Link
        to="/system"
        title={detail}
        className="inline-flex h-9 items-center gap-1.5 rounded-chip bg-warning-tint px-2.5 text-xs font-semibold text-warning-strong underline-offset-2 hover:underline active:bg-surface-sunken pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
      >
        <StatusGlyph shape={reboot.state === "rebooting" ? "clock" : "triangle"} />
        <span className="max-sm:sr-only">{label}</span>
      </Link>
    </div>
  );
}
