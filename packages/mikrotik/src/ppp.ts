/**
 * PPP: secret (akun PPPoE pelanggan), sesi aktif, dan profil.
 *
 * Aksi per nama selalu mencari .id lewat `print ?name=` lalu bertindak dengan `=.id=`. Sengaja
 * TIDAK memakai `=numbers=<nama>`: RouterOS membaca koma di `numbers` sebagai daftar, sehingga
 * nama berisi koma bisa mengenai beberapa secret sekaligus.
 */
import type { RouterOsExecutor, RouterOsRecord } from "./command";
import { isSyntheticDryRunId } from "./dry-run";
import { RouterOsArgumentError, RouterOsTrapError } from "./errors";
import { optionalText, parseBool, parseDuration, requireItemId, requireText, yesNo } from "./values";

export type PppService = "any" | "async" | "l2tp" | "ovpn" | "pppoe" | "pptp" | "sstp";

export interface PppSecret {
  id: string;
  name: string;
  service: string;
  profile: string;
  localAddress: string | null;
  remoteAddress: string | null;
  callerId: string | null;
  disabled: boolean;
  comment: string | null;
  lastLoggedOut: string | null;
  lastCallerId: string | null;
  lastDisconnectReason: string | null;
}

export interface PppSecretInput {
  name: string;
  password: string;
  profile: string;
  /** Default "pppoe". */
  service?: PppService;
  comment?: string;
  localAddress?: string;
  remoteAddress?: string;
  callerId?: string;
  disabled?: boolean;
}

/**
 * Perubahan sebagian. String kosong mengosongkan nilai di router (mis. comment).
 * Catatan keselamatan: lapisan pengaman (safety.ts) menolak name, localAddress, remoteAddress dan
 * callerId pada perintah tulis; ERP tidak pernah mengganti nama secret atau mengubah alamatnya.
 */
export interface PppSecretPatch {
  /** Ganti nama (username) secret. */
  name?: string;
  password?: string;
  profile?: string;
  service?: PppService;
  comment?: string;
  localAddress?: string;
  remoteAddress?: string;
  callerId?: string;
  disabled?: boolean;
}

export interface PppActiveSession {
  id: string;
  name: string;
  service: string | null;
  callerId: string | null;
  address: string | null;
  uptime: string | null;
  uptimeSeconds: number | null;
  sessionId: string | null;
  radius: boolean;
}

export interface PppProfile {
  id: string;
  name: string;
  localAddress: string | null;
  remoteAddress: string | null;
  rateLimit: string | null;
  onlyOne: string | null;
  comment: string | null;
  /** Profil bawaan RouterOS (default, default-encryption). */
  isDefault: boolean;
}

/** Password sengaja tidak diminta: daftar secret tidak perlu membawa password pelanggan. */
const SECRET_PROPS = [
  ".id",
  "name",
  "service",
  "profile",
  "local-address",
  "remote-address",
  "caller-id",
  "disabled",
  "comment",
  "last-logged-out",
  "last-caller-id",
  "last-disconnect-reason",
] as const;

const ACTIVE_PROPS = [".id", "name", "service", "caller-id", "address", "uptime", "session-id", "radius"] as const;

const PROFILE_PROPS = [".id", "name", "local-address", "remote-address", "rate-limit", "only-one", "comment", "default"] as const;

function toPppSecret(r: RouterOsRecord): PppSecret {
  return {
    id: r[".id"] ?? "",
    name: r.name ?? "",
    service: r.service ?? "any",
    profile: r.profile ?? "",
    localAddress: optionalText(r["local-address"]),
    remoteAddress: optionalText(r["remote-address"]),
    callerId: optionalText(r["caller-id"]),
    disabled: parseBool(r.disabled),
    comment: optionalText(r.comment),
    lastLoggedOut: optionalText(r["last-logged-out"]),
    lastCallerId: optionalText(r["last-caller-id"]),
    lastDisconnectReason: optionalText(r["last-disconnect-reason"]),
  };
}

