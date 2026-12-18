/**
 * Helper murni halaman pelanggan (diuji di topology-hops.test.ts): jalur serat sebuah layanan dan mode router
 * yang dipakai aksi jaringan. Tidak mengimpor React supaya bisa diuji tanpa DOM.
 */
import type { FiberHop } from "../../components/ui";
import type { DeviceModes } from "../../lib/device-modes";
import type { DeviceMode } from "../../lib/status";
import type { SubscriptionTopology } from "../../lib/types";

/**
 * Hop "Jalur serat" (motif identitas, rencana bagian 4): PON, RK 1:8, ODP 1:8, port. Hanya hop yang datanya ada
 * (R-17: tidak ada nilai contoh). Kosong bila layanan belum punya port ODP.
 */
export function fiberHops(t: Pick<SubscriptionTopology, "ponCode" | "rkCode" | "odpCode" | "portNo">): FiberHop[] {
  const hops: FiberHop[] = [];
  if (t.ponCode) hops.push({ label: "PON", value: t.ponCode });
  if (t.rkCode) hops.push({ label: "RK 1:8", value: t.rkCode });
  if (t.odpCode) hops.push({ label: "ODP 1:8", value: t.odpCode });
  if (t.odpCode && t.portNo) hops.push({ label: "Port", value: String(t.portNo) });
  return hops;
}

/** Ringkasan teks jalur serat untuk pembaca layar dan judul: "RK TSTM 1.3.7.1, ODP TSTM 1.3.7.1.3, port 5". */
export function fiberPathText(t: Pick<SubscriptionTopology, "ponCode" | "rkCode" | "odpCode" | "portNo">): string {
  return fiberHops(t)
    .map((h) => (h.label === "Port" ? `port ${h.value}` : `${h.label.split(" ")[0]} ${h.value}`))
    .join(", ");
}

/**
 * Mode router untuk aksi jaringan pelanggan (isolir, buka isolir, putus sesi, sinkron secret setelah ganti paket),
 * dari GET /api/system/device-modes (hanya owner/super admin/admin/NOC; kueri sama dengan penanda LIVE di bilah atas,
 * jadi tidak ada permintaan tambahan). Endpoint itu tidak menyebut router PPPoE mana yang dipakai, jadi aturannya
 * konservatif: bila ada router yang LIVE, aksi dianggap LIVE (lebih baik terlalu hati-hati daripada mengira simulasi).
 * Tanpa data (peran lain, memuat, galat) = "unknown"; chip menulis "Mode tidak diketahui".
 */
export function routerMode(data: DeviceModes | null | undefined): RouterMode {
  if (!data || data.routers.length === 0) return { mode: "unknown", live: false, device: null, sentence: "Mode router tidak diketahui" };
  const live = data.routers.filter((r) => r.liveMode);
  if (live.length > 0) {
    const device = live.length === 1 ? routerLabel(live[0]!.name) : `${live.length} router`;
    return { mode: "live", live: true, device, sentence: "Perintah dikirim ke router sungguhan" };
  }
  const device = data.routers.length === 1 ? routerLabel(data.routers[0]!.name) : "Semua router";
  return { mode: "dry_run", live: false, device, sentence: "Simulasi: perintah dicatat, router tidak diubah" };
}

export interface RouterMode {
  mode: DeviceMode;
  live: boolean;
  /** Nama perangkat untuk chip dan konfirmasi; null bila mode tidak diketahui. */
  device: string | null;
  sentence: string;
}

/** Teks perangkat: "Router Utama", tanpa "Router Router Utama". */
export function routerLabel(name: string): string {
  return name.toLowerCase().startsWith("router") ? name : `Router ${name}`;
}
