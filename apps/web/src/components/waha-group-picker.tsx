/**
 * Daftar grup WhatsApp dari WAHA untuk memilih Chat ID. Dipakai dialog Grup tujuan di Pesan WhatsApp dan blok
 * Grup WhatsApp di Pengaturan. Daftar baru diminta saat komponen ini tampil, jadi cukup dipasang bila tombol
 * "Pilih" ditekan. Hanya admin dan NOC yang boleh memanggil /whatsapp/groups.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { WahaGroup } from "../lib/types";
import { ErrorState, LoadingState } from "./ui";

export function WahaGroupPicker({ onPick }: { onPick: (group: WahaGroup) => void }) {
  const groups = useQuery({
    queryKey: ["whatsapp", "groups"],
    queryFn: () => api<WahaGroup[]>("/whatsapp/groups"),
    retry: false,
    staleTime: 60_000,
  });

  return (
    <div className="max-h-56 overflow-y-auto rounded-control border border-outline">
      {groups.isPending ? (
        <LoadingState label="Mengambil grup dari WAHA…" className="py-3" />
      ) : groups.isError ? (
        <ErrorState title="Daftar grup WAHA gagal dimuat" error={groups.error} onRetry={() => void groups.refetch()} className="rounded-none" />
      ) : groups.data.length === 0 ? (
        <p className="px-3 py-2 text-sm text-ink-muted">Nomor WAHA belum bergabung di grup mana pun.</p>
      ) : (
        groups.data.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => onPick(g)}
            className="flex min-h-11 w-full items-center justify-between gap-3 border-b border-outline px-3 py-2 text-left text-sm text-ink last:border-0 hover:bg-surface-raised"
          >
            <span className="truncate">{g.name}</span>
            <span className="shrink-0 font-mono text-xs text-ink-muted">{g.id}</span>
          </button>
        ))
      )}
    </div>
  );
}
