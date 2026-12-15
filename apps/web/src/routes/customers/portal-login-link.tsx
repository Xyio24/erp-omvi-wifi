/**
 * Tombol "Buat link login portal" di profil pelanggan (admin & kasir). Tautan sekali pakai berlaku 24 jam;
 * dikirim manual lewat WhatsApp (wa.me) karena kirim otomatis masih mati. Token hanya tampil di dialog ini.
 */
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, KeyRound, LogOut } from "lucide-react";
import { useState } from "react";
import { Button, Dialog, ErrorBlock, LoadingBlock } from "../../components/ui";
import { api } from "../../lib/api";
import { meQuery, useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";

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

export function PortalLoginLinkButton({ customerId }: { customerId: string }) {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const allowed = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "kasir");
  const [open, setOpen] = useState(false);
  if (!allowed) return null;
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          <KeyRound className="size-4" /> Buat link login portal
        </Button>
      </div>
      {open && <PortalLinkDialog customerId={customerId} onClose={() => setOpen(false)} />}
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
    success: (r) => `${r.revoked} sesi portal dicabut`,
  });

  return (
    <Dialog open onClose={onClose} title="Login portal pelanggan" description="Tautan sekali pakai, berlaku 24 jam. Jangan dibagikan ke selain pelanggan ini.">
      {status.isPending ? (
        <LoadingBlock />
      ) : status.isError ? (
        <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <div className="space-y-4">
          {!status.data.enabled && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">Portal pelanggan belum diaktifkan. Nyalakan di Pengaturan › Portal pelanggan.</p>
          )}
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Sesi aktif</dt>
            <dd className="text-right font-medium">{status.data.activeSessions}</dd>
            <dt className="text-slate-500">Login terakhir</dt>
            <dd className="text-right font-medium">{status.data.lastLoginAt ? formatDateTime(status.data.lastLoginAt) : "Belum pernah"}</dd>
            <dt className="text-slate-500">Tautan aktif</dt>
            <dd className="text-right font-medium">{status.data.activeLink ? `s/d ${formatDateTime(status.data.activeLink.expiresAt)}` : "Tidak ada"}</dd>
          </dl>

          {link && (
            <div className="space-y-3 rounded-lg border border-brand-200 bg-brand-50 p-3">
              <p className="text-sm font-medium text-slate-800">Tautan berlaku sampai {formatDateTime(link.expiresAt)}. Tautan ini hanya tampil sekarang.</p>
              <p className="break-all rounded bg-white px-2 py-1.5 font-mono text-xs text-slate-700">{link.url}</p>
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
                  {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Tersalin" : "Salin tautan"}
                </Button>
                {link.message?.waMeLink && (
                  <a
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-green-600 px-3 text-sm font-medium text-white hover:bg-green-700"
                    href={link.message.waMeLink}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink className="size-4" /> Kirim lewat WhatsApp
                  </a>
                )}
              </div>
              {link.messageError && <p className="text-xs text-amber-700">Pesan WhatsApp tidak dibuat: {link.messageError}. Serahkan tautan langsung kepada pelanggan.</p>}
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3">
            <Button variant="outline" size="sm" loading={revoke.isPending} disabled={!status.data.activeSessions && !status.data.activeLink} onClick={() => revoke.mutate(undefined)}>
              <LogOut className="size-4" /> Cabut semua sesi & tautan
            </Button>
            <Button size="sm" loading={create.isPending} disabled={!status.data.enabled} onClick={() => create.mutate(undefined)}>
              <KeyRound className="size-4" /> {link ? "Buat tautan baru" : "Buat link login portal"}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
