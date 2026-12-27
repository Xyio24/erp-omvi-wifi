/**
 * Kunci penyimpanan impor. Terkunci secara bawaan: simulasi selalu boleh, menyimpan butuh kunci terbuka. Kunci terbuka
 * 4 jam lalu menutup sendiri (batas dari server). Hanya owner yang melihat tombolnya; super admin melihat statusnya.
 *
 * Alasan (R-31): satu baris status + satu tombol outline, bukan kartu sendiri. Tombol utama (terisi) halaman ini milik
 * "Simpan", jadi tombol kunci tidak ikut berwarna aksen. Status = glyph gembok/terbuka + teks, tidak pernah warna saja.
 */
import { Lock, Unlock } from "lucide-react";
import { useId } from "react";
import type { ImportState } from "@omvi/core";
import { cn } from "../../lib/cn";
import { formatClock, lockIsOpen } from "../../routes/impor-data/model";
import { Button, DeviceNotice } from "../ui";

export interface LockPanelProps {
  lock: ImportState["lock"];
  now: number;
  isOwner: boolean;
  pending: boolean;
  error: string | null;
  onToggle: (applyEnabled: boolean) => void;
  className?: string;
}

export function LockPanel({ lock, now, isOwner, pending, error, onToggle, className }: LockPanelProps) {
  const open = lockIsOpen(lock, now);
  const hintId = useId();
  return (
    <section aria-label="Kunci penyimpanan" className={cn("space-y-3", className)} data-testid="kunci-impor">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-base font-semibold text-ink">
            {open ? <Unlock className="size-5 shrink-0 text-warning" aria-hidden /> : <Lock className="size-5 shrink-0 text-ink-muted" aria-hidden />}
            {open ? `Penyimpanan terbuka sampai ${formatClock(lock.openUntil)}` : "Penyimpanan dikunci"}
          </p>
          <p id={hintId} className="mt-1 max-w-prose text-sm text-ink-muted">
            {open
              ? "Simulasi yang sudah bersih bisa disimpan ke database. Kunci menutup sendiri setelah batas waktu. Kunci kembali bila Anda sudah selesai."
              : "Simulasi tetap bisa dijalankan. Untuk menyimpan ke database, owner membuka kunci dulu; kunci menutup sendiri setelah 4 jam."}
          </p>
        </div>
        {isOwner ? (
          <Button variant="outline" loading={pending} onClick={() => onToggle(!open)} aria-describedby={hintId}>
            {open ? "Kunci penyimpanan" : "Buka kunci penyimpanan"}
          </Button>
        ) : (
          <p className="text-sm text-ink-muted">Hanya owner yang bisa mengubah kunci.</p>
        )}
      </div>
      {error && (
        <DeviceNotice tone="danger" role="alert">
          {error}
        </DeviceNotice>
      )}
    </section>
  );
}
