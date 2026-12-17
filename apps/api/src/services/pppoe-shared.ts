/**
 * Password PPPoE bersama (keputusan pemilik #40a): satu password untuk semua pelanggan.
 *
 * - Mode ada di pengaturan "pppoe" (bawaan "shared"); password bersama terenkripsi di baris pengaturan
 *   tersembunyi PPPOE_SHARED_KEY (tidak ada di SETTING_SCHEMAS, tidak ikut GET /settings).
 * - Layanan baru menyimpan SALINAN terenkripsi password bersama di kolomnya sendiri, sehingga ONU
 *   (template provisioning) dan sinkron secret MikroTik tetap memakai password milik layanan.
 * - Tidak pernah diam-diam membuat password acak di mode bersama: password belum diisi -> layanan menunggu
 *   boleh dibuat, tetapi aktivasi/provisioning ditolak dengan pesan yang menunjuk ke Pengaturan.
 */
import {
  DEFAULT_PPPOE_SETTINGS,
  PPPOE_SHARED_KEY,
  PPPOE_SHARED_MISSING_MESSAGE,
  pppoeSettingsSchema,
  type PppoeMode,
  type PppoeSharedFacts,
  type PppoeSharedRecord,
} from "@omvi/core";
import { and, eq, inArray, isSet, settings, subscriptions, type DbOrTx } from "@omvi/db";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { env } from "../env";
import { createSecretBox } from "../lib/secrets";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

/** Mode password PPPoE saat ini (bawaan "shared" bila pengaturan belum ada atau rusak). */
export async function getPppoeMode(tx: DbOrTx = db): Promise<PppoeMode> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, "pppoe"));
  const parsed = pppoeSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data.mode : DEFAULT_PPPOE_SETTINGS.mode;
}

/** Password bersama terenkripsi (null bila belum diisi). */
export async function getSharedPasswordEnc(tx: DbOrTx = db): Promise<string | null> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, PPPOE_SHARED_KEY));
  const value = row?.value as Partial<PppoeSharedRecord> | undefined;
  return value?.passwordEnc?.trim() ? value.passwordEnc : null;
}

export async function hasSharedPassword(tx: DbOrTx = db): Promise<boolean> {
  return (await getSharedPasswordEnc(tx)) !== null;
}

/** Simpan password bersama terenkripsi. Pemanggil bertanggung jawab atas audit (TANPA nilai). */
export async function storeSharedPassword(tx: DbOrTx, password: string, userId: string): Promise<void> {
  const value: PppoeSharedRecord = { passwordEnc: box.encrypt(password), updatedAt: new Date().toISOString() };
  await tx
    .insert(settings)
    .values({ key: PPPOE_SHARED_KEY, value, updatedBy: userId })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: userId, updatedAt: new Date() } });
}

export async function sharedPasswordUpdatedAt(tx: DbOrTx = db): Promise<string | null> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, PPPOE_SHARED_KEY));
  const value = row?.value as Partial<PppoeSharedRecord> | undefined;
  return value?.updatedAt ?? null;
}

/**
 * Password awal layanan baru. Mode bersama: salinan password bersama (null bila belum diisi dan layanan
 * masih "Menunggu pasang"; layanan yang langsung aktif ditolak 409). Mode unik: kembalikan undefined supaya
 * pemanggil memakai alur lama (password yang diketik atau dibuat sistem).
 */
export async function sharedPasswordForNewSubscription(
  tx: DbOrTx,
  opts: { status: string; explicitPassword?: string | null },
): Promise<{ mode: "shared"; enc: string | null } | { mode: "unique" }> {
  const mode = await getPppoeMode(tx);
  if (mode === "unique") return { mode };
  if (opts.explicitPassword) {
    throw new HTTPException(400, {
      message: "Mode password PPPoE bersama aktif: password layanan tidak diisi manual. Ubah password bersama di Pengaturan > Password PPPoE",
    });
  }
  const shared = await getSharedPasswordEnc(tx);
  if (!shared && opts.status !== "pending_install") throw new HTTPException(409, { message: PPPOE_SHARED_MISSING_MESSAGE });
  // Salinan baru (IV baru) agar kolom layanan tidak berbagi ciphertext dengan baris pengaturan
  return { mode: "shared", enc: shared ? box.encrypt(box.decrypt(shared)) : null };
}

