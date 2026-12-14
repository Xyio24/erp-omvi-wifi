import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, PowerOff, RotateCw } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { meQuery, systemStatusQuery, useApiMutation } from "../../lib/queries";
import type { RebootStatus, StaffRole } from "../../lib/types";
import { Button, Dialog } from "../ui";

/** Yang melihat status reboot & banner (sama dengan requireRole API: owner & super admin selalu boleh). */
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
            <PowerOff className="size-4" /> Setujui reboot
          </Button>
        </>
      }
    >
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-600">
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

/** Banner "Server perlu reboot" di atas halaman, hanya untuk noc/owner/super admin. */
export function RebootBanner() {
  const { data: me } = useQuery(meQuery);
  const allowed = canSeeReboot(me?.roles ?? []);
  const { data } = useQuery({ ...systemStatusQuery, enabled: allowed });
  const cancel = useCancelReboot();
  const [open, setOpen] = useState(false);
  const reboot = data?.reboot;
  if (!allowed || !data || !reboot?.available || reboot.state === "none") return null;

  const approver = reboot.approvedBy ?? "NOC";
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 lg:px-6">
      {reboot.state === "rebooting" ? <RotateCw className="size-4 shrink-0 animate-spin" /> : <AlertTriangle className="size-4 shrink-0" />}
      <div className="min-w-0 flex-1">
        {reboot.state === "pending" && (
          <>
            <p className="font-semibold">Server perlu reboot</p>
            <p className="text-amber-800">
              Update {reboot.packages.length ? reboot.packages.slice(0, 3).join(", ") : "keamanan"} menunggu reboot. Setujui agar server reboot otomatis{" "}
              {windowText(reboot)} setelah backup selesai.
              {reboot.stale && " Peringatan: pemantau di server tidak merespons, persetujuan belum bisa diproses."}
            </p>
          </>
        )}
        {reboot.state === "approved" && (
          <>
            <p className="font-semibold">Reboot disetujui oleh {approver}</p>
            <p className="text-amber-800">
              Server reboot otomatis {windowText(reboot)}
              {reboot.blockedBy ? `; menunggu ${reboot.blockedBy} selesai` : ""}.
            </p>
          </>
        )}
        {reboot.state === "rebooting" && (
          <>
            <p className="font-semibold">Server sedang reboot</p>
            <p className="text-amber-800">Layanan ERP kembali dalam beberapa menit. Muat ulang halaman bila belum pulih.</p>
          </>
        )}
      </div>
      {reboot.state === "pending" && data.canApprove && (
        <Button size="sm" variant="danger" disabled={reboot.stale} onClick={() => setOpen(true)}>
          Setujui reboot malam ini
        </Button>
      )}
      {reboot.state === "approved" && data.canApprove && (
        <Button size="sm" variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
          Batalkan persetujuan
        </Button>
      )}
      {open && <ApproveRebootDialog status={reboot} onClose={() => setOpen(false)} />}
    </div>
  );
}
