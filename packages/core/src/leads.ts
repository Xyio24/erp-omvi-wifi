/**
 * Lead (calon pelanggan) dari form sales/AE, pengganti sheet "F. Pem Baru" & "Form AE".
 *
 * Alur status:
 *
 *   new ──> scheduled ──> converted   (converted HANYA lewat konversi lead -> WO PSB)
 *    │  │       │  ▲          │
 *    │  └───────┼──┼──────────┘ (konversi langsung dari "Baru")
 *    │          │  └── WO PSB dibatalkan: kembali "Dijadwalkan" (hanya modul work order)
 *    ├──────────┴──> rejected
 *    └──────────┴──> cancelled
 *
 * Status final (converted, rejected, cancelled) tidak bisa diubah lagi secara manual. Satu-satunya
 * pengecualian: modul work order mengembalikan lead "converted" ke "scheduled" saat WO PSB-nya
 * dibatalkan, supaya admin bisa menjadwalkan ulang (pelanggan & ID yang sudah terbit dipakai lagi).
 */

export const LEAD_STATUSES = ["new", "scheduled", "converted", "rejected", "cancelled"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_SOURCES = ["sales_form", "ae_form", "web", "admin", "migration"] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: "Baru",
  scheduled: "Dijadwalkan",
  converted: "Jadi pelanggan",
  rejected: "Ditolak",
  cancelled: "Dibatalkan",
};

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  sales_form: "Form sales",
  ae_form: "Form AE",
  web: "Website",
  admin: "Admin / CS",
  migration: "Migrasi sheet",
};

export const LEAD_FINAL_STATUSES: readonly LeadStatus[] = ["converted", "rejected", "cancelled"];

/** Jalur perubahan status: manual dari menu Lead, atau otomatis dari modul work order PSB. */
export type LeadTransitionChannel = "manual" | "work_order";

const MANUAL_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
  new: ["scheduled", "rejected", "cancelled"],
  scheduled: ["rejected", "cancelled"],
  converted: [],
  rejected: [],
  cancelled: [],
};

export function isLeadStatus(value: unknown): value is LeadStatus {
  return typeof value === "string" && (LEAD_STATUSES as readonly string[]).includes(value);
}

export function isFinalLeadStatus(status: LeadStatus): boolean {
  return LEAD_FINAL_STATUSES.includes(status);
}

/** Status tujuan yang sah dari `from` lewat jalur tertentu. */
export function leadTransitions(from: LeadStatus, via: LeadTransitionChannel = "manual"): LeadStatus[] {
  if (via === "work_order") {
    // Konversi lead -> WO PSB (pelanggan + layanan menunggu pasang dibuat saat itu juga),
    // atau kembali dijadwalkan saat WO PSB dibatalkan.
    if (from === "new" || from === "scheduled") return ["converted"];
    if (from === "converted") return ["scheduled"];
    return [];
  }
  return [...MANUAL_TRANSITIONS[from]];
}

export function canTransitionLead(from: LeadStatus, to: LeadStatus, via: LeadTransitionChannel = "manual"): boolean {
  return leadTransitions(from, via).includes(to);
}

export class LeadTransitionError extends Error {
  constructor(
    message: string,
    readonly from: LeadStatus,
    readonly to: LeadStatus,
  ) {
    super(message);
    this.name = "LeadTransitionError";
  }
}

/** Lempar LeadTransitionError (pesan bahasa Indonesia) bila perubahan status tidak sah. */
export function assertLeadTransition(from: LeadStatus, to: LeadStatus, via: LeadTransitionChannel = "manual"): void {
  if (canTransitionLead(from, to, via)) return;
  const label = (s: LeadStatus) => `"${LEAD_STATUS_LABELS[s]}"`;
  let message: string;
  if (from === to) message = `Lead sudah berstatus ${label(from)}`;
  else if (isFinalLeadStatus(from)) message = `Lead berstatus ${label(from)} sudah final dan tidak bisa diubah lagi`;
  else if (to === "converted") message = `Status ${label(to)} hanya diset otomatis dari work order PSB`;
  else message = `Status lead tidak bisa diubah dari ${label(from)} ke ${label(to)}`;
  throw new LeadTransitionError(message, from, to);
}

// ---------------------------------------------------------------------------
// Hak akses
// ---------------------------------------------------------------------------

/**
 * Cakupan akses menu Lead:
 *  - "all": admin/CS (owner & super admin selalu termasuk) melihat & mengelola semua lead
 *  - "own": sales/AE hanya lead miliknya (closingByStaffId = data pegawai dirinya)
 */
export type LeadScope = "all" | "own";

const LEAD_MANAGER_ROLES = ["owner", "super_admin", "admin"];

/** Cakupan akses dari daftar role pengguna; null = tidak punya akses ke menu Lead. */
export function leadScopeForRoles(roles: readonly string[]): LeadScope | null {
  if (roles.some((r) => LEAD_MANAGER_ROLES.includes(r))) return "all";
  if (roles.includes("sales")) return "own";
  return null;
}

export interface LeadAccess {
  view: boolean;
  /** Ubah data lead (nama, kontak, lokasi, paket, ...). */
  edit: boolean;
  delete: boolean;
  /** Status tujuan yang boleh dipilih manual oleh pengguna ini. */
  transitions: LeadStatus[];
}

/** Lead yang sudah dijadwalkan/jadi pelanggan disimpan sebagai riwayat (terkait WO), jadi tidak boleh dihapus. */
const DELETABLE: readonly LeadStatus[] = ["new", "rejected", "cancelled"];

const NO_ACCESS: LeadAccess = { view: false, edit: false, delete: false, transitions: [] };

export function leadAccess(
  scope: LeadScope,
  actorStaffId: string | null,
  lead: { status: LeadStatus; closingByStaffId: string | null },
): LeadAccess {
  if (scope === "all") {
    return {
      view: true,
      edit: !isFinalLeadStatus(lead.status),
      delete: DELETABLE.includes(lead.status),
      transitions: leadTransitions(lead.status),
    };
  }
  const own = actorStaffId !== null && lead.closingByStaffId === actorStaffId;
  if (!own) return NO_ACCESS;
  // Sales hanya boleh mengubah selama lead belum diproses admin; boleh membatalkan lead sendiri.
  const open = lead.status === "new";
  return { view: true, edit: open, delete: false, transitions: open ? ["cancelled"] : [] };
}

/** Sumber yang boleh dipilih saat input manual. "migration" khusus skrip migrasi. */
export function selectableLeadSources(scope: LeadScope): LeadSource[] {
  return scope === "all" ? ["admin", "sales_form", "ae_form", "web"] : ["sales_form", "ae_form"];
}

export function defaultLeadSource(scope: LeadScope): LeadSource {
  return scope === "all" ? "admin" : "sales_form";
}

// ---------------------------------------------------------------------------
// Cek coverage
// ---------------------------------------------------------------------------

export interface CoverageSettings {
  /** Radius maksimum (meter, garis lurus) dari rumah calon pelanggan ke ODP. */
  maxDistanceM: number;
  /** Jumlah maksimum ODP kandidat yang ditampilkan. */
  maxResults: number;
}

export const DEFAULT_COVERAGE_SETTINGS: CoverageSettings = { maxDistanceM: 250, maxResults: 5 };