function toActiveSession(r: RouterOsRecord): PppActiveSession {
  return {
    id: r[".id"] ?? "",
    name: r.name ?? "",
    service: optionalText(r.service),
    callerId: optionalText(r["caller-id"]),
    address: optionalText(r.address),
    uptime: optionalText(r.uptime),
    uptimeSeconds: parseDuration(r.uptime),
    sessionId: optionalText(r["session-id"]),
    radius: parseBool(r.radius),
  };
}

function toProfile(r: RouterOsRecord): PppProfile {
  return {
    id: r[".id"] ?? "",
    name: r.name ?? "",
    localAddress: optionalText(r["local-address"]),
    remoteAddress: optionalText(r["remote-address"]),
    rateLimit: optionalText(r["rate-limit"]),
    onlyOne: optionalText(r["only-one"]),
    comment: optionalText(r.comment),
    isDefault: parseBool(r.default),
  };
}

function secretAttrs(input: PppSecretPatch): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (input.name !== undefined) attrs.name = requireText(input.name, "Username PPPoE");
  if (input.password !== undefined) attrs.password = input.password;
  if (input.service !== undefined) attrs.service = input.service;
  if (input.profile !== undefined) attrs.profile = requireText(input.profile, "Profil PPP");
  if (input.localAddress !== undefined) attrs["local-address"] = input.localAddress;
  if (input.remoteAddress !== undefined) attrs["remote-address"] = input.remoteAddress;
  if (input.callerId !== undefined) attrs["caller-id"] = input.callerId;
  if (input.comment !== undefined) attrs.comment = input.comment;
  if (input.disabled !== undefined) attrs.disabled = yesNo(input.disabled);
  return attrs;
}

/** Trap RouterOS untuk .id yang sudah tidak ada (mis. sesi berakhir di antara print dan remove). */
export function isNoSuchItemTrap(error: unknown): boolean {
  return error instanceof RouterOsTrapError && /no such item/i.test(error.trapMessage);
}

