import { DEFAULT_PPPOE_SETTINGS, type PppoeMode, type PppoeSharedFacts } from "@omvi/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { meQuery, settingsQuery } from "./queries";

/** Peran yang boleh membaca GET /api/settings (keputusan owner #130/#153). */
const SETTINGS_READ_ROLES = new Set(["owner", "super_admin", "admin", "noc"]);

/**
 * Mode password PPPoE (keputusan #40a). Bawaan "shared": juga dipakai bila pengaturan tidak bisa dibaca
 * role tertentu, sehingga tombol buat ulang / rotasi password tetap tersembunyi (server menolak 409 bila lolos).
 */
export function usePppoeMode(): PppoeMode {
  const me = useQuery(meQuery);
  // Kasir/sales/teknisi tidak boleh membaca pengaturan: jangan memanggil endpoint yang pasti 403, pakai bawaan "shared"
  const canRead = (me.data?.roles ?? []).some((r) => SETTINGS_READ_ROLES.has(r));
  const settings = useQuery({ ...settingsQuery, enabled: canRead });
  const mode = (settings.data?.pppoe as { mode?: string } | undefined)?.mode;
  return mode === "unique" ? "unique" : DEFAULT_PPPOE_SETTINGS.mode;
}

export type PppoeSharedStatus = PppoeSharedFacts & { updatedAt: string | null };

/** Status password bersama (hanya owner/super admin; nilainya tidak pernah dikirim). */
export const pppoeSharedQuery = queryOptions({
  queryKey: ["pppoe-shared"],
  queryFn: () => api<PppoeSharedStatus>("/pppoe-shared"),
});
