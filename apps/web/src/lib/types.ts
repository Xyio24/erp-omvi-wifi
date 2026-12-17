/** Bentuk respons API (dicerminkan dari apps/api). */
import type {
  LeadAccess,
  LeadSource,
  LeadStatus,
  TicketCategory,
  TicketChannel,
  TicketEventKind,
  TicketPriority,
  TicketStatus,
  TicketVisibility,
  WoAvailableActions,
  WoChecklistItem,
  WoPriority,
  WoStatus,
  WoType,
} from "@omvi/core";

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
  /** Izin mode live OLT (aksi tulis ke OLT); bawaan mati. */
  liveMode: boolean;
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

/** Detail lead: ditambah WO yang terhubung & apakah boleh dikonversi (hanya admin). */
export interface LeadDetail extends Lead {
  workOrders: { id: string; code: string; type: WoType; status: WoStatus; scheduledDate: string | null; createdAt: string }[];
  canConvert: boolean;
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

// ---------------------------------------------------------------------------
// Pelanggan & layanan
// ---------------------------------------------------------------------------

/** Status jatuh tempo (packages/core subscriptionDueState). */
export type DueState = "none" | "fasum" | "overdue" | "soon" | "ok";

export interface CustomerListItem {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address: string | null;
  hasLocation: boolean;
  createdAt: string;
  liveSubscriptionCount: number;
  main: {
    id: string;
    status: SubscriptionStatus;
    isFasum: boolean;
    nextDueDate: string | null;
    psbDate: string | null;
    /** Tunda isolir sampai tanggal ini (bila masih berlaku, lihat isolationDeferred). */
    isolationDeferredUntil: string | null;
    isolationDeferred: boolean;
    pppoeUsername: string;
    packageId: string | null;
    packageName: string | null;
    packagePrice: number | null;
    odpId: string | null;
    odpCode: string | null;
    odpPortNo: number | null;
    areaId: string | null;
    areaName: string | null;
    dueState: DueState;
  } | null;
}

export interface CustomerListResponse {
  items: CustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
  today: string;
}

export interface Customer {
  id: string;
  code: string;
  idStrategy: string;
  name: string;
  phone: string | null;
  address: string | null;
  location: LatLng | null;
  locationRaw: string | null;
  /** null bila role tidak berhak melihat NIK. */
  nik: string | null;
  closingByStaffId: string | null;
  closingByStaffName?: string | null;
  closingByLabel: string | null;
  cashbackProgram: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionTopology {
  areaId: string | null;
  areaName: string | null;
  areaShortCode: string | null;
  rkId: string | null;
  rkCode: string | null;
  odpId: string | null;
  odpCode: string | null;
  odpLocation: LatLng | null;
  odpPortId: string | null;
  portNo: number | null;
  ponPortId: string | null;
  ponCode: string | null;
  oltId: string | null;
  oltName: string | null;
  onuIndex: number | null;
}

export interface SubscriptionDetail {
  id: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  pppoeUsername: string;
  hasPppoePassword: boolean;
  /** null = password lama (belum dirotasi lewat sistem). */
  pppoePasswordRotatedAt: string | null;
  /** Password baru sudah di ERP tetapi belum dipasang di router/ONU. */
  pppoeSyncPending: boolean;
  psbDate: string | null;
  activatedAt: string | null;
  nextDueDate: string | null;
  isolatedSince: string | null;
  isolationDeferredUntil: string | null;
  isolationDeferReason: string | null;
  isolationDeferredByName: string | null;
  isolationDeferredAt: string | null;
  /** Tunda isolir masih berlaku hari ini. */
  isolationDeferred: boolean;
  terminatedAt: string | null;
  terminationReason: string | null;
  createdAt: string;
  updatedAt: string;
  package: { id: string; name: string; speedMbps: number; price: number; mikrotikProfile: string } | null;
  topology: SubscriptionTopology;
  onu: {
    id: string;
    assetCode: string;
    gponSn: string;
    status: string;
    modelName: string | null;
    hasSuperadminCredentials: boolean;
  } | null;
  isMain: boolean;
  dueState: DueState;
  allowedTransitions: SubscriptionStatus[];
  onuInterface: string | null;
}

export interface PaymentRow {
  id: string;
  code: string;
  subscriptionId: string | null;
  amount: number;
  method: "cash" | "transfer" | "gateway";
  cashAccountName: string | null;
  paidAt: string;
  proofDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  periods: number;
  source: "psb" | "cashier" | "gateway" | "migration";
  cashierName: string | null;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface IsolationEventRow {
  id: string;
  subscriptionId: string;
  action: "isolate" | "restore";
  reason: "overdue" | "payment" | "manual";
  result: "ok" | "failed" | "skipped" | "dry_run";
  detail: string | null;
  actorName: string | null;
  executedAt: string;
}

export interface WorkOrderRow {
  id: string;
  code: string;
  type: string;
  status: string;
  title: string;
  subscriptionId: string | null;
  scheduledDate: string | null;
  createdAt: string;
  closedAt: string | null;
}

export interface AttachmentRow {
  id: string;
  ownerType: string;
  ownerId: string;
  kind: string;
  mimeType: string | null;
  sizeBytes: number | null;
  externalUrl: string | null;
  hasFile: boolean;
  createdAt: string;
}

export interface AuditRow {
  id: number;
  at: string;
  actorLabel: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
}

export interface CustomerProfile {
  customer: Customer;
  subscriptions: SubscriptionDetail[];
  /** true (sales): tagihan, riwayat isolir, lampiran & audit sengaja dikosongkan server. */
  restricted: boolean;
  payments: PaymentRow[];
  paymentSummary: { count: number; totalAmount: number; lastPaidAt: string | null };
  isolationEvents: IsolationEventRow[];
  workOrders: WorkOrderRow[];
  attachments: AttachmentRow[];
  audit: AuditRow[];
  today: string;
}

export interface CodePreview {
  code: string;
  strategy: string;
  collision: boolean;
  message: string | null;
  warnings: string[];
  odpCode: string;
  portNo: number;
  portFree: boolean;
  odpActive: boolean;
}

/** Respons layanan setelah dibuat/diubah (tanpa rahasia). */
export interface SubscriptionSaved {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  pppoeUsername: string;
  hasPppoePassword: boolean;
  warnings?: string[];
}

export interface CreateCustomerResult {
  customer: Customer;
  subscription: SubscriptionSaved;
  warnings: string[];
}

export interface GeoFeature {
  type: "Feature";
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown> & { kind: string };
}
export interface FeatureCollection {
  type: "FeatureCollection";
  features: GeoFeature[];
}

// ---------------------------------------------------------------------------
// Jalur kabel (GET /api/cables)
// ---------------------------------------------------------------------------
export type CableNodeType = "olt" | "rk" | "odp";

export interface CableProperties {
  kind: "cable";
  id: string;
  name: string | null;
  cableType: string | null;
  coreCount: number | null;
  /** Panjang tercatat (manual dari lapangan, atau otomatis = panjang jalur). */
  lengthM: number | null;
  /** Panjang jalur di peta (PostGIS, meter). */
  pathLengthM: number;
  lengthAuto: boolean;
  fromType: CableNodeType | null;
  fromId: string | null;
  fromLabel: string | null;
  toType: CableNodeType | null;
  toId: string | null;
  toLabel: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CableFeature {
  type: "Feature";
  geometry: { type: "LineString"; coordinates: [number, number][] };
  properties: CableProperties;
}

export interface CableCollection {
  type: "FeatureCollection";
  features: CableFeature[];
}

export interface CableTotal {
  count: number;
  totalM: number;
}

export interface CableSummary {
  areas: (CableTotal & { areaId: string })[];
  rks: (CableTotal & { rkId: string })[];
  unassigned: CableTotal;
}

// ---------------------------------------------------------------------------
// Pesan WhatsApp
// ---------------------------------------------------------------------------
export type OutboxStatus = "queued" | "held" | "sending" | "sent" | "failed" | "manual_pending" | "manual_done" | "cancelled";
export type OutboxChannel = "waha" | "manual";

export interface OutboxMessage {
  id: string;
  templateKey: string | null;
  channel: OutboxChannel;
  toChatId: string;
  toLabel: string | null;
  body: string;
  status: OutboxStatus;
  holdReason: string | null;
  attempts: number;
  lastError: string | null;
  providerMessageId: string | null;
  ack: number | null;
  ackAt: string | null;
  refType: string | null;
  refId: string | null;
  scheduledAt: string;
  attemptedAt: string | null;
  sentAt: string | null;
  createdAt: string;
  createdByName?: string | null;
  /** Link wa.me untuk chat pribadi; null untuk grup. */
  waMeLink: string | null;
}

export interface MessageList {
  items: OutboxMessage[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<OutboxStatus, number>;
}

export interface MessageFilters {
  status?: OutboxStatus;
  templateKey?: string;
  target?: string;
  q?: string;
  page: number;
  pageSize: number;
}

export type MessageRecipient =
  | { type: "customer"; customerId: string }
  | { type: "phone"; phone: string; name?: string | null }
  | { type: "group"; targetKey: string };

export interface MessagePreview {
  text: string;
  missing: string[];
  waMeLink: string | null;
  recipient: { chatId: string; label: string; msisdn: string | null };
  template: { key: string; name: string; sendMode: TemplateSendMode; audience: TemplateAudience };
}

export interface EnqueueResult {
  message: OutboxMessage;
  created: boolean;
  text: string;
  waMeLink: string | null;
}

export interface RecipientCustomer {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address: string | null;
  hasValidPhone: boolean;
}

export interface WaTarget {
  id: string;
  key: string;
  name: string;
  chatId: string | null;
  active: boolean;
  isBuiltIn: boolean;
}

export interface WahaGroup {
  id: string;
  name: string;
}

export interface WhatsappStatus {
  configured: boolean;
  problem: string | null;
  session: { name: string; status: string; me: { id: string | null; pushName: string | null } | null; engine: string | null } | null;
  sessionError: string | null;
  ready: boolean;
  autoEnabled: boolean;
  dailyLimit: number;
  minDelaySec: number;
  maxDelaySec: number;
  sentToday: number;
  remainingToday: number;
  counts: { queued: number; held: number; sending: number; failed: number; manual_pending: number };
  webhookConfigured: boolean;
  checkedAt: string;
}

// ---------------------------------------------------------------------------
// Status server (GET /api/system/status)
// ---------------------------------------------------------------------------
export type RebootState = "none" | "pending" | "approved" | "rebooting";

export interface RebootStatus {
  /** false = pemantau reboot di host belum terpasang / berkas tidak terbaca. */
  available: boolean;
  /** Berkas status tidak diperbarui >30 menit: pemantau di host kemungkinan mati. */
  stale: boolean;
  state: RebootState;
  requestId: string | null;
  requestedAt: string | null;
  kernelRunning: string | null;
  packages: string[];
  approvedBy: string | null;
  approvedAt: string | null;
  windowStart: string | null;
  windowMinutes: number | null;
  blockedBy: string | null;
}

export interface JobStatus {
  available: boolean;
  state: "running" | "ok" | "failed" | null;
  warning: "overdue" | "stuck" | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastSuccessAt: string | null;
  snapshotId: string | null;
  durationSec: number | null;
  dumpBytes: number | null;
  tables: number | null;
  storageFiles: number | null;
  envIncluded: boolean | null;
  keep: string | null;
  error: string | null;
}

export interface SystemStatus {
  /** HOST_STATUS_DIR terpasang di API. */
  configured: boolean;
  canApprove: boolean;
  backup: JobStatus;
  restoreTest: JobStatus;
  reboot: RebootStatus;
}

export type QueueHealth = "ok" | "warn" | "error";

export interface QueueSchedulerStatus {
  id: string;
  job: string;
  schedule: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

export interface QueueStatus {
  name: string;
  label: string;
  health: QueueHealth;
  reasons: string[];
  counts: { waiting: number; active: number; delayed: number; failed: number };
  oldestWaitingAgeSec: number | null;
  lastCompleted: { at: string; job: string; durationMs: number | null } | null;
  lastFailed: { at: string; job: string; reason: string } | null;
  schedulers: QueueSchedulerStatus[];
}

export interface BillingRunStatus {
  job: string;
  businessDate: string;
  status: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
}

/** Status antrean latar (GET /system/queues; hanya baca). */
export interface QueueStatusReport {
  available: boolean;
  error: string | null;
  checkedAt: string;
  prefix: string;
  queues: QueueStatus[];
  billingRuns: BillingRunStatus[];
}

// ---------------------------------------------------------------------------
// MikroTik: router, aksi jaringan, rekonsiliasi
// ---------------------------------------------------------------------------
export type RouterRole = "pppoe_server" | "core" | "other";

export interface RouterDevice {
  id: string;
  kind: "mikrotik";
  role: RouterRole;
  name: string;
  host: string;
  apiPort: number;
  apiTls: boolean;
  /** 64 digit hex (tanpa ":"), null = verifikasi CA biasa. */
  tlsFingerprint: string | null;
  username: string | null;
  active: boolean;
  /** Izin mode live router ini (dry-run global tetap menang). Hanya owner/super admin yang menyalakan. */
  liveMode: boolean;
  notes: string | null;
  hasPassword: boolean;
  hasSnmpCommunity: boolean;
  createdAt: string;
  updatedAt: string;
}

export type RouterTestResult =
  | {
      ok: true;
      latencyMs: number;
      identity: string;
      version: string | null;
      uptime: string | null;
      uptimeSeconds: number | null;
      cpuLoad: number | null;
      boardName: string | null;
      freeMemory: number | null;
      totalMemory: number | null;
    }
  | { ok: false; latencyMs: number; code: string; error: string };

export interface MikrotikSettings {
  dryRun: boolean;
  defaultRouterId: string | null;
  writeRateLimitPerMinute?: number;
}

export type NetworkMode = "dry_run" | "live";

export interface NetworkStatus {
  dryRun: boolean;
  /** Mode efektif: live hanya bila dry-run global mati DAN router diizinkan live. */
  mode: NetworkMode;
  modeReason: string | null;
  defaultRouterId: string | null;
  isolateProfile: string;
  router: { id: string; name: string; host: string; liveMode: boolean } | null;
  routerProblem: string | null;
}

export type NetworkJobAction = "isolate" | "restore" | "sync_secret" | "disable_secret" | "kick_session" | "adopt_secret";

export interface SecretFieldChange {
  field: "profile" | "disabled" | "comment" | "password";
  before: string | null;
  after: string | null;
}

export interface NetworkPreview {
  action: NetworkJobAction;
  dryRun: boolean;
  mode: NetworkMode;
  modeReason: string | null;
  router: { id: string; name: string; host: string; liveMode: boolean } | null;
  routerProblem: string | null;
  /** true = selisih dibaca dari router (hanya baca); false = data sintetis. */
  fromRouter: boolean;
  readError: string | null;
  allowed: boolean;
  blockedReason: string | null;
  status: SubscriptionStatus;
  statusChangeTo: "isolated" | "active" | null;
  pppoeUsername: string;
  profile: string | null;
  hasPassword: boolean;
  commands: string[];
  changes: SecretFieldChange[];
  outcome: { status: "ok" | "not_found" | "failed"; errorCode: string | null };
  detail: string;
}

export interface NetworkActionResponse {
  queued: boolean;
  dryRun: boolean;
  action: NetworkJobAction;
  status: SubscriptionStatus;
  statusChanged: boolean;
}

export type ReconcileIssueKind =
  | "secret_without_customer"
  | "customer_without_secret"
  | "profile_mismatch"
  | "disabled_secret"
  | "terminated_online"
  | "unmanaged_secret"
  | "duplicate_secret"
  | "tag_mismatch";

export interface ReconcileIssue {
  kind: ReconcileIssueKind;
  username: string;
  subscription: {
    id: string;
    customerId: string;
    customerCode: string;
    customerName: string;
    status: SubscriptionStatus;
    pppoeUsername: string;
    packageProfile: string | null;
  } | null;
  secret: { profile: string; disabled: boolean; comment: string | null; managedCode: string | null } | null;
  session: { name: string; address: string | null; uptime: string | null } | null;
  expectedProfile: string | null;
  detail: string;
  fix: "isolate" | "restore" | "sync_secret" | "disable_secret" | "adopt_secret" | null;
}

export interface ReconciliationResult {
  router: RouterDevice;
  fetchedAt: string;
  dryRun: boolean;
  mode: NetworkMode;
  isolateProfile: string;
  multipleRouters: boolean;
  issues: ReconcileIssue[];
  summary: {
    routerSecrets: number;
    ignoredSecrets: number;
    onlineSessions: number;
    liveSubscriptions: number;
    matched: number;
    byKind: Record<ReconcileIssueKind, number>;
  };
}

// ---------------------------------------------------------------------------
// Kasir & pembayaran
// ---------------------------------------------------------------------------
export type PaymentMethod = "cash" | "transfer" | "gateway";
export type PaymentSource = "psb" | "cashier" | "gateway" | "migration";

export interface CashierSubscription {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  pppoeUsername: string;
  nextDueDate: string | null;
  isolatedSince: string | null;
  createdAt: string;
  package: { id: string; name: string; price: number } | null;
  lastPayment: { id: string; code: string; paidAt: string; amount: number } | null;
  dueState: DueState;
  daysOverdue: number | null;
  isolated: boolean;
  payable: boolean;
  blockedReason: string | null;
}

export interface CashierCustomer {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address: string | null;
  subscriptions: CashierSubscription[];
}

export interface CashierLookup {
  items: CashierCustomer[];
  today: string;
}

export interface CashAccountOption {
  id: string;
  name: string;
  type: "cash" | "bank" | "ewallet";
  accountNumber: string | null;
}

export interface PaymentPreview {
  subscriptionId: string;
  packageName: string | null;
  paymentDate: string;
  cycleDays: number;
  periods: number;
  unitPrice: number;
  amount: number;
  previousDueDate: string | null;
  periodStart: string;
  periodEnd: string;
  restartedFromPayment: boolean;
  wasIsolated: boolean;
}

export interface PaymentListItem {
  id: string;
  code: string;
  amount: number;
  normalAmount: number | null;
  amountOverrideReason: string | null;
  method: PaymentMethod;
  paidAt: string;
  proofDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  periods: number;
  previousDueDate: string | null;
  restoredFromIsolation: boolean;
  source: PaymentSource;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  subscriptionId: string | null;
  pppoeUsername: string | null;
  packageName: string | null;
  cashAccountId: string | null;
  cashAccountName: string | null;
  cashAccountType: "cash" | "bank" | "ewallet" | null;
  cashierStaffId: string | null;
  cashierName: string | null;
}

export interface PaymentDetail extends PaymentListItem {
  customerPhone: string | null;
  customerAddress: string | null;
  cashAccountNumber: string | null;
  voidedByName: string | null;
  subscription: { status: SubscriptionStatus; nextDueDate: string | null } | null;
  packageSpeedMbps: number | null;
  /** Alasan pembayaran ini tidak bisa dibatalkan; null = boleh dibatalkan (admin). */
  voidBlockedReason: string | null;
  confirmation: {
    id: string;
    channel: OutboxChannel;
    status: OutboxStatus;
    holdReason: string | null;
    text: string;
    waMeLink: string | null;
  } | null;
  company: { name: string; phone: string; address: string; logoUrl: string | null };
}

export type PaymentConfirmation =
  | {
      ok: true;
      mode: "auto" | "manual";
      messageId: string;
      status: OutboxStatus;
      holdReason: string | null;
      created: boolean;
      text: string;
      waMeLink: string | null;
    }
  | { ok: false; error: string };

export interface PaymentCreated {
  payment: PaymentDetail;
  replayed: boolean;
  wasIsolated: boolean;
  networkAction: "restore" | null;
  whatsapp: PaymentConfirmation | null;
}

export interface PaymentVoided {
  payment: PaymentDetail;
  reIsolated: boolean;
  networkAction: "isolate" | null;
  reversalTransactionId: string | null;
}

export interface PaymentFilters {
  from?: string;
  to?: string;
  method?: PaymentMethod;
  cashierStaffId?: string;
  cashAccountId?: string;
  customerId?: string;
  status?: "valid" | "void" | "all";
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface PaymentList {
  items: PaymentListItem[];
  total: number;
  page: number;
  pageSize: number;
  totals: {
    validCount: number;
    validAmount: number;
    voidCount: number;
    voidAmount: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
  };
}

export interface PaymentRecapLine {
  cashierStaffId: string | null;
  cashierName: string;
  method: PaymentMethod;
  cashAccountId: string | null;
  cashAccountName: string | null;
  count: number;
  amount: number;
}

export interface PaymentRecap {
  date: string;
  cashiers: {
    cashierStaffId: string | null;
    cashierName: string;
    count: number;
    amount: number;
    cashAmount: number;
    lines: PaymentRecapLine[];
  }[];
  totals: {
    count: number;
    amount: number;
    cashAmount: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
    byAccount: { cashAccountId: string | null; cashAccountName: string | null; count: number; amount: number }[];
  };
  voided: { count: number; amount: number };
}

// ---------------------------------------------------------------------------
// Work order
// ---------------------------------------------------------------------------

export interface WoAssignee {
  staffId: string;
  name: string;
  isLead: boolean;
}

export interface WoListItem {
  id: string;
  code: string;
  type: WoType;
  status: WoStatus;
  priority: WoPriority;
  title: string;
  scheduledDate: string | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  leadId: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  areaId: string | null;
  areaName: string | null;
  customerPhone: string | null;
  /** Titik tujuan lapangan (rumah pelanggan / lokasi rencana); null bila belum ada. */
  targetLocation: LatLng | null;
  assignees: WoAssignee[];
}

export interface WoList {
  items: WoListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<WoStatus, number>;
}

export interface WoBoard {
  limit: number;
  columns: { status: WoStatus; total: number; items: WoListItem[] }[];
}

export interface WoEvent {
  id: number;
  fromStatus: WoStatus | null;
  toStatus: WoStatus;
  note: string | null;
  actorName: string | null;
  at: string;
}

export interface WoDispatch {
  ok: boolean;
  skipped?: boolean;
  error?: string;
  message?: OutboxMessage;
  text?: string;
}

export interface WoDetail {
  id: string;
  code: string;
  type: WoType;
  status: WoStatus;
  priority: WoPriority;
  title: string;
  areaId: string | null;
  rkId: string | null;
  odpId: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  leadId: string | null;
  scheduledDate: string | null;
  payload: Record<string, unknown>;
  submission: Record<string, unknown> | null;
  notes: string | null;
  submittedAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  assignees: WoAssignee[];
  events: WoEvent[];
  customer: { id: string; code: string; name: string; phone: string | null; address: string | null; location: LatLng | null } | null;
  subscription: { id: string; status: SubscriptionStatus; pppoeUsername: string; packageName: string | null; odpCode: string | null; portNo: number | null } | null;
  lead: { id: string; name: string; status: LeadStatus; closingByName: string | null } | null;
  topology: { areaId: string | null; areaName: string | null; areaShortCode: string | null; rkId: string | null; rkCode: string | null; odpId: string | null; odpCode: string | null };
  messages: OutboxMessage[];
  checklist: WoChecklistItem[];
  missing: string[];
  actions: WoAvailableActions;
  isAssignee: boolean;
  canViewAttachments: boolean;
  /** Hanya pada respons mutasi. */
  dispatch?: WoDispatch | null;
  effects?: string[];
  /** Hasil validasi (hanya pada respons POST /validate). */
  validation?: WoValidationResult | null;
}

/** Efek validasi WO (pratinjau & hasil), lihat apps/api/src/services/work-order-validation.ts. */
export interface WoValidationEffects {
  installDate: string | null;
  customer: { id: string; code: string; name: string } | null;
  activation: { psbDate: string; nextDueDate: string | null; isFasum: boolean; packageName: string | null } | null;
  payment: {
    amount: number;
    normalAmount: number;
    overridden: boolean;
    method: "cash" | "transfer" | "gateway";
    accountName: string;
    periodStart: string | null;
    periodEnd: string | null;
    code: string | null;
  } | null;
  paymentNote: string | null;
  onu: string[];
  topology: string[];
  powerReadings: number;
  stock: {
    mode: "consume" | "return";
    lines: { itemId: string; name: string; unit: string | null; qty: number; balance: number | null; shortage: number }[];
    shortages: { itemId: string; name: string; unit: string | null; qty: number; balance: number; shortage: number }[];
    skipped: boolean;
    reason: string | null;
  } | null;
  fees: { type: string; staffName: string | null; amount: number }[];
  photos: number;
  network: { action: "sync_secret" | "disable_secret"; mode: "dry_run" | "live"; description: string } | null;
  review: string[];
  notes: string[];
}

export interface WoValidationPreview {
  workOrderId: string;
  code: string;
  type: WoType;
  status: WoStatus;
  checklist: WoChecklistItem[];
  ready: boolean;
  blockers: string[];
  effects: WoValidationEffects | null;
}

export interface WoValidationResult {
  workOrderId: string;
  effects: WoValidationEffects;
  afterCommit: {
    network: { action: "sync_secret" | "disable_secret"; subscriptionId: string; mode: "dry_run" | "live"; queued: boolean }[];
    activationMessage:
      | { ok: true; mode: "auto" | "manual"; status: string; text: string; waMeLink: string | null; messageId: string }
      | { ok: false; error: string }
      | null;
    hooks: { ok: boolean; error?: string }[];
    /** Pesan WhatsApp lain dari hook validasi (mis. TIKET_SELESAI), diperlakukan seperti pesan aktivasi. */
    messages?: WoValidationMessage[];
  };
}

export type WoValidationMessage =
  | { ok: true; templateKey: string; label: string; mode: "auto" | "manual"; status: string; text: string; waMeLink: string | null; messageId: string }
  | { ok: false; templateKey: string; label: string; error: string };

export interface WoPendingValidationItem {
  id: string;
  code: string;
  type: WoType;
  typeLabel: string;
  title: string;
  priority: WoPriority;
  submittedAt: string | null;
  scheduledDate: string | null;
  areaId: string | null;
  areaName: string | null;
  customerCode: string | null;
  customerName: string | null;
  assignees: { staffId: string; name: string }[];
  /** Jumlah isian wajib yang belum lengkap (validasi tertahan bila > 0). */
  missing: number;
}

export interface WoOptions {
  technicians: { id: string; name: string }[];
  ontModels: { id: string; name: string }[];
  cashAccounts: { id: string; name: string; type: string }[];
  items: { id: string; name: string; unit: string; sku: string | null }[];
}

export interface ConvertLeadResult {
  lead: Lead;
  customer: { id: string; code: string; name: string };
  subscription: { id: string; status: SubscriptionStatus; pppoeUsername: string };
  workOrder: { id: string; code: string; status: WoStatus };
  dispatch: WoDispatch | null;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// NOC (GET /api/noc/*)
// ---------------------------------------------------------------------------
export type OnuStateKey = "working" | "los" | "dying_gasp" | "offline" | "sync_mib" | "logging" | "auth_failed" | "unknown";

export interface NocDeviceLastPoll {
  status: "ok" | "error";
  message: string;
  at: string;
  durationMs: number;
  failures: number;
  retryAt: string | null;
  lastOkAt: string | null;
}

export interface NocDeviceHealthInfo {
  at: string;
  uptimeSeconds: number | null;
  description: string | null;
  version: string | null;
  cpuLoad: number | null;
  freeMemory: number | null;
  totalMemory: number | null;
  boardName: string | null;
}

export interface NocDevice {
  kind: "olt" | "router";
  id: string;
  name: string;
  host: string | null;
  configured: boolean;
  lastPoll: NocDeviceLastPoll | null;
  health: NocDeviceHealthInfo | null;
}

export interface NocSummary {
  generatedAt: string;
  poller: {
    enabled: boolean;
    running: boolean;
    lastBeatAt: string | null;
    statusAvailable: boolean;
    onuStateIntervalSec: number;
    opticalIntervalSec: number;
    trafficIntervalSec: number;
  };
  onu: { total: number; byState: Record<OnuStateKey, number>; lastSampleAt: string | null };
  pppoe: { online: number; offline: number; activeSubscriptions: number; lastSampleAt: string | null };
  devices: NocDevice[];
}

export interface NocStateChange {
  time: string;
  subscriptionId: string;
  state: OnuStateKey;
  previousState: OnuStateKey;
  customer: { id: string; code: string; name: string };
}

// ---------------------------------------------------------------------------
// Dashboard (GET /api/dashboard) & grafik NOC
// ---------------------------------------------------------------------------
export interface DashboardAccess {
  business: boolean;
  revenue: boolean;
  cash: boolean;
  technicians: boolean;
  network: boolean;
}

export interface Dashboard {
  generatedAt: string;
  timezone: string;
  today: string;
  /** "YYYY-MM", urut dari terlama. */
  months: string[];
  access: DashboardAccess;
  business: {
    subscriptions: { active: number; isolated: number; fasum: number; pendingInstall: number; suspended: number; terminated: number; live: number };
    psbPerMonth: number[];
    churnPerMonth: number[];
    netGrowthPerMonth: number[];
    lowStockCount: number;
  } | null;
  revenue: {
    mrr: { total: number; subscriptions: number; byPackage: Array<{ packageId: string; name: string; price: number; subscriptions: number; amount: number }> };
    revenuePerMonth: number[];
    revenueByMethod: { cash: number[]; transfer: number[]; gateway: number[] };
    paymentCountPerMonth: number[];
    lastMonthRevenue: number;
    overdue: { count: number; amount: number; buckets: Array<{ key: string; label: string; count: number; amount: number }> };
  } | null;
  cash: {
    accounts: Array<{ id: string; name: string; type: string; balance: number }>;
    totalBalance: number;
    incomePerMonth: number[];
    expensePerMonth: number[];
    profitPerMonth: number[];
  } | null;
  technicians: {
    items: Array<{ staffId: string; name: string; perMonth: number[]; total: number; avgHoursToSubmit: number | null; submittedSamples: number }>;
  } | null;
  network: {
    pon: Array<{ areaId: string; name: string; portCode: string | null; oltName: string | null; used: number; capacity: number; percent: number }>;
    odp: {
      total: number;
      totalPorts: number;
      usedPorts: number;
      fillPercent: number;
      buckets: Array<{ key: string; label: string; count: number }>;
      nearlyFull: Array<{ id: string; code: string; used: number; ports: number }>;
    };
    problemOnus: number;
  } | null;
}

export interface OpticalThresholds {
  rxWarnDbm: number;
  rxCritDbm: number;
  rxHighDbm: number;
  baselineDropDb: number;
}

export interface OpticalPoint {
  time: string;
  onuRxDbm: number | null;
  onuTxDbm: number | null;
  oltRxDbm: number | null;
  onuRxMinDbm?: number | null;
  onuRxMaxDbm?: number | null;
  oltRxMinDbm?: number | null;
  samples?: number;
}

export interface OpticalHistory {
  resolution: "raw" | "1h" | "6h" | "1d";
  from: string;
  to: string;
  thresholds: OpticalThresholds;
  baselineOnuRxDbm: number | null;
  points: OpticalPoint[];
}

export interface TrafficPoint {
  time: string;
  rxBps: number | null;
  txBps: number | null;
  rxBpsMax?: number | null;
  txBpsMax?: number | null;
  online?: boolean;
  onlineRatio?: number | null;
}

export interface TrafficHistory {
  resolution: "raw" | "1h";
  from: string;
  to: string;
  points: TrafficPoint[];
}

export interface OnuStateHistory {
  from: string;
  to: string;
  changes: Array<{ time: string; state: OnuStateKey }>;
  latest: { time: string; state: OnuStateKey } | null;
}

export type OpticalLevel = "ok" | "warning" | "critical" | "high";
export type OpticalReason = "rx_critical" | "rx_warning" | "rx_high" | "baseline_drop";

export interface ProblemOnu {
  subscriptionId: string;
  customer: { id: string; code: string; name: string };
  pppoeUsername: string;
  areaName: string | null;
  odpCode: string | null;
  onuRxDbm: number;
  baselineRxDbm: number | null;
  dropDb: number | null;
  level: OpticalLevel;
  reasons: OpticalReason[];
  sampleAt: string;
  state: OnuStateKey | null;
}

export interface ProblemOnuList {
  thresholds: OpticalThresholds;
  total: number;
  evaluated: number;
  items: ProblemOnu[];
}

export interface LiveTrafficPoint {
  time: string;
  rxBps: number | null;
  txBps: number | null;
  online: boolean;
  ipAddress: string | null;
  source: "live" | "stored";
}

// ---------------------------------------------------------------------------
// Helpdesk / tiket
// ---------------------------------------------------------------------------

export interface TicketSlaInfo {
  slaBreached: boolean;
  sla: { tone: "ok" | "warn" | "breach" | "none"; label: string };
}

export interface TicketListItem extends TicketSlaInfo {
  id: string;
  code: string;
  channel: TicketChannel;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  subject: string;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  subscriptionId: string | null;
  assigneeStaffId: string | null;
  assigneeName: string | null;
  workOrderId: string | null;
  slaDueAt: string;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TicketList {
  items: TicketListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<TicketStatus, number>;
}

export interface TicketBoard {
  limit: number;
  columns: { status: TicketStatus; total: number; items: TicketListItem[] }[];
}

export interface TicketSummary {
  open: number;
  breached: number;
  unassigned: number;
  mine: number;
}

export interface TicketOptions {
  handlers: { id: string; name: string }[];
  /** Teknisi aktif (id + nama) untuk dialog "Buat WO gangguan"; tersedia juga bagi kasir. */
  technicians: { id: string; name: string }[];
  slaHours: Record<TicketPriority, number>;
}

export interface TicketEvent {
  id: number;
  kind: TicketEventKind;
  visibility: TicketVisibility;
  body: string | null;
  fromStatus: TicketStatus | null;
  toStatus: TicketStatus | null;
  workOrderId: string | null;
  workOrderCode: string | null;
  meta: Record<string, unknown> | null;
  actorName: string | null;
  at: string;
}

export interface TicketNotify {
  ticketId: string;
  ok: boolean;
  text?: string;
  waMeLink?: string | null;
  error?: string;
}

export interface TicketDetail extends TicketSlaInfo {
  id: string;
  code: string;
  channel: TicketChannel;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  subject: string;
  description: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  assigneeStaffId: string | null;
  workOrderId: string | null;
  slaStartedAt: string;
  slaDueAt: string;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  resolution: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  customer: { id: string; code: string; name: string; phone: string | null; address: string | null } | null;
  subscription: { id: string; status: string; pppoeUsername: string; packageName: string | null; odpCode: string | null; portNo: number | null } | null;
  workOrder: { id: string; code: string; status: WoStatus; type: WoType; title: string } | null;
  assignee: { id: string; name: string } | null;
  events: TicketEvent[];
  messages: OutboxMessage[];
  actions: {
    update: boolean;
    assign: boolean;
    comment: boolean;
    transitions: TicketStatus[];
    reopen: boolean;
    createWorkOrder: boolean;
  };
  canViewAttachments: boolean;
  /** Hanya pada respons POST (buat tiket / ubah status). */
  notify?: TicketNotify | null;
  dispatch?: WoDispatch | null;
}

// ---------------------------------------------------------------------------
// Penagihan (job harian isolir / reminder / kandidat cabut)
// ---------------------------------------------------------------------------
export interface BillingCustomerRef {
  subscriptionId: string;
  customerId: string;
  customerCode: string;
  customerName: string;
}

export interface BillingIsolationRow extends BillingCustomerRef {
  hasPhone: boolean;
  packageName: string;
  price: number;
  nextDueDate: string;
  daysOverdue: number;
}

export interface BillingDeferredRow extends BillingIsolationRow {
  deferredUntil: string;
  deferReason: string | null;
}

export interface BillingIsolationList {
  today: string;
  mode: "manual" | "auto";
  graceDays: number;
  candidates: BillingIsolationRow[];
  deferred: BillingDeferredRow[];
}

export interface BillingReminderRow extends BillingCustomerRef {
  hasPhone: boolean;
  packageName: string;
  nextDueDate: string;
  offsetDays: number;
  templateKey: string;
  message: OutboxMessage | null;
}

export interface BillingReminderList {
  today: string;
  offsetsDays: number[];
  sendAt: string;
  whatsappAutoEnabled: boolean;
  items: BillingReminderRow[];
}

export interface BillingAgingGroup {
  group: "under_6_months" | "over_6_months";
  count: number;
  outstanding: number;
}

export interface BillingDismantleRow extends BillingCustomerRef {
  packageName: string;
  price: number;
  isolatedSince: string;
  deadline: string;
  monthsIsolated: number;
  dismantleWo: { id: string; code: string } | null;
}

export interface BillingDismantleList {
  today: string;
  months: number;
  isolatedTotal: number;
  aging: { groups: BillingAgingGroup[]; total: { count: number; outstanding: number } };
  candidates: BillingDismantleRow[];
}

export type BillingJobNameKey = "isolation" | "reminders" | "deadline";

export interface BillingJobRun {
  id: string;
  name: BillingJobNameKey;
  businessDate: string;
  trigger: "schedule" | "manual";
  status: "running" | "success" | "failed";
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
  error: string | null;
  requestedByName: string | null;
}

export interface BillingJobRuns {
  schedule: { enabled: boolean; isolationRunAt: string; remindersAt: string };
  items: BillingJobRun[];
}

export interface BillingOverview {
  today: string;
  isolation: { mode: "manual" | "auto"; graceDays: number };
  schedule: { enabled: boolean; isolationRunAt: string; remindersAt: string; dismantleCandidateMonths: number };
  whatsappAutoEnabled: boolean;
  counts: {
    isolationCandidates: number;
    deferred: number;
    remindersDue: number;
    remindersPending: number;
    remindersMissing: number;
    dismantleCandidates: number;
    isolatedTotal: number;
  };
  lastRun: BillingJobRun | null;
}
