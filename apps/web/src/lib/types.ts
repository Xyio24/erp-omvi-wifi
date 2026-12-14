/** Bentuk respons API (dicerminkan dari apps/api). */
import type { LeadAccess, LeadSource, LeadStatus } from "@omvi/core";

export type { LeadAccess, LeadSource, LeadStatus };

export type StaffRole = "owner" | "super_admin" | "admin" | "kasir" | "noc" | "teknisi" | "sales";

export const ROLE_LABELS: Record<StaffRole, string> = {
  owner: "Owner",
  super_admin: "Super Admin",
  admin: "Admin / CS",
  kasir: "Kasir",
  noc: "NOC",
  teknisi: "Teknisi",
  sales: "Sales / AE",
};

export interface Me {
  id: string;
  name: string;
  email: string;
  staffId: string | null;
  roles: StaffRole[];
}

export interface LatLng {
  lat: number;
  lng: number;
}

export type NodeStatus = "planned" | "active" | "inactive";
export type SubscriptionStatus = "pending_install" | "active" | "isolated" | "suspended" | "terminated";

export interface PonPort {
  id: string;
  oltId: string;
  shelf: number;
  slot: number;
  port: number;
  code: string;
  description: string | null;
}

export interface Olt {
  id: string;
  name: string;
  vendor: string;
  model: string;
  mgmtHost: string | null;
  snmpVersion: "2c" | "3" | null;
  cliProtocol: "telnet" | "ssh" | null;
  cliPort: number | null;
  cliUsername: string | null;
  location: LatLng | null;
  notes: string | null;
  hasSnmpCommunity: boolean;
  hasCliPassword: boolean;
  ponPorts: PonPort[];
}

export interface AreaSummary {
  id: string;
  name: string;
  shortCode: string;
  ponPortId: string | null;
  openedAt: string | null;
  notes: string | null;
  ponCode: string | null;
  oltName: string | null;
  portCode: string | null;
  rkCount: number;
  odpCount: number;
  customerCount: number;
  capacity: number;
  hasCoverage: boolean;
}

export interface TreeSubscription {
  id: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  customerId: string;
  customerCode: string;
  customerName: string;
}

export interface TreeOdpPort {
  id: string;
  portNo: number;
  outputPowerDbm: number | null;
  subscription: TreeSubscription | null;
}

/** Kolom detail RK/ODP yang bisa diubah dari form. */
export interface NodeDetail {
  status: NodeStatus;
  location: LatLng | null;
  locationRaw: string | null;
  placement: string | null;
  inputPowerDbm: number | null;
  builtAt: string | null;
  distanceM: number | null;
  cableType: string | null;
  cableUsedM: number | null;
  notes: string | null;
}

export interface TreeOdp extends NodeDetail {
  id: string;
  code: string;
  parentOdpId: string | null;
  cableNote: string | null;
  ports: TreeOdpPort[];
}

export interface TreeRkPort {
  id: string;
  portNo: number;
  outputPowerDbm: number | null;
  odp: TreeOdp | null;
}

export interface TreeRk extends NodeDetail {
  id: string;
  rkNo: number;
  code: string;
  ports: TreeRkPort[];
}

export interface AreaTree {
  id: string;
  name: string;
  shortCode: string;
  ponCode: string | null;
  portCode: string | null;
  rks: TreeRk[];
}

export interface NearestOdp {
  id: string;
  code: string;
  location: LatLng;
  distanceM: number;
  freeCount: number;
  /** Nomor port ODP yang masih kosong. */
  freePorts: number[];
}

// ---------------------------------------------------------------------------
// Lead & sales
// ---------------------------------------------------------------------------

export interface Lead {
  id: string;
  source: LeadSource;
  status: LeadStatus;
  name: string;
  /** Format internasional tanpa "+", mis. 6281200000001. */
  phone: string | null;
  address: string | null;
  location: LatLng | null;
  locationRaw: string | null;
  packageId: string | null;
  packageName: string | null;
  packageInterest: string | null;
  requestedInstallDate: string | null;
  cashbackInfo: string | null;
  notes: string | null;
  closingByStaffId: string | null;
  closingByName: string | null;
  closingByLabel: string | null;
  convertedCustomerId: string | null;
  submittedAt: string;
  createdAt: string;
  updatedAt: string;
  /** Hak akses pengguna saat ini terhadap lead ini (dihitung API). */
  access: LeadAccess;
}

export interface LeadList {
  items: Lead[];
  total: number;
  page: number;
  pageSize: number;
  /** Jumlah per status dengan filter yang sama (tanpa filter status). */
  counts: Record<LeadStatus, number>;
}

export interface LeadBoard {
  limit: number;
  columns: { status: LeadStatus; total: number; items: Lead[] }[];
}

export interface CoverageResult {
  point: LatLng;
  covered: boolean;
  maxDistanceM: number;
  maxResults: number;
  candidates: NearestOdp[];
  /** ODP berport kosong terdekat di luar radius (hanya bila tidak ter-cover). */
  nearestOutside: NearestOdp | null;
}

/** Respons simpan lead: data lead + hasil cek coverage (null bila tanpa koordinat). */
export interface LeadSaved extends Lead {
  coverage: CoverageResult | null;
}

export type LeadHistoryEntry = { id: number; at: string; actor: string | null } & (
  | { kind: "create" }
  | { kind: "update"; fields: string[] }
  | { kind: "status"; fromStatus: LeadStatus | null; toStatus: LeadStatus | null; note: string | null }
  | { kind: "other"; action: string }
);

export interface Package {
  id: string;
  name: string;
  speedMbps: number;
  price: number;
  mikrotikProfile: string;
  active: boolean;
  sortOrder: number;
}

export type TemplateAudience = "customer" | "technician_group" | "noc_group";
export type TemplateSendMode = "auto" | "manual" | "both";

export interface MessageTemplate {
  id: string;
  key: string;
  name: string;
  description: string | null;
  audience: TemplateAudience;
  sendMode: TemplateSendMode;
  body: string;
  active: boolean;
  updatedAt: string;
  isBuiltIn: boolean;
  isModified: boolean;
  usedVariables: string[];
  suggestedVariables: string[];
}

export interface TemplateVariable {
  key: string;
  label: string;
  example: string;
  group?: string;
}

export interface TemplatePreview {
  text: string;
  missing: string[];
  unknown: string[];
}

export interface StaffMember {
  id: string;
  name: string;
  phone?: string | null;
  active?: boolean;
  notes?: string | null;
  userId?: string | null;
  email?: string | null;
  roles: StaffRole[];
}

export type Settings = Record<string, Record<string, unknown>>;

export interface GeoFeature {
  type: "Feature";
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown> & { kind: string };
}
export interface FeatureCollection {
  type: "FeatureCollection";
  features: GeoFeature[];
}
