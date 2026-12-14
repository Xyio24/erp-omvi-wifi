/**
 * Validasi ketat parameter provisioning ONU. Setiap nilai menjadi SATU token di baris perintah
 * CLI ZTE, sehingga yang ditolak (bukan diperbaiki diam-diam):
 *  - baris baru / CR      -> menyisipkan perintah baru (command injection)
 *  - "?"                  -> memicu bantuan CLI di tengah perintah
 *  - spasi & tab          -> menambah argumen ke perintah
 *  - karakter kontrol lain (Ctrl-Z = end, Ctrl-C, Ctrl-U, ESC, ...) dan non-ASCII
 * Nilai hanya di-trim di kedua ujung.
 */
import { ZteValidationError } from "./errors";
import { MAX_ONU_INDEX, normalizePon } from "./pon";

export type ProvisioningParamKey =
  | "pon"
  | "onu_index"
  | "onu_type"
  | "sn"
  | "name"
  | "description"
  | "tcont_profile"
  | "pppoe_vlan"
  | "hotspot_vlan"
  | "pppoe_username"
  | "pppoe_password"
  | "vlan_profile"
  | "hotspot_ssid";

type CharTest = (ch: string) => boolean;

type ParamRule =
  | { kind: "pon" }
  | { kind: "int"; min: number; max: number }
  | {
      kind: "token";
      allowed: CharTest;
      /** Penjelasan karakter yang boleh, untuk pesan error. */
      allowedHint: string;
      min: number;
      max: number;
      upper?: boolean;
      /** Pola utuh setelah cek karakter (mis. format SN). */
      pattern?: RegExp;
      patternMessage?: string;
    };

export interface ProvisioningParamSpec {
  label: string;
  /** Contoh nilai fiktif untuk editor template. */
  example: string;
  /** Nilai rahasia: disamarkan di pratinjau & log, tidak pernah ditulis di pesan error. */
  secret: boolean;
  rule: ParamRule;
}

const charClass =
  (re: RegExp): CharTest =>
  (ch) =>
    ch.length === 1 && re.test(ch);

/** ASCII cetak tanpa spasi; dipakai sebagai dasar semua token. */
const isPrintableAscii: CharTest = (ch) => {
  const c = ch.charCodeAt(0);
  return ch.length === 1 && c >= 0x21 && c <= 0x7e;
};

/** Karakter yang punya arti khusus di CLI (bantuan, pipe, kutip, escape) dilarang di password. */
const PASSWORD_FORBIDDEN = new Set(["?", '"', "'", "\\", "|", "`"]);

const PROFILE_CHARS = charClass(/[A-Za-z0-9_.-]/);
const NAME_CHARS = charClass(/[A-Za-z0-9_.\-@+:/,()]/);
const USER_CHARS = charClass(/[A-Za-z0-9_.\-@+]/);

export const PROVISIONING_PARAMS: Readonly<Record<ProvisioningParamKey, ProvisioningParamSpec>> = {
  pon: { label: "Port PON (shelf/slot/port)", example: "1/1/1", secret: false, rule: { kind: "pon" } },
  onu_index: {
    label: `Nomor ONU (1-${MAX_ONU_INDEX})`,
    example: "5",
    secret: false,
    rule: { kind: "int", min: 1, max: MAX_ONU_INDEX },
  },
  onu_type: {
    label: "Tipe ONU di OLT",
    example: "ALL",
    secret: false,
    rule: { kind: "token", allowed: PROFILE_CHARS, allowedHint: "huruf, angka, _ . -", min: 1, max: 32 },
  },
  sn: {
    label: "SN GPON",
    example: "ZTEG00000001",
    secret: false,
    rule: {
      kind: "token",
      allowed: charClass(/[A-Za-z0-9]/),
      allowedHint: "huruf dan angka",
      min: 12,
      max: 12,
      upper: true,
      pattern: /^[A-Z]{4}[0-9A-F]{8}$/,
      patternMessage: "SN GPON harus 4 huruf kode vendor + 8 digit heksadesimal (contoh ZTEG00000001)",
    },
  },
  name: {
    label: "Nama ONU (tanpa spasi)",
    example: "Pelanggan_Contoh",
    secret: false,
    rule: { kind: "token", allowed: NAME_CHARS, allowedHint: "huruf, angka, _ . - @ + : / , ( )", min: 1, max: 32 },
  },
  description: {
    label: "Deskripsi ONU (ID pelanggan)",
    example: "121131",
    secret: false,
    rule: { kind: "token", allowed: NAME_CHARS, allowedHint: "huruf, angka, _ . - @ + : / , ( )", min: 1, max: 64 },
  },
  tcont_profile: {
    label: "Profil T-CONT (bandwidth)",
    example: "100M",
    secret: false,
    rule: { kind: "token", allowed: PROFILE_CHARS, allowedHint: "huruf, angka, _ . -", min: 1, max: 32 },
  },
  pppoe_vlan: { label: "VLAN PPPoE", example: "666", secret: false, rule: { kind: "int", min: 1, max: 4094 } },
  hotspot_vlan: { label: "VLAN hotspot", example: "999", secret: false, rule: { kind: "int", min: 1, max: 4094 } },
  pppoe_username: {
    label: "Username PPPoE",
    example: "121131",
    secret: false,
    rule: { kind: "token", allowed: USER_CHARS, allowedHint: "huruf, angka, _ . - @ +", min: 1, max: 64 },
  },
  pppoe_password: {
    label: "Password PPPoE",
    example: "********",
    secret: true,
    rule: {
      kind: "token",
      allowed: (ch) => isPrintableAscii(ch) && !PASSWORD_FORBIDDEN.has(ch),
      allowedHint: "ASCII tanpa spasi, ? \" ' \\ | `",
      min: 1,
      max: 64,
    },
  },
  vlan_profile: {
    label: "Profil VLAN (vlan-profile)",
    example: "omvinet666",
    secret: false,
    rule: { kind: "token", allowed: PROFILE_CHARS, allowedHint: "huruf, angka, _ . -", min: 1, max: 32 },
  },
  hotspot_ssid: {
    label: "SSID hotspot (tanpa spasi)",
    example: "OMVI-121131",
    secret: false,
    rule: { kind: "token", allowed: USER_CHARS, allowedHint: "huruf, angka, _ . - @ +", min: 1, max: 32 },
  },
};

