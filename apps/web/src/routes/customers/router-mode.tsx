/**
 * Mode router (Simulasi / LIVE) untuk aksi jaringan di profil pelanggan. Data dari useDeviceModes: hanya owner,
 * super admin, admin, dan NOC yang memicu permintaannya (kasir, sales, teknisi tidak pernah memanggil endpoint
 * perangkat); kuncinya sama dengan penanda LIVE di bilah atas, jadi tidak ada permintaan tambahan.
 */
import { useQuery } from "@tanstack/react-query";
import { ModeChip } from "../../components/ui";
import type { ConfirmOptions } from "../../components/ui/confirm-dialog";
import { useDeviceModes } from "../../lib/device-modes";
import { meQuery } from "../../lib/queries";
import { routerMode, type RouterMode } from "./topology-hops";

export function useRouterMode(): RouterMode {
  const me = useQuery(meQuery);
  return routerMode(useDeviceModes(me.data?.roles));
}

/** Opsi `mode` untuk useConfirm: hanya bila modenya diketahui (tanpa data, konfirmasi tidak mengaku simulasi). */
export function confirmMode(m: RouterMode): ConfirmOptions["mode"] {
  return m.mode === "unknown" || !m.device ? undefined : { live: m.live, device: m.device };
}

/** Chip mode router + kalimat penjelas. Duduk di permukaan buram (kartu/badan dialog), tidak di atas kaca. */
export function RouterModeLine({ mode, className }: { mode: RouterMode; className?: string }) {
  return (
    <p className={className ?? "flex flex-wrap items-center gap-2 text-sm text-ink-soft"}>
      <ModeChip mode={mode.mode} device={mode.device ?? undefined} />
      <span>{mode.mode === "unknown" ? "Mode router dicek ulang saat aksi dijalankan." : mode.sentence}</span>
    </p>
  );
}
