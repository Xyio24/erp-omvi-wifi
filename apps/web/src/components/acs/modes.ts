/**
 * Helper murni mode tugas tulis GenieACS (diuji di modes.test.ts, tanpa React). writeMode dari API adalah mode
 * efektif: null bila integrasi mati atau belum termuat (= tidak diketahui).
 */
import type { DeviceModeEntry } from "../ui/mode-chip";
import type { DeviceMode } from "../../lib/status";
import { modeEntry } from "../olt/modes";

export const ACS_DEVICE = { kind: "ACS", name: "GenieACS" } as const;

export function acsMode(writeMode: "dry_run" | "live" | null | undefined): DeviceMode {
  return writeMode === "live" || writeMode === "dry_run" ? writeMode : "unknown";
}

export function acsModeSentence(mode: DeviceMode): string {
  if (mode === "live") return "LIVE: reboot dan ganti WiFi benar-benar dikirim ke ONT lewat GenieACS";
  if (mode === "dry_run") return 'Simulasi: tugas hanya dicatat sampai opsi "Tugas tulis live" menyala di Pengaturan > GenieACS';
  return "Mode tugas tulis belum diketahui; server memeriksa ulang saat aksi dijalankan";
}

export function acsModeEntry(writeMode: "dry_run" | "live" | null | undefined): DeviceModeEntry {
  const mode = acsMode(writeMode);
  return modeEntry(ACS_DEVICE.kind, ACS_DEVICE.name, mode, acsModeSentence(mode));
}
