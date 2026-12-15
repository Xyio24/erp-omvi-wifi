/**
 * Hash kode voucher untuk pencarian & keunikan tanpa membuka kode terenkripsi.
 * HMAC-SHA256 dengan kunci turunan OMVI_ENCRYPTION_KEY: tanpa kunci, hash dari database tidak bisa dipakai
 * menebak kode (ruang kode kecil, hash polos akan mudah ditebak). Rotasi kunci menghitung ulang hash
 * (lib/key-rotation.ts), karena kunci hash ikut berubah.
 */
import { createHmac } from "node:crypto";
import { normalizeVoucherCode } from "@omvi/core";

export function voucherCodeHash(encryptionKeyBase64: string, code: string): string {
  const key = Buffer.from(encryptionKeyBase64, "base64");
  if (key.length !== 32) throw new Error("Kunci enkripsi harus 32 byte");
  return createHmac("sha256", key).update(`omvi-hotspot-voucher-v1:${normalizeVoucherCode(code)}`).digest("hex");
}
