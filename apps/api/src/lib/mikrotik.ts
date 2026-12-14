/**
 * Helper router MikroTik untuk API: bentuk respons tanpa rahasia, opsi koneksi (password didekripsi
 * hanya di memori), pengaturan "mikrotik", dan pemilihan router PPPoE.
 *
 * API hanya membuka koneksi untuk perintah BACA (tes koneksi, rekonsiliasi) ke router yang sudah
 * terdaftar; semua perintah tulis dijalankan worker lewat antrean jaringan.
 */
import { DEFAULT_ISOLATE_PROFILE, DEFAULT_MIKROTIK_SETTINGS, pickPppoeRouter, type MikrotikSettings, type RouterPick } from "@omvi/core";
import { asc, networkDevices } from "@omvi/db";
import type { RouterOsConnectOptions } from "@omvi/mikrotik";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { env } from "../env";
import { getSettingOrDefault } from "../routes/settings";
import { createSecretBox, isSet } from "./secrets";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

export type RouterRow = typeof networkDevices.$inferSelect;

/** Router untuk respons API: kolom …Enc TIDAK pernah dikirim, cukup penanda sudah diisi. */
export function routerPublic({ passwordEnc, snmpCommunityEnc, ...rest }: RouterRow) {
  return { ...rest, hasPassword: isSet(passwordEnc), hasSnmpCommunity: isSet(snmpCommunityEnc) };
}

export interface ConnectionTimeouts {
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

/** Opsi koneksi RouterOS dari data router. Kredensial belum lengkap -> 400. */
export function routerConnection(row: RouterRow, timeouts: ConnectionTimeouts = {}): RouterOsConnectOptions {
  if (!row.username || !isSet(row.passwordEnc)) {
    throw new HTTPException(400, { message: `Username/password API router '${row.name}' belum diisi` });
  }
  let password: string;
  try {
    password = box.decrypt(row.passwordEnc!);
  } catch {
    throw new HTTPException(400, { message: `Password router '${row.name}' tidak bisa dibaca (kunci enkripsi berbeda?). Isi ulang password.` });
  }
  return {
    host: row.host,
    port: row.apiPort,
    tls: row.apiTls ? (row.tlsFingerprint ? { fingerprint256: row.tlsFingerprint } : true) : false,
    username: row.username,
    password,
    connectTimeoutMs: timeouts.connectTimeoutMs ?? 8_000,
    commandTimeoutMs: timeouts.commandTimeoutMs ?? 15_000,
  };
}

/** Pengaturan "mikrotik"; belum di-seed = bawaan aman (dry-run). */
export function mikrotikSettings(): Promise<MikrotikSettings> {
  return getSettingOrDefault("mikrotik", { ...DEFAULT_MIKROTIK_SETTINGS });
}

/** Nama profil PPP isolir dari pengaturan "isolation". */
export async function isolateProfileSetting(): Promise<string> {
  const isolation = await getSettingOrDefault("isolation", {
    mode: "manual",
    isolateProfile: DEFAULT_ISOLATE_PROFILE,
    graceDays: 0,
    graceMonths: 3,
    runAt: "00:05",
  });
  return isolation.isolateProfile;
}

export async function listRouters(): Promise<RouterRow[]> {
  return db.select().from(networkDevices).orderBy(asc(networkDevices.name));
}

/** Router PPPoE yang akan dipakai worker (router bawaan atau satu-satunya router PPPoE aktif). */
export async function resolvePppoeRouter(settings?: MikrotikSettings): Promise<RouterPick<RouterRow>> {
  const s = settings ?? (await mikrotikSettings());
  return pickPppoeRouter(await listRouters(), s.defaultRouterId);
}
