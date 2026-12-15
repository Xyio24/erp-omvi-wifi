/**
 * Aksi voucher hotspot tingkat tinggi (antrean "hotspot-actions"): kirim voucher ke router, tarik
 * (nonaktifkan/hapus) voucher, dan baca pemakaian. Aturan keselamatan (sama semangatnya dengan ppp-actions):
 *
 * - Hanya user hotspot bertanda komentar "omvi-v:<kode batch>" yang pernah diubah. User tanpa penanda
 *   TIDAK disentuh; nama yang sudah dipakai user non-ERP dilaporkan sebagai "conflict" tanpa menulis apa pun.
 * - Penulisan add dibatasi lapisan pengaman (safety.ts): komentar penanda wajib ada.
 * - Pencarian user selalu menyebut server hotspot ("all" bila tidak diisi), jadi nama yang sama di server lain
 *   tidak pernah ikut tersentuh.
 * - Hasil tulis dibaca ulang dan dicocokkan (verified) pada mode live.
 * - Voucher yang belum terjual dan belum pernah dipakai boleh dihapus dari router; selain itu hanya dinonaktifkan
 *   (riwayat pemakaian tetap ada di router).
 * - Error koneksi (router mati, timeout) dilempar ulang supaya job dicoba lagi; error per item dilaporkan per voucher.
 *
 * Dry-run tanpa data router (DryRunExecutor tanpa `reads`): daftar user kosong -> semua voucher "akan ditambahkan";
 * lookup sintetis (id "*DRY…") dianggap ada dan milik ERP, seperti pada aksi PPPoE.
 */
import { isSyntheticDryRunId } from "./dry-run";
import { describeError, RouterOsError, RouterOsTrapError } from "./errors";
import type { HotspotUser, HotspotUserApi } from "./hotspot";
import { HOTSPOT_VOUCHER_PREFIX } from "./safety";
import { parseDuration } from "./values";

/** Bagian MikrotikApi yang dibutuhkan aksi voucher. */
export interface VoucherActionTarget {
  readonly hotspotUser: HotspotUserApi;
  readonly dryRun: boolean;
}

export interface VoucherSpec {
  /** Nama user hotspot = kode voucher. */
  name: string;
  password: string;
  profile: string;
  /** null = "all". */
  server: string | null;
  limitUptime: string | null;
  limitBytesTotal: number | null;
  /** "omvi-v:<kode batch>". */
  comment: string;
}

export type VoucherSyncStatus = "added" | "exists" | "conflict" | "failed";

export interface VoucherSyncItem {
  name: string;
  status: VoucherSyncStatus;
  detail: string;
  /** Sudah dibaca ulang dari router dan cocok (hanya live; "exists" yang cocok juga true). */
  verified: boolean;
}

const DEFAULT_SERVER = "all";

export function isManagedVoucherUser(user: Pick<HotspotUser, "comment">): boolean {
  return typeof user.comment === "string" && user.comment.startsWith(HOTSPOT_VOUCHER_PREFIX) && user.comment.length > HOTSPOT_VOUCHER_PREFIX.length;
}

function userKey(name: string, server: string | null | undefined): string {
  return `${name}\u0000${server ?? DEFAULT_SERVER}`;
}

/** Kode error yang layak dicoba ulang oleh job (router tidak terjangkau). */
export function isTransientVoucherError(e: unknown): boolean {
  if (!(e instanceof RouterOsError)) return false;
  return e.code === "connection_failed" || e.code === "timeout" || e.code === "disconnected" || e.code === "fatal" || e.code === "rate_limited";
}

/** Semua user hotspot di router yang bertanda voucher ERP. */
export async function listVoucherUsers(api: VoucherActionTarget): Promise<HotspotUser[]> {
  return (await api.hotspotUser.list()).filter(isManagedVoucherUser);
}

function sameLimits(user: HotspotUser, spec: VoucherSpec): boolean {
  const wantUptime = spec.limitUptime ? parseDuration(spec.limitUptime) : null;
  const haveUptime = user.limitUptime ? parseDuration(user.limitUptime) : null;
  if ((wantUptime ?? 0) !== (haveUptime ?? 0)) return false;
  return (spec.limitBytesTotal ?? 0) === (user.limitBytesTotal ?? 0);
}

function matchesSpec(user: HotspotUser, spec: VoucherSpec): boolean {
  return (
    isManagedVoucherUser(user) &&
    user.comment === spec.comment &&
    (user.profile ?? "default") === spec.profile &&
    (user.server ?? DEFAULT_SERVER) === (spec.server ?? DEFAULT_SERVER) &&
    sameLimits(user, spec) &&
    !user.disabled
  );
}

/**
 * Tambahkan voucher ke router. `existing` = hasil list() router SEBELUM menulis (satu pembacaan untuk seluruh
 * batch). Voucher yang sudah ada dengan penanda & isi yang sama dianggap berhasil ("exists", aman dijalankan ulang);
 * nama yang dipakai user lain -> "conflict" tanpa menulis.
 */
