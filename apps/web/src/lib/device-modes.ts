/**
 * Mode efektif perangkat untuk penanda LIVE di bilah atas (Q4). Kontrak API (w7a-api):
 * GET /api/system/device-modes, hanya owner/super_admin/admin/noc (selain itu 403) ->
 * {"olts": [{id, name, effectiveMode: "live" | "dry_run"}], "routers": [{id, name, liveMode: boolean}], "anyLive": boolean}.
 *
 * Hook hanya meminta data untuk empat peran itu (pelajaran wave-6 f69f427: kasir, sales, teknisi tidak boleh
 * memicu permintaan ke endpoint perangkat/pengaturan sama sekali) dan mengembalikan undefined pada 403/404,
 * supaya cabang ini aman dipakai sebelum endpoint-nya tersedia.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";
import type { DeviceModeEntry } from "../components/ui/mode-chip";
import { api, ApiError } from "./api";
import type { StaffRole } from "./types";

export interface DeviceModes {
  olts: { id: string; name: string; effectiveMode: "live" | "dry_run" }[];
  routers: { id: string; name: string; liveMode: boolean }[];
  anyLive: boolean;
}

/** Peran yang boleh membaca mode perangkat (sama dengan RBAC endpoint). */
export const DEVICE_MODE_ROLES: readonly StaffRole[] = ["owner", "super_admin", "admin", "noc"];

/** Murni (diuji): apakah pengguna dengan peran ini boleh memicu permintaan device-modes. */
export function canSeeDeviceModes(roles: readonly StaffRole[] | undefined): boolean {
  return !!roles?.some((r) => DEVICE_MODE_ROLES.includes(r));
}

/** Murni (diuji): ubah respons ke entri ModeStrip; hanya perangkat LIVE bila `liveOnly`. */
export function deviceModeEntries(data: DeviceModes | undefined, { liveOnly = false } = {}): DeviceModeEntry[] {
  if (!data) return [];
  const olts: DeviceModeEntry[] = data.olts.map((o) => ({ kind: "OLT", name: o.name, mode: o.effectiveMode }));
  const routers: DeviceModeEntry[] = data.routers.map((r) => ({ kind: "Router", name: r.name, mode: r.liveMode ? "live" : "dry_run" }));
  const all = [...olts, ...routers];
  return liveOnly ? all.filter((d) => d.mode === "live") : all;
}

/** Murni (diuji): teks chip LIVE di bilah atas, mis. "LIVE: OLT Contoh" atau "LIVE: 3 perangkat". */
export function liveSummary(data: DeviceModes | undefined): string | null {
  if (!data?.anyLive) return null;
  const live = deviceModeEntries(data, { liveOnly: true });
  if (live.length === 1) {
    const { kind, name } = live[0]!;
    // Nama perangkat sering sudah memuat jenisnya ("Router Utama"): jangan jadi "Router Router Utama"
    return `LIVE: ${name.toLowerCase().startsWith(kind.toLowerCase()) ? name : `${kind} ${name}`}`;
  }
  return `LIVE: ${live.length || "beberapa"} perangkat`;
}

export const deviceModesQuery = queryOptions({
  queryKey: ["system", "device-modes"],
  queryFn: async ({ signal }) => {
    try {
      return await api<DeviceModes>("/system/device-modes", { signal });
    } catch (e) {
      // 403/404 (endpoint belum ada atau peran berubah): tidak ada penanda, bukan galat di layar
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
      throw e;
    }
  },
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
  retry: false,
});

/**
 * Mode perangkat untuk pengguna saat ini. `roles` dari meQuery; undefined selama me belum termuat (tidak ada
 * permintaan). Hasil undefined = tidak boleh/tidak tersedia: jangan tampilkan apa pun.
 */
export function useDeviceModes(roles: readonly StaffRole[] | undefined): DeviceModes | undefined {
  const enabled = canSeeDeviceModes(roles);
  const q = useQuery({ ...deviceModesQuery, enabled });
  return enabled ? (q.data ?? undefined) : undefined;
}
