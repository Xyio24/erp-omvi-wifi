/**
 * Helper murni mode perangkat untuk halaman dan dialog OLT (diuji di modes.test.ts, tanpa React):
 * entri ModeStrip per OLT, label tombol aksi tulis per mode, dan ringkasan rantai OLT + router untuk
 * rotasi password PPPoE ("OLT: LIVE / Router: Simulasi").
 */
import type { DeviceModeEntry } from "../ui/mode-chip";
import type { DeviceMode } from "../../lib/status";
import type { OltEffective } from "../../lib/olt";

/**
 * Entri ModeStrip. Strip menulis "<jenis> <nama>"; bila nama sudah diawali jenisnya ("OLT Contoh"), jenis
 * dikosongkan supaya tidak terbaca "OLT OLT Contoh".
 */
export function modeEntry(kind: string, name: string, mode: DeviceMode, reason?: string): DeviceModeEntry {
  const dup = name.trim().toLowerCase().startsWith(kind.toLowerCase());
  return { kind: dup ? "" : kind, name, mode, reason };
}

/** Kalimat mode OLT efektif: simulasi menyebut alasannya dari API (mis. "pengaturan OLT ZTE masih dry-run"). */
export function oltModeSentence(effective: Pick<OltEffective, "mode" | "reason">): string {
  return effective.mode === "live"
    ? "LIVE: perintah dikirim ke OLT dan konfigurasi disimpan (write)"
    : `Simulasi: perintah dicatat, OLT tidak diubah${effective.reason ? ` (${effective.reason})` : ""}`;
}

export function oltModeEntry(olt: { name: string; effective: Pick<OltEffective, "mode" | "reason"> }): DeviceModeEntry {
  return modeEntry("OLT", olt.name, olt.effective.mode, oltModeSentence(olt.effective));
}

/** Nama perangkat untuk ModeChip/konfirmasi: "OLT Contoh", tidak "OLT OLT Contoh". */
export function deviceLabel(kind: string, name: string): string {
  return name.trim().toLowerCase().startsWith(kind.toLowerCase()) ? name : `${kind} ${name}`;
}

/**
 * Label tombol aksi tulis: LIVE memakai kata kerja aksi + "(LIVE)" (tombol bahaya), simulasi memakai
 * "Simulasikan ..." (tombol utama). Mode tidak diketahui ditulis netral: server memeriksa ulang mode saat
 * aksi diantrekan.
 */
export function writeActionLabel(mode: DeviceMode, live: string, simulated: string): string {
  if (mode === "live") return `${live} (LIVE)`;
  if (mode === "dry_run") return simulated;
  return live;
}

/** Varian tombol aksi tulis: menyalakan perangkat sungguhan adalah aksi bahaya. */
export function writeActionVariant(mode: DeviceMode): "danger" | "primary" {
  return mode === "live" ? "danger" : "primary";
}

const MODE_WORD: Record<DeviceMode, string> = { live: "LIVE", dry_run: "Simulasi", unknown: "tidak diketahui" };

export interface ChainMode {
  /** "OLT: LIVE / Router: Simulasi". */
  text: string;
  /** Mode rantai untuk chip dan label tombol. LIVE juga bila OLT LIVE dan mode router belum diketahui (hati-hati). */
  mode: DeviceMode;
  sentence: string;
}

/**
 * Rotasi password PPPoE berjalan sungguhan hanya bila OLT DAN router sama-sama LIVE; selain itu seluruh
 * rantai disimulasikan (worker pppoe-rotation). Router tidak diketahui + OLT LIVE dianggap LIVE supaya
 * konfirmasi tidak mengaku simulasi.
 */
export function rotationChainMode(olt: DeviceMode, router: DeviceMode): ChainMode {
  const text = `OLT: ${MODE_WORD[olt]} / Router: ${MODE_WORD[router]}`;
  if (olt === "live" && router === "live") {
    return { text, mode: "live", sentence: "Password baru dipasang di ONU lalu di router, keduanya sungguhan." };
  }
  if (olt === "live" && router === "unknown") {
    return { text, mode: "live", sentence: "OLT LIVE dan mode router belum diketahui: anggap rotasi ini sungguhan. Worker memeriksa ulang router saat berjalan." };
  }
  if (olt === "unknown") {
    return { text, mode: "unknown", sentence: "Mode OLT belum diketahui. Worker memeriksa ulang mode saat rotasi berjalan." };
  }
  return { text, mode: "dry_run", sentence: "Seluruh rantai disimulasikan: rotasi sungguhan hanya berjalan bila OLT dan router sama-sama LIVE." };
}