export async function addVouchers(api: VoucherActionTarget, specs: readonly VoucherSpec[], existing: readonly HotspotUser[]): Promise<VoucherSyncItem[]> {
  const byKey = new Map<string, HotspotUser>();
  for (const u of existing) byKey.set(userKey(u.name, u.server), u);
  const out: VoucherSyncItem[] = [];
  for (const spec of specs) {
    const found = byKey.get(userKey(spec.name, spec.server));
    if (found) {
      if (matchesSpec(found, spec)) out.push({ name: spec.name, status: "exists", detail: "sudah ada di router dan sesuai", verified: true });
      else if (isManagedVoucherUser(found)) {
        out.push({ name: spec.name, status: "conflict", detail: "kode sudah dipakai voucher ERP lain di router (atau isinya berbeda)", verified: false });
      } else {
        out.push({ name: spec.name, status: "conflict", detail: "kode sudah dipakai user hotspot non-ERP; tidak disentuh", verified: false });
      }
      continue;
    }
    try {
      await api.hotspotUser.add({
        name: spec.name,
        password: spec.password,
        profile: spec.profile,
        ...(spec.server ? { server: spec.server } : {}),
        ...(spec.limitUptime ? { limitUptime: spec.limitUptime } : {}),
        ...(spec.limitBytesTotal ? { limitBytesTotal: spec.limitBytesTotal } : {}),
        comment: spec.comment,
      });
      out.push({ name: spec.name, status: "added", detail: api.dryRun ? "akan ditambahkan (dry-run)" : "ditambahkan", verified: false });
    } catch (e) {
      if (isTransientVoucherError(e)) throw e;
      const detail = e instanceof RouterOsTrapError ? `ditolak router: ${describeError(e)}` : describeError(e);
      out.push({ name: spec.name, status: "failed", detail, verified: false });
    }
  }
  return out;
}

/**
 * Baca ulang router dan cocokkan voucher yang baru ditambahkan (nama, penanda, profil, batas). Hanya bermakna pada
 * mode live; dry-run tidak punya data router. Mengembalikan nama voucher yang terverifikasi.
 */
export async function verifyVouchers(api: VoucherActionTarget, specs: readonly VoucherSpec[]): Promise<Set<string>> {
  const users = await listVoucherUsers(api);
  const byKey = new Map<string, HotspotUser>();
  for (const u of users) byKey.set(userKey(u.name, u.server), u);
  const ok = new Set<string>();
  for (const spec of specs) {
    const found = byKey.get(userKey(spec.name, spec.server));
    if (found && matchesSpec(found, spec)) ok.add(spec.name);
  }
  return ok;
}

export type VoucherRetireStatus = "removed" | "disabled" | "unchanged" | "not_found" | "not_managed" | "failed";

export interface VoucherRetireResult {
  name: string;
  status: VoucherRetireStatus;
  detail: string;
  verified: boolean;
}

export interface VoucherRetireInput {
  name: string;
  server: string | null;
  /** Voucher belum pernah terjual -> boleh dihapus bila juga belum pernah dipakai. */
  unsold: boolean;
}

/**
 * Tarik satu voucher dari router: hapus bila belum terjual DAN belum pernah dipakai (uptime & byte 0),
 * selain itu nonaktifkan. User tanpa penanda ERP tidak disentuh.
 */
export async function retireVoucher(api: VoucherActionTarget, input: VoucherRetireInput): Promise<VoucherRetireResult> {
  const server = input.server ?? DEFAULT_SERVER;
  const base = { name: input.name };
  let user: HotspotUser | null;
  try {
    user = await api.hotspotUser.get(input.name, server);
  } catch (e) {
    if (isTransientVoucherError(e)) throw e;
    return { ...base, status: "failed", detail: describeError(e), verified: false };
  }
  if (!user) return { ...base, status: "not_found", detail: "tidak ada di router", verified: true };
  const synthetic = isSyntheticDryRunId(user.id);
  if (!synthetic && !isManagedVoucherUser(user)) {
    return { ...base, status: "not_managed", detail: "user di router tidak bertanda voucher ERP; tidak disentuh", verified: false };
  }
  const uptime = user.uptime ? (parseDuration(user.uptime) ?? 0) : 0;
  const untouched = uptime === 0 && (user.bytesIn ?? 0) + (user.bytesOut ?? 0) === 0;
  const remove = input.unsold && untouched;

  try {
    if (remove) {
      await api.hotspotUser.remove(input.name, server);
    } else if (!user.disabled || synthetic) {
      await api.hotspotUser.disable(input.name, server);
    } else {
      return { ...base, status: "unchanged", detail: "sudah nonaktif di router", verified: true };
    }
  } catch (e) {
    if (isTransientVoucherError(e)) throw e;
    return { ...base, status: "failed", detail: describeError(e), verified: false };
  }

  let verified = false;
  if (!api.dryRun) {
    const after = await api.hotspotUser.get(input.name, server);
    verified = remove ? after === null : after !== null && after.disabled;
    if (!verified) {
      return { ...base, status: "failed", detail: "hasil tulis tidak cocok saat dibaca ulang dari router", verified: false };
    }
  }
  return remove
    ? { ...base, status: "removed", detail: api.dryRun ? "akan dihapus dari router (dry-run)" : "dihapus dari router", verified }
    : { ...base, status: "disabled", detail: api.dryRun ? "akan dinonaktifkan di router (dry-run)" : "dinonaktifkan di router", verified };
}

export interface VoucherUsageRecord {
  name: string;
  server: string | null;
  uptimeSec: number | null;
  bytes: number | null;
  disabled: boolean;
}

/** Pemakaian (uptime & byte) semua voucher ERP di router. Hanya membaca. */
export async function readVoucherUsage(api: VoucherActionTarget): Promise<VoucherUsageRecord[]> {
  return (await listVoucherUsers(api)).map((u) => ({
    name: u.name,
    server: u.server,
    uptimeSec: u.uptime ? parseDuration(u.uptime) : null,
    bytes: u.bytesIn === null && u.bytesOut === null ? null : (u.bytesIn ?? 0) + (u.bytesOut ?? 0),
    disabled: u.disabled,
  }));
}
