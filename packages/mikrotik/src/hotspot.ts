/** User hotspot (dasar voucher hotspot, lihat voucher-actions.ts). Aksi per nama memakai .id, sama seperti PPP. */
import type { RouterOsExecutor, RouterOsRecord } from "./command";
import { RouterOsArgumentError } from "./errors";
import { optionalText, parseBool, parseNumber, requireItemId, requireText, yesNo } from "./values";

export interface HotspotUser {
  id: string;
  name: string;
  server: string | null;
  profile: string | null;
  /** Batas waktu pakai, format RouterOS (mis. "1d", "3h"). */
  limitUptime: string | null;
  limitBytesTotal: number | null;
  uptime: string | null;
  bytesIn: number | null;
  bytesOut: number | null;
  disabled: boolean;
  comment: string | null;
}

export interface HotspotUserInput {
  name: string;
  password?: string;
  profile?: string;
  /** Default RouterOS: "all". */
  server?: string;
  limitUptime?: string;
  limitBytesTotal?: number;
  comment?: string;
  disabled?: boolean;
}

/** Password tidak diminta dari router. */
const HOTSPOT_USER_PROPS = [
  ".id",
  "name",
  "server",
  "profile",
  "limit-uptime",
  "limit-bytes-total",
  "uptime",
  "bytes-in",
  "bytes-out",
  "disabled",
  "comment",
] as const;

function toHotspotUser(r: RouterOsRecord): HotspotUser {
  return {
    id: r[".id"] ?? "",
    name: r.name ?? "",
    server: optionalText(r.server),
    profile: optionalText(r.profile),
    limitUptime: optionalText(r["limit-uptime"]),
    limitBytesTotal: parseNumber(r["limit-bytes-total"]),
    uptime: optionalText(r.uptime),
    bytesIn: parseNumber(r["bytes-in"]),
    bytesOut: parseNumber(r["bytes-out"]),
    disabled: parseBool(r.disabled),
    comment: optionalText(r.comment),
  };
}

export class HotspotUserApi {
  constructor(private readonly executor: RouterOsExecutor) {}

  async list(): Promise<HotspotUser[]> {
    const { records } = await this.executor.execute({ command: "/ip/hotspot/user/print", proplist: HOTSPOT_USER_PROPS });
    return records.map(toHotspotUser);
  }

  /**
   * User bernama persis `name`, atau null. Nama user hotspot unik PER SERVER, bukan per router:
   * bila nama itu ada di beberapa server, `server` wajib disebut (tanpanya -> RouterOsArgumentError),
   * agar tidak pernah bertindak atas user milik server lain.
   */
  async get(name: string, server?: string): Promise<HotspotUser | null> {
    const where: Record<string, string> = { name: requireText(name, "Nama user hotspot") };
    if (server !== undefined) where.server = requireText(server, "Server hotspot");
    const { records } = await this.executor.execute({
      command: "/ip/hotspot/user/print",
      where,
      proplist: HOTSPOT_USER_PROPS,
    });
    // Dicek ulang di sisi klien: jangan pernah bertindak atas item dengan nama/server lain.
    const matches = records.filter((r) => r.name === name && (server === undefined || r.server === server));
    if (matches.length > 1) {
      throw new RouterOsArgumentError(
        server === undefined
          ? `User hotspot '${name}' ada di beberapa server; sebutkan servernya`
          : `Ada lebih dari satu user hotspot '${name}' di server '${server}'`,
      );
    }
    return matches[0] ? toHotspotUser(matches[0]) : null;
  }

  /** Tambah user; mengembalikan .id. Nama yang sudah ada -> RouterOsTrapError. */
  async add(input: HotspotUserInput): Promise<string> {
    const attrs: Record<string, string> = { name: requireText(input.name, "Nama user hotspot") };
    if (input.password !== undefined) attrs.password = input.password;
    if (input.profile !== undefined) attrs.profile = input.profile;
    if (input.server !== undefined) attrs.server = input.server;
    if (input.limitUptime !== undefined) attrs["limit-uptime"] = input.limitUptime;
    if (input.limitBytesTotal !== undefined) {
      if (!Number.isInteger(input.limitBytesTotal) || input.limitBytesTotal < 0) {
        throw new RouterOsArgumentError("Batas kuota hotspot harus bilangan bulat >= 0");
      }
      attrs["limit-bytes-total"] = String(input.limitBytesTotal);
    }
    if (input.comment !== undefined) attrs.comment = input.comment;
    if (input.disabled !== undefined) attrs.disabled = yesNo(input.disabled);
    const { done } = await this.executor.execute({ command: "/ip/hotspot/user/add", attrs });
    return done.ret ?? "";
  }

  /**
   * Nonaktifkan user. false bila tidak ditemukan. Nama ganda di beberapa server tanpa `server` -> error.
   * Kepemilikan (komentar "omvi-v:") diperiksa pemanggil (voucher-actions.ts), bukan di sini.
   */
  async disable(name: string, server?: string): Promise<boolean> {
    const user = await this.get(name, server);
    if (!user) return false;
    const id = requireItemId(user.id, ".id user hotspot");
    await this.executor.execute({ command: "/ip/hotspot/user/disable", attrs: { ".id": id } });
    return true;
  }

  /**
   * Hapus user. Hanya dipakai untuk voucher ERP yang belum terjual/dipakai (voucher-actions.ts memeriksa
   * komentar penanda lebih dulu). false bila tidak ditemukan.
   */
  async remove(name: string, server?: string): Promise<boolean> {
    const user = await this.get(name, server);
    if (!user) return false;
    const id = requireItemId(user.id, ".id user hotspot");
    await this.executor.execute({ command: "/ip/hotspot/user/remove", attrs: { ".id": id } });
    return true;
  }
}
