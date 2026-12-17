/**
 * Aturan lampiran (foto lapangan, KTP, bukti transfer, ...): jenis pemilik yang boleh punya
 * lampiran, jenis lampiran per pemilik, dan role yang boleh upload/melihat.
 * Role owner & super_admin selalu diizinkan. Menghapus lampiran khusus admin.
 */
import { isUploadMimeType, UPLOAD_FILE_TYPES } from "./file-type";

/** Role pegawai yang relevan untuk lampiran (subset role di tabel staff_roles). */
export type AttachmentRole = "admin" | "kasir" | "noc" | "teknisi" | "sales";

/**
 * Jenis lampiran beserta label tampilan. Tiga yang pertama dipakai migrasi foto RK/ODP dari sheet;
 * foto layanan hasil migrasi pelanggan memakai ont, power_reading, cable_route & speedtest.
 */
export const ATTACHMENT_KINDS = {
  wo_location: "Lokasi",
  install_inside: "Tampak dalam",
  install_far: "Tampak jauh",
  ktp: "KTP",
  house: "Rumah",
  ont: "ONT / SN",
  power_reading: "Redaman",
  cable_route: "Jalur kabel",
  speedtest: "Speedtest",
  before: "Sebelum",
  after: "Sesudah",
  transfer_proof: "Bukti transfer",
  receipt: "Nota / kuitansi",
  other: "Lainnya",
} as const;

export type AttachmentKind = keyof typeof ATTACHMENT_KINDS;

export interface AttachmentOwnerRule {
  label: string;
  /** Role yang boleh upload & melihat lampiran pemilik ini. */
  roles: readonly AttachmentRole[];
  /** Jenis lampiran yang boleh dipakai; elemen pertama = pilihan bawaan di form upload. */
  kinds: readonly AttachmentKind[];
}

const NODE_KINDS = ["install_inside", "install_far", "wo_location", "power_reading", "other"] as const;

export const ATTACHMENT_OWNERS = {
  customer: {
    label: "Pelanggan",
    roles: ["admin", "kasir", "teknisi", "noc"],
    kinds: ["house", "ktp", "ont", "power_reading", "other"],
  },
  /** Layanan (subscription) pelanggan: foto instalasi per layanan, mis. hasil migrasi spreadsheet. */
  subscription: {
    label: "Layanan",
    roles: ["admin", "kasir", "teknisi", "noc"],
    kinds: ["ont", "power_reading", "cable_route", "speedtest", "other"],
  },
  rk: { label: "RK", roles: ["admin", "teknisi", "noc"], kinds: NODE_KINDS },
  odp: { label: "ODP", roles: ["admin", "teknisi", "noc"], kinds: NODE_KINDS },
  payment: { label: "Pembayaran", roles: ["admin", "kasir"], kinds: ["transfer_proof", "other"] },
  work_order: {
    label: "Work order",
    // NOC boleh melihat dan mengunggah foto semua jenis WO seperti admin (keputusan owner #50); hapus tetap admin
    roles: ["admin", "teknisi", "noc"],
    kinds: ["before", "after", "wo_location", "install_inside", "install_far", "house", "ont", "power_reading", "other"],
  },
  lead: { label: "Calon pelanggan", roles: ["admin", "sales"], kinds: ["house", "ktp", "other"] },
  /** Bukti entri buku kas (nota pembelian, bukti transfer). */
  cash_transaction: { label: "Transaksi kas", roles: ["admin", "kasir"], kinds: ["receipt", "transfer_proof", "other"] },
  /** Tiket helpdesk: bukti keluhan (foto, tangkapan layar, speedtest). Teknisi hanya membaca tiketnya, tanpa lampiran. */
  ticket: { label: "Tiket", roles: ["admin", "kasir", "noc"], kinds: ["other", "speedtest", "power_reading", "ont", "house"] },
} as const satisfies Record<string, AttachmentOwnerRule>;

export type AttachmentOwnerType = keyof typeof ATTACHMENT_OWNERS;

export const ATTACHMENT_OWNER_TYPES = Object.keys(ATTACHMENT_OWNERS) as [AttachmentOwnerType, ...AttachmentOwnerType[]];
export const ATTACHMENT_KIND_KEYS = Object.keys(ATTACHMENT_KINDS) as [AttachmentKind, ...AttachmentKind[]];

