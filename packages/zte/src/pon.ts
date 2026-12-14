/**
 * Alamat port PON ZTE. Di ERP kode PON ditulis "1.1.1" (kolom pon_ports.code, lihat
 * ponCodeToCli di @omvi/core), di CLI ZTE ditulis "1/1/1" (interface gpon-olt_1/1/1).
 * Semua fungsi di sini hanya menerima angka, jadi aman dipakai untuk menyusun perintah CLI.
 */
import { parsePonCode, type PonAddress } from "@omvi/core";
import { ZteValidationError } from "./errors";

export type { PonAddress } from "@omvi/core";

/** Batas nomor ONU per port PON GPON ZTE C320/C300 (sama dengan MAX_CUSTOMERS_PER_PON). */
export const MAX_ONU_INDEX = 128;

const CLI_PON = /^(\d{1,2})\/(\d{1,2})\/(\d{1,2})$/;
const DOT_PON = /^\d{1,2}\.\d{1,2}\.\d{1,2}$/;

const INVALID_PON = "port PON harus berformat 1/1/1 atau 1.1.1 (shelf/slot/port, masing-masing 1-99)";

/** Terima "1/1/1" (CLI) atau "1.1.1" (kode PON di ERP). Shelf, slot, dan port mulai dari 1. */
export function parsePon(input: string): PonAddress {
  const s = typeof input === "string" ? input.trim() : "";
  const m = CLI_PON.exec(s);
  const a = m ? { shelf: Number(m[1]), slot: Number(m[2]), port: Number(m[3]) } : DOT_PON.test(s) ? parsePonCode(s) : null;
  if (a === null || a.shelf < 1 || a.slot < 1 || a.port < 1) {
    throw new ZteValidationError([{ param: "pon", message: INVALID_PON }]);
  }
  return a;
}

export function formatPon(a: PonAddress): string {
  return `${a.shelf}/${a.slot}/${a.port}`;
}

/** "1.1.1" atau " 1/1/1 " -> "1/1/1". */
export function normalizePon(input: string): string {
  return formatPon(parsePon(input));
}

export function isValidOnuIndex(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_ONU_INDEX;
}

export function assertOnuIndex(n: unknown): asserts n is number {
  if (!isValidOnuIndex(n)) {
    throw new ZteValidationError([{ param: "onu_index", message: `nomor ONU harus bilangan bulat 1-${MAX_ONU_INDEX}` }]);
  }
}

/** "1.1.1" -> "gpon-olt_1/1/1". */
export function gponOltInterface(pon: string): string {
  return `gpon-olt_${normalizePon(pon)}`;
}

/** ("1/1/1", 5) -> "gpon-onu_1/1/1:5". */
export function gponOnuInterface(pon: string, onuIndex: number): string {
  assertOnuIndex(onuIndex);
  return `gpon-onu_${normalizePon(pon)}:${onuIndex}`;
}