export const PROVISIONING_PARAM_KEYS = Object.keys(PROVISIONING_PARAMS) as ProvisioningParamKey[];

export function isProvisioningParamKey(key: string): key is ProvisioningParamKey {
  return Object.hasOwn(PROVISIONING_PARAMS, key);
}

/** Nama karakter yang manusiawi untuk pesan error ("baris baru", "tanda tanya (?)", ...). */
export function describeChar(ch: string): string {
  const c = ch.codePointAt(0) ?? 0;
  if (ch === " ") return "spasi";
  if (ch === "\n" || ch === "\r") return "baris baru";
  if (ch === "\t") return "tab";
  if (ch === "?") return "tanda tanya (?)";
  if (c < 0x20 || c === 0x7f) return `karakter kontrol (0x${c.toString(16).padStart(2, "0")})`;
  if (c > 0x7e) return "karakter non-ASCII";
  return `karakter "${ch}"`;
}

export type ParamCheck = { ok: true; value: string } | { ok: false; message: string };

/** Validasi + normalisasi satu parameter. Hasil `value` siap disisipkan ke perintah CLI. */
export function validateParam(key: ProvisioningParamKey, raw: unknown): ParamCheck {
  const spec = PROVISIONING_PARAMS[key];
  const rule = spec.rule;

  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    return { ok: false, message: "wajib diisi" };
  }

  if (rule.kind === "int") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d{1,5}\s*$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < rule.min || n > rule.max) {
      return { ok: false, message: `harus bilangan bulat ${rule.min}-${rule.max}` };
    }
    return { ok: true, value: String(n) };
  }

  if (typeof raw !== "string") return { ok: false, message: "harus berupa teks" };

  if (rule.kind === "pon") {
    try {
      return { ok: true, value: normalizePon(raw) };
    } catch (err) {
      return { ok: false, message: err instanceof ZteValidationError ? err.issues[0]!.message : "port PON tidak valid" };
    }
  }

  let value = raw.trim();
  if (rule.upper) value = value.toUpperCase();
  for (const ch of value) {
    if (!rule.allowed(ch)) {
      return spec.secret
        ? { ok: false, message: `mengandung karakter yang tidak diizinkan (boleh: ${rule.allowedHint})` }
        : { ok: false, message: `mengandung ${describeChar(ch)} yang tidak diizinkan (boleh: ${rule.allowedHint})` };
    }
  }
  if (value.length < rule.min || value.length > rule.max) {
    return {
      ok: false,
      message: rule.min === rule.max ? `harus ${rule.min} karakter` : `panjang harus ${rule.min}-${rule.max} karakter`,
    };
  }
  if (rule.pattern && !rule.pattern.test(value)) {
    return { ok: false, message: rule.patternMessage ?? "format tidak valid" };
  }
  return { ok: true, value };
}

/** Panjang maksimal satu baris perintah yang dikirim ke OLT. */
export const MAX_CLI_LINE_LENGTH = 400;

/**
 * Karakter pertama yang tidak boleh ada di satu baris perintah CLI (karakter kontrol termasuk
 * baris baru, non-ASCII, "?"), atau null kalau aman. Dipakai renderer DAN sesi CLI sebelum kirim.
 */
export function findUnsafeCliChar(line: string): string | null {
  for (const ch of line) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x20 || c > 0x7e || ch === "?") return ch;
  }
  return null;
}

/** SN GPON valid (4 huruf vendor + 8 hex), setelah trim & huruf besar. */
export function isValidGponSn(sn: string): boolean {
  return validateParam("sn", sn).ok;
}