export class PppSecretApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async list(): Promise<PppSecret[]> {
    const { records } = await this.executor.execute({ command: "/ppp/secret/print", proplist: SECRET_PROPS });
    return records.map(toPppSecret);
  }

  /**
   * SEMUA secret dengan nama persis `name` (RouterOS mengizinkan nama ganda lewat konfigurasi manual).
   * Aksi yang mengubah router wajib memakai ini dan berhenti bila hasilnya lebih dari satu.
   */
  async findAll(name: string): Promise<PppSecret[]> {
    requireText(name, "Username PPPoE");
    const { records } = await this.executor.execute({
      command: "/ppp/secret/print",
      where: { name },
      proplist: SECRET_PROPS,
    });
    // Dicek ulang di sisi klien: jangan pernah bertindak atas item dengan nama lain.
    return records.filter((r) => r.name === name).map(toPppSecret);
  }

  /** Secret pertama dengan nama persis `name`, atau null (tidak mendeteksi nama ganda: pakai findAll). */
  async get(name: string): Promise<PppSecret | null> {
    return (await this.findAll(name))[0] ?? null;
  }

  /** Buat secret baru; mengembalikan .id. Nama yang sudah ada -> RouterOsTrapError. */
  async add(input: PppSecretInput): Promise<string> {
    requireText(input.name, "Username PPPoE");
    requireText(input.profile, "Profil PPP");
    if (typeof input.password !== "string") throw new RouterOsArgumentError("Password PPPoE wajib diisi");
    const attrs = secretAttrs({ ...input, service: input.service ?? "pppoe" });
    const { done } = await this.executor.execute({ command: "/ppp/secret/add", attrs });
    return done.ret ?? "";
  }

  /**
   * Buat secret bila belum ada, atau perbarui yang sudah ada (mis. saat aktivasi ulang).
   *
   * Dry-run tanpa data router (tanpa `readFromRouter`) tidak tahu apakah secret sudah ada: lookup
   * sintetisnya selalu "menemukan" secret. Karena itu pratinjau memakai jalur aktivasi baru
   * (`/ppp/secret/add`, created: true). Pakai `readFromRouter: true` untuk pratinjau sesuai router.
   */
  async upsert(input: PppSecretInput): Promise<{ id: string; created: boolean }> {
    const found = await this.get(input.name);
    const existing = found && !(this.executor.mode === "dry_run" && isSyntheticDryRunId(found.id)) ? found : null;
    if (!existing) return { id: await this.add(input), created: true };
    const { name: _name, ...patch } = input;
    await this.setById(existing.id, { ...patch, service: input.service ?? "pppoe" });
    return { id: existing.id, created: false };
  }

  /** Ubah secret berdasarkan nama. false bila secret tidak ditemukan. */
  async set(name: string, patch: PppSecretPatch): Promise<boolean> {
    const secret = await this.get(name);
    if (!secret) return false;
    await this.setById(secret.id, patch);
    return true;
  }

  /** Ubah secret berdasarkan .id (dari list/get). */
  async setById(id: string, patch: PppSecretPatch): Promise<void> {
    requireItemId(id, ".id secret");
    const attrs = secretAttrs(patch);
    if (Object.keys(attrs).length === 0) throw new RouterOsArgumentError("Tidak ada perubahan untuk secret PPPoE");
    await this.executor.execute({ command: "/ppp/secret/set", attrs: { ".id": id, ...attrs } });
  }

  // Tidak ada remove(): ERP tidak pernah menghapus secret (berhenti = disable + putus sesi), dan
  // lapisan pengaman (safety.ts) menolak /ppp/secret/remove.

  async enable(name: string): Promise<boolean> {
    return this.#byName(name, "/ppp/secret/enable");
  }

  /** Nonaktifkan secret. Sesi yang sedang tersambung tetap jalan sampai diputus. */
  async disable(name: string): Promise<boolean> {
    return this.#byName(name, "/ppp/secret/disable");
  }

  async #byName(name: string, command: string): Promise<boolean> {
    const secret = await this.get(name);
    if (!secret) return false;
    await this.executor.execute({ command, attrs: { ".id": requireItemId(secret.id, ".id secret") } });
    return true;
  }
}

export class PppActiveApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async list(): Promise<PppActiveSession[]> {
    const { records } = await this.executor.execute({ command: "/ppp/active/print", proplist: ACTIVE_PROPS });
    return records.map(toActiveSession);
  }

  /** Sesi aktif milik username tertentu (biasanya 0 atau 1). */
  async findByName(name: string): Promise<PppActiveSession[]> {
    requireText(name, "Username PPPoE");
    const { records } = await this.executor.execute({
      command: "/ppp/active/print",
      where: { name },
      proplist: ACTIVE_PROPS,
    });
    return records.filter((r) => r.name === name).map(toActiveSession);
  }

  /**
   * Putus semua sesi aktif milik username; pelanggan akan dial ulang dan memakai profil terbaru.
   * Mengembalikan jumlah sesi yang diputus.
   */
  async removeByName(name: string): Promise<number> {
    const sessions = await this.findByName(name);
    let removed = 0;
    for (const session of sessions) {
      if (!session.id) continue;
      const id = requireItemId(session.id, ".id sesi aktif");
      try {
        await this.executor.execute({ command: "/ppp/active/remove", attrs: { ".id": id } });
        removed++;
      } catch (error) {
        // Sesi sudah berakhir sendiri di antara print dan remove: hasil akhirnya sama.
        if (!isNoSuchItemTrap(error)) throw error;
      }
    }
    return removed;
  }
}

export class PppProfileApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async list(): Promise<PppProfile[]> {
    const { records } = await this.executor.execute({ command: "/ppp/profile/print", proplist: PROFILE_PROPS });
    return records.map(toProfile);
  }
}
