/**
 * Perintah CLI baca (scan/monitoring) ZTE C320/C300. Semua argumen dibangun dari angka yang
 * sudah divalidasi (port PON & nomor ONU), jadi tidak ada teks bebas yang masuk ke perintah.
 */
import { gponOltInterface, gponOnuInterface } from "./pon";

/** Matikan paging "--More--" untuk sesi ini. */
export const DISABLE_PAGING_COMMAND = "terminal length 0";

/** ONU yang terdeteksi tapi belum didaftarkan. Tanpa `pon` = semua port PON. */
export function showUncfgCommand(pon?: string): string {
  return pon === undefined ? "show gpon onu uncfg" : `show gpon onu uncfg ${gponOltInterface(pon)}`;
}

/** Konfigurasi satu port PON: berisi baris "onu N type T sn SN" (nomor ONU terpakai). */
export function showOltRunningConfigCommand(pon: string): string {
  return `show running-config interface ${gponOltInterface(pon)}`;
}

/** Status semua ONU di satu port PON (phase: working, LOS, DyingGasp, OffLine, ...). */
export function showOnuStateCommand(pon: string): string {
  return `show gpon onu state ${gponOltInterface(pon)}`;
}

/** Redaman satu ONU (Rx/Tx sisi OLT dan ONU, arah up & down). */
export function showAttenuationCommand(pon: string, onuIndex: number): string {
  return `show pon power attenuation ${gponOnuInterface(pon, onuIndex)}`;
}

/** Detail satu ONU (nama, SN, jarak, lama online, riwayat offline). */
export function showOnuDetailCommand(pon: string, onuIndex: number): string {
  return `show gpon onu detail-info ${gponOnuInterface(pon, onuIndex)}`;
}

/**
 * Hapus registrasi ONU dari port PON (rollback provisioning yang gagal di tengah, atau berhenti
 * berlangganan). Ikut menghapus service-port & konfigurasi pon-onu-mng ONU tersebut.
 */
export function buildOnuRemovalCommands(pon: string, onuIndex: number): string[] {
  // gponOnuInterface memvalidasi nomor ONU; nama interface OLT dipakai untuk konteks "no onu".
  gponOnuInterface(pon, onuIndex);
  return ["conf t", `interface ${gponOltInterface(pon)}`, `no onu ${onuIndex}`, "end"];
}

/** Konfigurasi berjalan satu ONU (berisi wan-ip PPPoE, SSID, ...): dipakai untuk verifikasi setelah menulis. */
export function showOnuRunningConfigCommand(pon: string, onuIndex: number): string {
  return `show onu running config ${gponOnuInterface(pon, onuIndex)}`;
}
