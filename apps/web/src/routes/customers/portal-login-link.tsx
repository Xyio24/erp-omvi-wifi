/**
 * Tombol "Buat link login portal" di profil pelanggan (admin & kasir). Tautan sekali pakai berlaku 24 jam;
 * dikirim manual lewat WhatsApp (wa.me) karena kirim otomatis masih mati. Token hanya tampil di dialog ini.
 */
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, KeyRound, LogOut } from "lucide-react";
import { useRef, useState } from "react";
import { Button, buttonClass, Dialog, ErrorBlock, FactList, LoadingState } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { meQuery, useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { Notice } from "./shared";

interface PortalStatus {
  enabled: boolean;
  activeSessions: number;
  lastLoginAt: string | null;
  activeLink: { expiresAt: string; createdAt: string } | null;
}
interface CreatedLink {
  url: string;
  expiresAt: string;
  message: { id: string; text: string; waMeLink: string | null } | null;
  messageError: string | null;
}

/** Hak membuat tautan login portal: sama dengan API (owner, super admin, admin, kasir). */
export function canCreatePortalLink(roles: readonly string[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "kasir");
}

export function PortalLoginLinkButton({ customerId, className }: { customerId: string; className?: string }) {
  const me = useQuery(meQuery);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!canCreatePortalLink(me.data?.roles ?? [])) return null;
  const close = () => {
    setOpen(false);
    // Dialog dilepas saat ditutup: kembalikan fokus ke tombol pembuka
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      <Button ref={trigger} variant="outline" className={className} onClick={() => setOpen(true)}>
        <KeyRound className="size-4" aria-hidden /> Buat link login portal
      </Button>
      {open && <PortalLinkDialog customerId={customerId} onClose={close} />}
    </>
  );
}

function PortalLinkDialog({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const status = useQuery({ queryKey: ["customers", customerId, "portal"], queryFn: () => api<PortalStatus>(`/customers/${customerId}/portal`) });
  const [link, setLink] = useState<CreatedLink | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useApiMutation({
    fn: () => api<CreatedLink>(`/customers/${customerId}/portal/login-link`, { method: "POST" }),
    invalidate: [["customers", customerId, "portal"]],
    success: "Link login dibuat",
    onSuccess: (r) => setLink(r),
  });
  const revoke = useApiMutation({
    fn: () => api<{ revoked: number }>(`/customers/${customerId}/portal/sessions`, { method: "DELETE" }),
    invalidate: [["customers", customerId, "portal"]],
    // Jumlah dari API hanya menghitung sesi; tautan aktif ikut dicabut, jadi "0 sesi dicabut" menyesatkan (R-26)
    success: "Semua sesi dan tautan portal dicabut",
  });
  const { confirm } = useConfirm();
  async function confirmRevoke() {
    const ok = await confirm({
      title: "Cabut semua sesi dan tautan portal?",
      message: "Pelanggan keluar dari portal dan tautan login yang belum dipakai tidak berlaku lagi. Untuk masuk lagi, buat tautan baru.",
      confirmLabel: "Cabut sesi dan tautan",
      destructive: true,
    });
    if (ok) revoke.mutate(undefined);
  }

  return (
    <Dialog open onClose={onClose} title="Login portal pelanggan" description="Tautan sekali pakai, berlaku 24 jam. Jangan dibagikan ke selain pelanggan ini.">
      {status.isPending ? (
        <LoadingState label="Memuat status portal…" className="py-6" />
      ) : status.isError ? (
        <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <div className="space-y-4">
          {!status.data.enabled && <Notice tone="warning">Portal pelanggan belum diaktifkan. Nyalakan di Pengaturan › Portal pelanggan.</Notice>}
          <FactList
            facts={[
              { label: "Sesi aktif", value: String(status.data.activeSessions) },
              { label: "Login terakhir", value: status.data.lastLoginAt ? formatDateTime(status.data.lastLoginAt) : "Belum pernah" },
              { label: "Tautan aktif", value: status.data.activeLink ? `s/d ${formatDateTime(status.data.activeLink.expiresAt)}` : "Tidak ada" },
            ]}
          />

          {link && (
            <div className="space-y-3 rounded-control bg-primary-subtle p-3">
              <p className="text-sm font-medium text-ink">Tautan berlaku sampai {formatDateTime(link.expiresAt)}. Tautan ini hanya tampil sekarang.</p>
              <p className="rounded-chip bg-surface px-2 py-1.5 font-mono text-xs break-all text-ink">{link.url}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard?.writeText(link.url).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    });
                  }}
                >
                  {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} {copied ? "Tersalin" : "Salin tautan"}
                </Button>
                {link.message?.waMeLink && (
                  <a className={buttonClass("outline", "sm")} href={link.message.waMeLink} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-4" aria-hidden /> Kirim lewat WhatsApp
                  </a>
                )}
              </div>
              {link.messageError && (
                <Notice tone="warning">
                  Pesan WhatsApp tidak dibuat: {link.messageError}. Serahkan tautan langsung kepada pelanggan.
                </Notice>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-2 border-t border-outline pt-3">
            <Button
              variant="outline"
              size="sm"
              loading={revoke.isPending}
              disabled={!status.data.activeSessions && !status.data.activeLink}
              onClick={() => void confirmRevoke()}
            >
              <LogOut className="size-4" aria-hidden /> Cabut semua sesi dan tautan
            </Button>
            <Button size="sm" loading={create.isPending} disabled={!status.data.enabled} onClick={() => create.mutate(undefined)}>
              <KeyRound className="size-4" aria-hidden /> {link ? "Buat tautan baru" : "Buat link login portal"}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
