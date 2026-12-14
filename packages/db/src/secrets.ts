/**
 * Enkripsi kredensial (password OLT/MikroTik, SNMP community, password PPPoE, superadmin ONT)
 * dengan AES-256-GCM. Format: "v1:<iv>:<tag>:<ciphertext>" (base64url).
 *
 * Dipakai bersama oleh API dan skrip migrasi supaya data yang ditulis skrip bisa dibaca API.
 * Sengaja tidak di packages/core: core harus bebas dari API Node (node:crypto).
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";

export function createSecretBox(keyBase64: string) {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("Kunci enkripsi harus 32 byte");

  return {
    encrypt(plain: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
    },
    decrypt(boxed: string): string {
      const [version, iv, tag, ct] = boxed.split(":");
      if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Format data terenkripsi tidak dikenal");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}

export type SecretBox = ReturnType<typeof createSecretBox>;

/** Untuk respons API: jangan pernah kirim isi rahasia, cukup tanda sudah diisi atau belum. */
export const isSet = (v: string | null | undefined) => typeof v === "string" && v.length > 0;