/**
 * Dipanggil sebelum layanan "Menunggu pasang" menjadi aktif (validasi WO PSB, ubah status manual). Mode bersama:
 * password bersama wajib sudah diisi (409 bila belum) dan menjadi password layanan (belum ada di perangkat,
 * jadi aman diselaraskan). Mengembalikan kolom yang perlu ditulis, atau null bila tidak ada perubahan.
 *
 * Layanan yang ONU-nya sudah diprovisioning (onuIndex terisi) TIDAK ditimpa: ONU sudah memakai password
 * bersama pada saat itu, jadi menimpanya dengan nilai bersama yang sekarang (mungkin sudah diganti) membuat
 * secret MikroTik berbeda dari ONU tanpa penanda. Selisihnya tampil di kesiapan go-live (mismatchCount).
 */
export async function passwordColumnsForActivation(
  tx: DbOrTx,
  sub: { pppoePasswordEnc: string | null; onuIndex?: number | null },
): Promise<{ pppoePasswordEnc: string; pppoePasswordRotatedAt: Date } | null> {
  const mode = await getPppoeMode(tx);
  if (mode === "unique") return null;
  const shared = await getSharedPasswordEnc(tx);
  if (!shared) throw new HTTPException(409, { message: PPPOE_SHARED_MISSING_MESSAGE });
  const plain = box.decrypt(shared);
  if (sub.pppoePasswordEnc && sub.onuIndex != null) return null;
  if (sub.pppoePasswordEnc && safeDecrypt(sub.pppoePasswordEnc) === plain) return null;
  return { pppoePasswordEnc: box.encrypt(plain), pppoePasswordRotatedAt: new Date() };
}

/**
 * Password yang dipakai provisioning ONU. Mode bersama + layanan belum aktif: password bersama (layanan
 * diselaraskan saat aktivasi). Lainnya: password tersimpan milik layanan.
 */
export async function provisioningPasswordEnc(tx: DbOrTx, sub: { status: string; pppoePasswordEnc: string | null }): Promise<string> {
  const mode = await getPppoeMode(tx);
  if (mode === "shared" && sub.status === "pending_install") {
    const shared = await getSharedPasswordEnc(tx);
    if (!shared) throw new HTTPException(409, { message: PPPOE_SHARED_MISSING_MESSAGE });
    return shared;
  }
  if (!sub.pppoePasswordEnc) {
    throw new HTTPException(409, {
      message:
        mode === "shared"
          ? "Layanan ini belum punya password PPPoE tersimpan. Isi password bersama di Pengaturan > Password PPPoE lalu minta owner/super admin menyetel password layanan"
          : "Layanan belum punya password PPPoE buatan sistem. Buat dulu di profil pelanggan (Buat ulang password)",
    });
  }
  return sub.pppoePasswordEnc;
}

function safeDecrypt(enc: string): string | null {
  try {
    return box.decrypt(enc);
  } catch {
    return null;
  }
}

/** Fakta kesiapan go-live: tanpa nilai password. */
export async function collectPppoeSharedFacts(): Promise<PppoeSharedFacts> {
  const mode = await getPppoeMode();
  const sharedEnc = await getSharedPasswordEnc();
  const shared = sharedEnc ? safeDecrypt(sharedEnc) : null;
  const rows = await db
    .select({ enc: subscriptions.pppoePasswordEnc })
    .from(subscriptions)
    .where(and(inArray(subscriptions.status, ["active", "isolated", "suspended"])));
  let mismatchCount = 0;
  let withoutPasswordCount = 0;
  for (const row of rows) {
    if (!isSet(row.enc)) {
      withoutPasswordCount++;
      continue;
    }
    if (shared !== null && safeDecrypt(row.enc!) !== shared) mismatchCount++;
  }
  return { mode, hasSharedPassword: shared !== null, mismatchCount, withoutPasswordCount };
}
