/**
 * Kunci penyimpanan impor. Kunci dasarnya TERTUTUP: simulasi selalu boleh, tetapi menyimpan hanya saat owner membukanya
 * (dibuka 4 jam lalu menutup sendiri). Disimpan di baris pengaturan tersembunyi (SHEET_IMPORT_LOCK_SETTING_KEY): tidak
 * ikut GET /api/settings dan tidak bisa ditulis lewat PUT /api/settings/:key (kuncinya bukan bagian SETTING_SCHEMAS).
 * Pemeriksaan penentu dilakukan DI DALAM transaksi penyimpanan.
 */
import { SHEET_IMPORT_LIMITS, SHEET_IMPORT_LOCK_SETTING_KEY, type LockState } from "@omvi/core";
import { eq, settings, type DbOrTx } from "@omvi/db";

interface StoredLock {
  applyEnabled: boolean;
  openUntil: string | null;
  changedAt: string | null;
  changedBy: string | null;
}

function parse(value: unknown): StoredLock {
  const v = (value && typeof value === "object" ? value : {}) as Partial<StoredLock>;
  return {
    applyEnabled: v.applyEnabled === true,
    openUntil: typeof v.openUntil === "string" ? v.openUntil : null,
    changedAt: typeof v.changedAt === "string" ? v.changedAt : null,
    changedBy: typeof v.changedBy === "string" ? v.changedBy : null,
  };
}

function view(stored: StoredLock, nowMs: number): LockState {
  const until = stored.openUntil ? Date.parse(stored.openUntil) : Number.NaN;
  const open = stored.applyEnabled && Number.isFinite(until) && until > nowMs;
  return { applyEnabled: open, openUntil: open ? stored.openUntil : null, changedAt: stored.changedAt };
}

/** Keadaan kunci saat ini (terbuka hanya bila belum lewat batas waktunya). */
export async function readLock(tx: DbOrTx, nowMs: number): Promise<LockState> {
  const [row] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, SHEET_IMPORT_LOCK_SETTING_KEY));
  return view(parse(row?.value), nowMs);
}

/**
 * Siapa boleh mengubah kunci (keputusan owner #2 dan #7): hanya peran owner, baik membuka maupun menutup. Super admin
 * hanya melihat statusnya. Membuka kunci juga butuh login yang masih segar (kurang dari 8 jam); menutup tidak, supaya
 * owner dengan login lama tetap bisa mengunci lagi. Null bila boleh. Dipanggil SETELAH badan divalidasi: probe `{}` dari
 * super admin di tes matriks otorisasi harus 400, bukan 403.
 */
export function lockChangeDenial(user: { roles: readonly string[] }, applyEnabled: boolean, authCreatedAtMs: number, nowMs: number): "owner_only" | "reauth_required" | null {
  if (!user.roles.includes("owner")) return "owner_only";
  if (applyEnabled && nowMs - authCreatedAtMs > SHEET_IMPORT_LIMITS.freshSessionMs) return "reauth_required";
  return null;
}

/** Buka (4 jam) atau tutup kunci. Pemanggil menulis audit. */
export async function writeLock(tx: DbOrTx, applyEnabled: boolean, userId: string, nowMs: number): Promise<LockState> {
  const stored: StoredLock = {
    applyEnabled,
    openUntil: applyEnabled ? new Date(nowMs + SHEET_IMPORT_LIMITS.lockOpenMs).toISOString() : null,
    changedAt: new Date(nowMs).toISOString(),
    changedBy: userId,
  };
  await tx
    .insert(settings)
    .values({ key: SHEET_IMPORT_LOCK_SETTING_KEY, value: stored, updatedBy: userId })
    .onConflictDoUpdate({ target: settings.key, set: { value: stored, updatedBy: userId, updatedAt: new Date() } });
  return view(stored, nowMs);
}
