import { ODP_PORT_COUNT, parseTopologyCode } from "../topology";
import type { CustomerIdContext, CustomerIdStrategy } from "./types";

/**
 * Skema ID lama OMVI NET (porting rumus "Form Input Pelanggan Baru"!D20):
 *   SUBSTITUTE(REGEXEXTRACT(ODP, "\d+(?:\.\d+)*"), ".", "") & PORT
 *   "DENG 1.1.1.1.3" + port 7 -> "111137"
 *
 * ID ini juga dipakai sebagai username PPPoE dan description ONU di OLT,
 * jadi sekali terbit TIDAK BOLEH berubah walaupun pelanggan pindah ODP.
 */
const NUMERIC_PART = /\d+(?:\.\d+)*/;
/** Bagian angka setelah singkatan area: "XY1 2.1.3.2.1" -> "2.1.3.2.1". */
const CODE_NUMERIC_SUFFIX = /^[A-Za-z][A-Za-z0-9]*\s+(\d+(?:\.\d+)*)$/;

/**
 * Angka kode ODP. Untuk singkatan huruf saja hasilnya sama persis dengan rumus sheet;
 * singkatan yang mengandung angka (mis. "XY1") tidak ikut terbawa ke ID.
 */
function odpNumericPart(odpCode: string): string | null {
  const trimmed = odpCode.trim();
  return CODE_NUMERIC_SUFFIX.exec(trimmed)?.[1] ?? NUMERIC_PART.exec(trimmed)?.[0] ?? null;
}

export const legacyOdpPortStrategy: CustomerIdStrategy = {
  key: "legacy-odp-port",
  label: "Skema lama (angka kode ODP + port)",
  description: "Contoh: ODP DENG 1.1.1.1.3 port 7 menjadi 111137. Sama seperti spreadsheet.",

  generate(ctx: CustomerIdContext): string {
    if (!Number.isInteger(ctx.odpPort) || ctx.odpPort < 1 || ctx.odpPort > ODP_PORT_COUNT) {
      throw new Error(`Port ODP harus 1-${ODP_PORT_COUNT}, didapat: ${ctx.odpPort}`);
    }
    const digits = odpNumericPart(ctx.odpCode);
    if (!digits) throw new Error(`Kode ODP tidak mengandung angka: ${ctx.odpCode}`);
    return digits.replaceAll(".", "") + String(ctx.odpPort);
  },

  warnings(ctx: CustomerIdContext): string[] {
    const out: string[] = [];
    try {
      const parsed = parseTopologyCode(ctx.odpCode);
      const pon = parsed.ponCode.split(".").map(Number);
      if (pon.some((n) => n > 9)) {
        out.push(
          `Kode PON ${parsed.ponCode} memiliki komponen 2 digit. ID skema lama bisa ambigu ` +
            `(mis. 1/1/11 dan 1/11/1 sama-sama "1111"). Pertimbangkan mengaktifkan format ID baru.`,
        );
      }
    } catch {
      out.push(`Kode ODP "${ctx.odpCode}" tidak mengikuti pola standar; ID tetap dibuat dari angka di dalamnya.`);
    }
    return out;
  },
};