/** Role yang boleh menghapus lampiran (owner & super_admin selalu boleh). */
export const ATTACHMENT_DELETE_ROLES: readonly AttachmentRole[] = ["admin"];

/**
 * Jenis lampiran berisi data pribadi sensitif (UU PDP): ISI-nya hanya boleh dilihat role ini
 * (owner & super_admin selalu boleh). Role lain yang punya akses ke pemiliknya tetap boleh
 * mengunggah dan melihat bahwa lampiran itu ada, tetapi tidak bisa membuka file-nya.
 */
export const RESTRICTED_ATTACHMENT_KINDS: Partial<Record<AttachmentKind, readonly AttachmentRole[]>> = {
  // Sama dengan NIK_VIEW_ROLES (customer-access.ts): keputusan owner 14 Des 2026, admin & kasir.
  ktp: ["admin", "kasir"],
};

const ALWAYS_ALLOWED: readonly string[] = ["owner", "super_admin"];

export function isAttachmentOwnerType(v: unknown): v is AttachmentOwnerType {
  return typeof v === "string" && Object.hasOwn(ATTACHMENT_OWNERS, v);
}

export function isAttachmentKind(v: unknown): v is AttachmentKind {
  return typeof v === "string" && Object.hasOwn(ATTACHMENT_KINDS, v);
}

export function attachmentKindsFor(ownerType: AttachmentOwnerType): readonly AttachmentKind[] {
  return ATTACHMENT_OWNERS[ownerType].kinds;
}

export function isAttachmentKindAllowed(ownerType: string, kind: string): boolean {
  return isAttachmentOwnerType(ownerType) && (ATTACHMENT_OWNERS[ownerType].kinds as readonly string[]).includes(kind);
}

/** Label jenis lampiran; jenis tak dikenal (data lama) ditampilkan apa adanya. */
export function attachmentKindLabel(kind: string): string {
  return isAttachmentKind(kind) ? ATTACHMENT_KINDS[kind] : kind;
}

/** Boleh upload & melihat lampiran untuk jenis pemilik ini? */
export function canAccessAttachments(userRoles: readonly string[], ownerType: AttachmentOwnerType): boolean {
  const allowed: readonly string[] = ATTACHMENT_OWNERS[ownerType].roles;
  return userRoles.some((r) => ALWAYS_ALLOWED.includes(r) || allowed.includes(r));
}

export function canDeleteAttachments(userRoles: readonly string[]): boolean {
  const allowed: readonly string[] = ATTACHMENT_DELETE_ROLES;
  return userRoles.some((r) => ALWAYS_ALLOWED.includes(r) || allowed.includes(r));
}

/** Role khusus untuk membuka isi lampiran jenis ini; undefined = cukup akses ke pemiliknya. */
export function restrictedKindRoles(kind: string): readonly AttachmentRole[] | undefined {
  return isAttachmentKind(kind) ? RESTRICTED_ATTACHMENT_KINDS[kind] : undefined;
}

/** Boleh membuka isi file/link lampiran ini (akses pemilik + aturan jenis sensitif)? */
export function canViewAttachmentContent(userRoles: readonly string[], ownerType: AttachmentOwnerType, kind: string): boolean {
  if (!canAccessAttachments(userRoles, ownerType)) return false;
  const only: readonly string[] | undefined = restrictedKindRoles(kind);
  return !only || userRoles.some((r) => ALWAYS_ALLOWED.includes(r) || only.includes(r));
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * Nama file aman untuk Content-Disposition, mis. "odp-install-inside-1a2b3c4d.jpg".
 * Hanya huruf kecil, angka, "-" dan "."; tidak pernah memakai nama file dari klien.
 */
export function attachmentFileName(a: { id: string; ownerType: string; kind: string; mimeType: string | null }): string {
  const ext = isUploadMimeType(a.mimeType) ? UPLOAD_FILE_TYPES[a.mimeType].ext : "bin";
  const parts = [slug(a.ownerType), slug(a.kind), slug(a.id).replace(/-/g, "").slice(0, 8)].filter(Boolean);
  return `${parts.join("-") || "lampiran"}.${ext}`;
}

/** URL eksternal (link Google Drive hasil migrasi) hanya ditampilkan bila http/https. */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function isGoogleDriveUrl(url: string | null | undefined): boolean {
  const safe = safeExternalUrl(url);
  if (!safe) return false;
  const host = new URL(safe).hostname;
  return host === "drive.google.com" || host === "docs.google.com";
}
