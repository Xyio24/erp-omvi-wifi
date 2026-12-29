/**
 * Tabel otorisasi deklaratif: SATU sumber kebenaran siapa (role) boleh memanggil route API mana.
 * Dipakai test/authz-matrix.test.ts, yang menelusuri SEMUA route terdaftar di aplikasi Hono (bukan daftar
 * tulisan tangan) lalu mencocokkannya dengan tabel ini. Route baru yang belum dimasukkan ke sini membuat
 * tes gagal, jadi setiap route baru wajib diklasifikasikan (siapa yang boleh) saat dibuat.
 *
 * Aturan baca:
 *  - "staff": daftar role di bawah ini = role SELAIN owner & super_admin (keduanya selalu lolos). Artinya role yang
 *    boleh MENCAPAI handler; pembatasan lanjutan per objek (teknisi hanya WO miliknya, sales hanya lead miliknya,
 *    NIK/KTP, jenis WO, dsb.) ada di handler dan diuji di tes fiturnya masing-masing.
 *  - Akun tanpa role dan pengunjung anonim ditolak di semua route "staff" (kecuali GET /api/me untuk akun tanpa role).
 *  - "public": tanpa login, memang terbuka (daftar putih eksplisit). "auth": better-auth (login/logout/sesi).
 *  - "webhook": tanpa sesi tetapi wajib rahasia/tanda tangan; tanpa itu ditolak (400/401/503).
 *  - "portal": sesi portal pelanggan (cookie terpisah); cookie staf tidak berlaku. "portal-open": halaman login portal.
 */
import type { StaffRole } from "../src/types";

export type AuthzRule =
  | { kind: "staff"; roles: readonly StaffRole[] }
  | { kind: "public" }
  | { kind: "auth" }
  | { kind: "webhook" }
  | { kind: "portal" }
  | { kind: "portal-open" };

const staff = (...roles: StaffRole[]): AuthzRule => ({ kind: "staff", roles });
const PUBLIC: AuthzRule = { kind: "public" };
const AUTH: AuthzRule = { kind: "auth" };
const WEBHOOK: AuthzRule = { kind: "webhook" };
const PORTAL: AuthzRule = { kind: "portal" };
const PORTAL_OPEN: AuthzRule = { kind: "portal-open" };

/** Hanya owner & super_admin (role lain tidak ada yang boleh). */
const OWNER_ONLY = staff();
/** Semua role pegawai (tetap harus punya minimal satu role). */
const ANY_STAFF = staff("admin", "kasir", "teknisi", "noc", "sales");

const ADMIN_NOC = staff("admin", "noc");
const ADMIN = staff("admin");
const ADMIN_KASIR = staff("admin", "kasir");
const ADMIN_KASIR_NOC = staff("admin", "kasir", "noc");
const ADMIN_TEKNISI = staff("admin", "teknisi");
const ADMIN_SALES = staff("admin", "sales");
const ADMIN_KASIR_TEKNISI_NOC = staff("admin", "kasir", "teknisi", "noc");
const ADMIN_TEKNISI_NOC_SALES = staff("admin", "teknisi", "noc", "sales");
const ADMIN_TEKNISI_NOC = staff("admin", "teknisi", "noc");
const NOC = staff("noc");

/** Kunci: "METODE /api/path" persis seperti terdaftar di Hono (parameter :nama). */
export const AUTHZ: Record<string, AuthzRule> = {
  // /api/acs
  "DELETE /api/acs/devices/:id/link": ADMIN_NOC,

  // /api/alarms
  "DELETE /api/alarms/maintenance/:id": ADMIN_NOC,

  // /api/attachments
  "DELETE /api/attachments/:id": ADMIN,
  "DELETE /api/company/logo": OWNER_ONLY,

  // /api/cables
  "DELETE /api/cables/:id": ADMIN_NOC,

  // /api/customers
  "DELETE /api/customers/:id/portal/sessions": ADMIN_KASIR,

  // /api/finance
  "DELETE /api/finance/accounts/:id": ADMIN,
  "DELETE /api/finance/categories/:id": ADMIN,

  // /api/inventory
  "DELETE /api/inventory/items/:id": ADMIN,
  "DELETE /api/inventory/ont-models/:id": ADMIN,
  "DELETE /api/inventory/onu-devices/:id": ADMIN,
  "DELETE /api/inventory/purchase-requests/:id": ADMIN,
  "DELETE /api/inventory/suppliers/:id": ADMIN,

  // /api/leads
  "DELETE /api/leads/:id": ADMIN,

  // /api/network
  "DELETE /api/network/routers/:id": ADMIN_NOC,

  // /api/sheet-import (menu Impor Data: semua route hanya owner/super admin; langkah keuangan, timpa, dan PUT /lock lebih ketat lagi di handler)
  "DELETE /api/sheet-import/files/:id": OWNER_ONLY,
  "DELETE /api/sheet-import/session": OWNER_ONLY,

  // /api/subscriptions
  "DELETE /api/subscriptions/:id/isolation-deferral": ADMIN_KASIR,

  // /api/topology
  "DELETE /api/topology/odps/:id": ADMIN,
  "DELETE /api/topology/rks/:id": ADMIN,

  // /api/wa-targets
  "DELETE /api/wa-targets/:id": ADMIN_NOC,

  // /api/acs
  "GET /api/acs/devices": ADMIN_NOC,
  "GET /api/acs/devices/:id": ADMIN_NOC,
  "GET /api/acs/link-candidates": ADMIN_NOC,
  "GET /api/acs/runs": ADMIN_NOC,
  "GET /api/acs/runs/:id": ADMIN_NOC,
  "GET /api/acs/status": ADMIN_NOC,
  "GET /api/acs/subscriptions/:id": ADMIN_NOC,

  // /api/alarms
  "GET /api/alarms": ADMIN_NOC,
  "GET /api/alarms/:id": ADMIN_NOC,
  "GET /api/alarms/by-subscription/:id": ADMIN_NOC,
  "GET /api/alarms/count": ADMIN_NOC,
  "GET /api/alarms/history": ADMIN_NOC,
  "GET /api/alarms/maintenance": ADMIN_NOC,
  "GET /api/alarms/map": ADMIN_NOC,
  "GET /api/alarms/scopes": ADMIN_NOC,

  // /api/attachments
  "GET /api/attachments": ANY_STAFF,
  "GET /api/attachments/:id/file": ANY_STAFF,
  "GET /api/attachments/limits": ANY_STAFF,
  "GET /api/company/logo": ANY_STAFF,
  "GET /api/company/logo/info": ANY_STAFF,

  // /api/billing
  "GET /api/billing/dismantle-candidates": ADMIN_KASIR,
  "GET /api/billing/isolation-candidates": ADMIN_KASIR,
  "GET /api/billing/job-runs": ADMIN_KASIR,
  "GET /api/billing/overview": ADMIN_KASIR,
  "GET /api/billing/reminders": ADMIN_KASIR,

  // /api/cables
  "GET /api/cables": ANY_STAFF,
  "GET /api/cables/:id": ANY_STAFF,
  "GET /api/cables/summary": ANY_STAFF,

  // /api/cashier
  "GET /api/cashier/cash-accounts": ADMIN_KASIR,
  "GET /api/cashier/customers/:id": ADMIN_KASIR,
  "GET /api/cashier/lookup": ADMIN_KASIR,

  // /api/customers
  "GET /api/customers": ANY_STAFF,
  "GET /api/customers/:id": ANY_STAFF,
  "GET /api/customers/:id/portal": ADMIN_KASIR,
  "GET /api/customers/code-preview": ADMIN,

  // /api/dashboard
  "GET /api/dashboard": ANY_STAFF,

  // /api/finance
  "GET /api/finance/accounts": ADMIN_KASIR,
  "GET /api/finance/advances": ADMIN,
  "GET /api/finance/advances/:id": ADMIN,
  "GET /api/finance/advances/outstanding": ADMIN,
  "GET /api/finance/categories": ADMIN_KASIR,
  "GET /api/finance/commissions": ADMIN,
  "GET /api/finance/commissions/due": ADMIN,
  "GET /api/finance/reports/cash-flow": ADMIN,
  "GET /api/finance/reports/cashier-deposits": ADMIN_KASIR,
  "GET /api/finance/reports/profit-loss": ADMIN,
  "GET /api/finance/reports/statement": ADMIN_KASIR,
  "GET /api/finance/summary": ADMIN_KASIR,
  "GET /api/finance/transactions": ADMIN_KASIR,
  "GET /api/finance/transactions/:id": ADMIN_KASIR,
  "GET /api/finance/transfers": ADMIN_KASIR,

  // /api/go-live (Kesiapan Go-Live: pemeriksaan baca-saja)
  "GET /api/go-live": ADMIN,

  // /api/hotspot
  "GET /api/hotspot/batches": ADMIN_KASIR_NOC,
  "GET /api/hotspot/batches/:id": ADMIN_KASIR_NOC,
  "GET /api/hotspot/export.csv": ADMIN_KASIR_NOC,
  "GET /api/hotspot/meta": ADMIN_KASIR_NOC,
  "GET /api/hotspot/options": ADMIN_KASIR_NOC,
  "GET /api/hotspot/print": ADMIN_KASIR_NOC,
  "GET /api/hotspot/profiles": ADMIN_KASIR_NOC,
  "GET /api/hotspot/runs": ADMIN_KASIR_NOC,
  "GET /api/hotspot/sales": ADMIN_KASIR_NOC,
  "GET /api/hotspot/sales/:id": ADMIN_KASIR_NOC,
  "GET /api/hotspot/sales/report": ADMIN_KASIR_NOC,
  "GET /api/hotspot/vouchers": ADMIN_KASIR_NOC,

  // /api/inbox
  "GET /api/inbox/conversations": ADMIN_KASIR_NOC,
  "GET /api/inbox/conversations/:id": ADMIN_KASIR_NOC,
  "GET /api/inbox/conversations/:id/export": ADMIN,
  "GET /api/inbox/unread-count": ADMIN_KASIR_NOC,

  // /api/inventory
  "GET /api/inventory/items": ADMIN_TEKNISI,
  "GET /api/inventory/items/:id": ADMIN_TEKNISI,
  "GET /api/inventory/movements": ADMIN,
  "GET /api/inventory/my-items": ANY_STAFF,
  "GET /api/inventory/ont-models": ADMIN_NOC,
  "GET /api/inventory/onu-devices": ADMIN_NOC,
  "GET /api/inventory/onu-devices/:id": ADMIN_NOC,
  "GET /api/inventory/onu-devices/subscription-options": ADMIN,
  "GET /api/inventory/purchase-requests": ADMIN,
  "GET /api/inventory/purchase-requests/:id": ADMIN,
  "GET /api/inventory/suppliers": ADMIN,

  // /api/leads
  "GET /api/leads": ADMIN_SALES,
  "GET /api/leads/:id": ADMIN_SALES,
  "GET /api/leads/:id/history": ADMIN_SALES,
  "GET /api/leads/board": ADMIN_SALES,

  // /api/map
  "GET /api/map/features": ANY_STAFF,

  // /api/me
  "GET /api/me": ANY_STAFF,

  // /api/message-templates
  "GET /api/message-templates": ANY_STAFF,
  "GET /api/message-templates/:key": ANY_STAFF,
  "GET /api/message-templates/variables": ANY_STAFF,

  // /api/messages
  "GET /api/messages": ADMIN_KASIR_NOC,
  "GET /api/messages/recipients": ADMIN_KASIR_NOC,

  // /api/network
  "GET /api/network/reconciliation": ADMIN_NOC,
  "GET /api/network/routers": ADMIN_NOC,
  "GET /api/network/status": ADMIN_NOC,
  "GET /api/network/subscriptions/:id/preview": ADMIN_NOC,

  // /api/noc
  "GET /api/noc/problem-onus": ADMIN_NOC,
  "GET /api/noc/state-changes": ADMIN_NOC,
  "GET /api/noc/subscriptions/:id/optical": ADMIN_NOC,
  "GET /api/noc/subscriptions/:id/state": ADMIN_NOC,
  "GET /api/noc/subscriptions/:id/traffic": ADMIN_NOC,
  "GET /api/noc/subscriptions/:id/traffic/live": ADMIN_NOC,
  "GET /api/noc/summary": ADMIN_NOC,

  // /api/noc-report
  "POST /api/noc-report/send": ADMIN_NOC,

  // /api/olt
  "GET /api/olt/olts": ADMIN_NOC,
  "GET /api/olt/queue": ADMIN_NOC,
  "GET /api/olt/rotations": ADMIN_NOC,
  "GET /api/olt/runs": ADMIN_NOC,
  "GET /api/olt/runs/:id": ADMIN_NOC,
  "GET /api/olt/subscriptions/:id": ADMIN_NOC,

  // /api/packages
  "GET /api/packages": ANY_STAFF,

  // /api/payment-gateway
  "GET /api/payment-gateway/charges": ADMIN_KASIR,
  "GET /api/payment-gateway/charges/:id": ADMIN_KASIR,
  "GET /api/payment-gateway/config": ADMIN,
  "GET /api/payment-gateway/pending": ADMIN_KASIR,
  "GET /api/payment-gateway/public-settings": ADMIN_KASIR,
  "GET /api/payment-gateway/reconciliations": ADMIN,
  "GET /api/payment-gateway/reconciliations/:id": ADMIN,
  "GET /api/payment-gateway/review": ADMIN_KASIR,
  "GET /api/payment-gateway/summary": ADMIN_KASIR,

  // /api/payments
  "GET /api/payments": ADMIN_KASIR,
  "GET /api/payments/:id": ADMIN_KASIR,
  "GET /api/payments/recap": ADMIN_KASIR,

  // /api/reports
  "GET /api/reports": ANY_STAFF,
  "GET /api/reports/:id": ANY_STAFF,
  "GET /api/reports/:id/export": ANY_STAFF,

  // /api/pppoe-shared
  "GET /api/pppoe-shared": OWNER_ONLY,

  // /api/settings
  "GET /api/settings": ADMIN_NOC,
  "GET /api/settings/customer-id-strategies": ADMIN_NOC,

  // /api/sheet-import
  "GET /api/sheet-import/runs/:id/report": OWNER_ONLY,
  "GET /api/sheet-import/state": OWNER_ONLY,

  // /api/staff
  "GET /api/staff": ANY_STAFF,

  // /api/system
  "GET /api/system/device-modes": ADMIN_NOC,
  "GET /api/system/queues": ADMIN_NOC,
  "GET /api/system/status": ADMIN_NOC,

  // /api/tickets
  "GET /api/tickets": ADMIN_KASIR_TEKNISI_NOC,
  "GET /api/tickets/:id": ADMIN_KASIR_TEKNISI_NOC,
  "GET /api/tickets/board": ADMIN_KASIR_TEKNISI_NOC,
  "GET /api/tickets/options": ADMIN_KASIR_NOC,
  "GET /api/tickets/summary": ADMIN_KASIR_TEKNISI_NOC,

  // /api/topology
  "GET /api/topology/areas": ANY_STAFF,
  "GET /api/topology/areas/:id/tree": ANY_STAFF,
  "GET /api/topology/odps/available": ANY_STAFF,
  "GET /api/topology/odps/nearest": ANY_STAFF,
  "GET /api/topology/olts": ANY_STAFF,

  // /api/wa-targets
  "GET /api/wa-targets": ADMIN_KASIR_NOC,

  // /api/whatsapp
  "GET /api/whatsapp/groups": ADMIN_NOC,
  "GET /api/whatsapp/status": ADMIN_KASIR_NOC,

  // /api/work-orders
  "GET /api/work-orders": ADMIN_TEKNISI_NOC_SALES,
  "GET /api/work-orders/:id": ADMIN_TEKNISI_NOC_SALES,
  "GET /api/work-orders/board": ADMIN_TEKNISI_NOC_SALES,
  "GET /api/work-orders/options": ADMIN_TEKNISI_NOC,
  "GET /api/work-orders/pending-validation": ADMIN,
  "GET /api/work-orders/pending-validation/count": ADMIN,

  // /api/cables
  "PATCH /api/cables/:id": ADMIN_NOC,

  // /api/customers
  "PATCH /api/customers/:id": ADMIN,

  // /api/finance
  "PATCH /api/finance/accounts/:id": ADMIN,
  "PATCH /api/finance/categories/:id": ADMIN,
  "PATCH /api/finance/transactions/:id": ADMIN,

  // /api/hotspot
  "PATCH /api/hotspot/profiles/:id": ADMIN_NOC,

  // /api/inventory
  "PATCH /api/inventory/items/:id": ADMIN,
  "PATCH /api/inventory/ont-models/:id": ADMIN,
  "PATCH /api/inventory/onu-devices/:id": ADMIN,
  "PATCH /api/inventory/purchase-requests/:id": ADMIN,
  "PATCH /api/inventory/suppliers/:id": ADMIN,

  // /api/leads
  "PATCH /api/leads/:id": ADMIN_SALES,

  // /api/network
  "PATCH /api/network/routers/:id": ADMIN_NOC,

  // /api/packages
  "PATCH /api/packages/:id": ADMIN,

  // /api/staff
  "PATCH /api/staff/:id": ADMIN,

  // /api/subscriptions
  "PATCH /api/subscriptions/:id": ADMIN,

  // /api/tickets
  "PATCH /api/tickets/:id": ADMIN_KASIR_TEKNISI_NOC,

  // /api/topology
  "PATCH /api/topology/areas/:id": ADMIN_NOC,
  "PATCH /api/topology/odp-ports/:id": ADMIN_NOC,
  "PATCH /api/topology/odps/:id": ADMIN_NOC,
  "PATCH /api/topology/olts/:id": ADMIN_NOC,
  "PATCH /api/topology/rk-ports/:id": ADMIN_NOC,
  "PATCH /api/topology/rks/:id": ADMIN_NOC,

  // /api/wa-targets
  "PATCH /api/wa-targets/:id": ADMIN_NOC,

  // /api/work-orders
  "PATCH /api/work-orders/:id": ADMIN_TEKNISI_NOC_SALES,
  "PATCH /api/work-orders/:id/submission": ADMIN_TEKNISI_NOC_SALES,

  // /api/acs
  "POST /api/acs/subscriptions/:id/reboot": ADMIN_NOC,
  "POST /api/acs/subscriptions/:id/refresh": ADMIN_NOC,
  "POST /api/acs/subscriptions/:id/wifi": ADMIN_NOC,
  "POST /api/acs/sync": ADMIN_NOC,
  "POST /api/acs/test": ADMIN_NOC,

  // /api/alarms
  "POST /api/alarms/:id/ack": ADMIN_NOC,
  "POST /api/alarms/maintenance": ADMIN_NOC,

  // /api/attachments
  "POST /api/attachments": ANY_STAFF,

  // /api/billing
  "POST /api/billing/run": ADMIN,

  // /api/cables
  "POST /api/cables": ADMIN_NOC,

  // /api/customers
  "POST /api/customers": ADMIN,
  "POST /api/customers/:id/portal/login-link": ADMIN_KASIR,
  "POST /api/customers/:id/subscriptions": ADMIN,

  // /api/finance
  "POST /api/finance/accounts": ADMIN,
  "POST /api/finance/advances": ADMIN,
  "POST /api/finance/advances/:id/cancel": ADMIN,
  "POST /api/finance/advances/:id/repayments": ADMIN,
  "POST /api/finance/advances/repayments/:id/void": ADMIN,
  "POST /api/finance/cashier-deposits": ADMIN_KASIR,
  "POST /api/finance/categories": ADMIN,
  "POST /api/finance/commissions": ADMIN,
  "POST /api/finance/commissions/:id/cancel": ADMIN,
  "POST /api/finance/commissions/pay": ADMIN,
  "POST /api/finance/commissions/payouts/:payoutId/void": ADMIN,
  "POST /api/finance/transactions": ADMIN_KASIR,
  "POST /api/finance/transactions/:id/reverse": ADMIN,
  "POST /api/finance/transactions/review": ADMIN,
  "POST /api/finance/transfers": ADMIN_KASIR,

  // /api/hotspot
  "POST /api/hotspot/batches": ADMIN_NOC,
  "POST /api/hotspot/batches/:id/cancel": ADMIN_NOC,
  "POST /api/hotspot/batches/:id/sync": ADMIN_NOC,
  "POST /api/hotspot/profiles": ADMIN_NOC,
  "POST /api/hotspot/sales": ADMIN_KASIR_NOC,
  "POST /api/hotspot/sales/:id/void": ADMIN_NOC,
  "POST /api/hotspot/usage/refresh": ADMIN_NOC,
  "POST /api/hotspot/vouchers/retire": ADMIN_NOC,

  // /api/inbox
  "POST /api/inbox/conversations/:id/read": ADMIN_KASIR_NOC,
  "POST /api/inbox/conversations/:id/reply": ADMIN_KASIR_NOC,
  "POST /api/inbox/messages/:id/ticket": ADMIN_KASIR_NOC,

  // /api/inventory
  "POST /api/inventory/items": ADMIN,
  "POST /api/inventory/movements": ADMIN,
  "POST /api/inventory/ont-models": ADMIN,
  "POST /api/inventory/onu-devices": ADMIN,
  "POST /api/inventory/onu-devices/:id/credentials/reveal": NOC,
  "POST /api/inventory/onu-devices/:id/qc": ADMIN,
  "POST /api/inventory/onu-devices/:id/status": ADMIN,
  "POST /api/inventory/onu-devices/bulk": ADMIN,
  "POST /api/inventory/purchase-requests": ADMIN,
  "POST /api/inventory/purchase-requests/:id/receive": ADMIN,
  "POST /api/inventory/purchase-requests/:id/status": ADMIN,
  "POST /api/inventory/suppliers": ADMIN,

  // /api/leads
  "POST /api/leads": ADMIN_SALES,
  "POST /api/leads/:id/convert": ADMIN,
  "POST /api/leads/:id/status": ADMIN_SALES,
  "POST /api/leads/coverage": ADMIN_SALES,

  // /api/message-templates
  "POST /api/message-templates": ADMIN,
  "POST /api/message-templates/:key/reset": ADMIN,
  "POST /api/message-templates/preview": ANY_STAFF,

  // /api/messages
  "POST /api/messages": ADMIN_KASIR_NOC,
  "POST /api/messages/:id/cancel": ADMIN_KASIR_NOC,
  "POST /api/messages/:id/mark-sent": ADMIN_KASIR_NOC,
  "POST /api/messages/:id/retry": ADMIN_KASIR_NOC,
  "POST /api/messages/preview": ADMIN_KASIR_NOC,

  // /api/network
  "POST /api/network/routers": ADMIN_NOC,
  "POST /api/network/routers/:id/test": ADMIN_NOC,
  "POST /api/network/subscriptions/:id/actions": ADMIN_NOC,

  // /api/olt
  "POST /api/olt/olts/:id/test": ADMIN_NOC,
  "POST /api/olt/rotations/:id/cancel": ADMIN_NOC,
  "POST /api/olt/rotations/:id/retry": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/onu/detail": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/onu/reboot": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/onu/remove": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/onu/wifi": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/provision": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/provision/preview": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/rotate-pppoe": ADMIN_NOC,
  "POST /api/olt/subscriptions/:id/scan": ADMIN_NOC,

  // /api/packages
  "POST /api/packages": ADMIN,

  // /api/payment-gateway
  "POST /api/payment-gateway/charges/:id/dismiss": ADMIN,
  "POST /api/payment-gateway/charges/:id/post": ADMIN,
  "POST /api/payment-gateway/charges/:id/simulate": ADMIN,
  "POST /api/payment-gateway/checkout": ADMIN_KASIR,
  "POST /api/payment-gateway/events/:id/resolve": ADMIN,
  "POST /api/payment-gateway/reconciliations/run": ADMIN,

  // /api/payments
  "POST /api/payments": ADMIN_KASIR,
  "POST /api/payments/:id/confirmation": ADMIN_KASIR,
  "POST /api/payments/:id/void": ADMIN,
  "POST /api/payments/preview": ADMIN_KASIR,

  // /api/sheet-import
  "POST /api/sheet-import/apply": OWNER_ONLY,
  "POST /api/sheet-import/files": OWNER_ONLY,
  "POST /api/sheet-import/session/extend": OWNER_ONLY,
  "POST /api/sheet-import/simulate": OWNER_ONLY,

  // /api/staff
  "POST /api/staff": ADMIN,

  // /api/subscriptions
  "POST /api/subscriptions/:id/due-date": OWNER_ONLY,
  "POST /api/subscriptions/:id/move-port": ADMIN,
  "POST /api/subscriptions/:id/pppoe-password/regenerate": ADMIN,
  "POST /api/subscriptions/:id/pppoe-password/reveal": NOC,

  // /api/system
  "POST /api/system/reboot/approve": NOC,
  "POST /api/system/reboot/cancel": NOC,

  // /api/tickets
  "POST /api/tickets": ADMIN_KASIR_TEKNISI_NOC,
  "POST /api/tickets/:id/comments": ADMIN_KASIR_TEKNISI_NOC,
  "POST /api/tickets/:id/reopen": ADMIN_KASIR_NOC,
  "POST /api/tickets/:id/status": ADMIN_KASIR_TEKNISI_NOC,
  "POST /api/tickets/:id/work-order": ADMIN_KASIR_NOC,

  // /api/topology
  "POST /api/topology/areas": ADMIN_NOC,
  "POST /api/topology/odps": ADMIN_NOC,
  "POST /api/topology/olts": ADMIN_NOC,
  "POST /api/topology/olts/:id/pon-ports": ADMIN_NOC,
  "POST /api/topology/rks": ADMIN_NOC,

  // /api/wa-targets
  "POST /api/wa-targets": ADMIN_NOC,

  // /api/work-orders
  "POST /api/work-orders": ADMIN_TEKNISI_NOC_SALES,
  "POST /api/work-orders/:id/cancel": ADMIN_TEKNISI_NOC_SALES,
  "POST /api/work-orders/:id/dispatch": ADMIN_TEKNISI_NOC_SALES,
  "POST /api/work-orders/:id/return": ADMIN_TEKNISI_NOC_SALES,
  "POST /api/work-orders/:id/start": ADMIN_TEKNISI_NOC_SALES,
  "POST /api/work-orders/:id/submit": ADMIN_TEKNISI_NOC_SALES,
  // Validator WO: owner/super admin, ditambah role yang dicentang di Pengaturan > Work Order (bawaan tidak ada)
  // Keputusan #73: admin boleh memvalidasi secara bawaan; handler memeriksa work_orders.validatorRoles (diuji di work-order-validation.test.ts)
  "POST /api/work-orders/:id/validate": ADMIN,
  "POST /api/work-orders/:id/validation/preview": ADMIN,

  // /api/acs
  "PUT /api/acs/credentials": OWNER_ONLY,
  "PUT /api/company/logo": OWNER_ONLY,
  "PUT /api/acs/devices/:id/link": ADMIN_NOC,

  // /api/inbox
  "PUT /api/inbox/conversations/:id/assignee": ADMIN_KASIR_NOC,
  "PUT /api/inbox/conversations/:id/customer": ADMIN_KASIR_NOC,
  "PUT /api/inbox/conversations/:id/status": ADMIN_KASIR_NOC,

  // /api/message-templates
  "PUT /api/message-templates/:key": ADMIN,

  // /api/olt
  "PUT /api/olt/olts/:id/live": OWNER_ONLY,

  // /api/payment-gateway
  "PUT /api/payment-gateway/credentials": OWNER_ONLY,

  // /api/pppoe-shared (password PPPoE bersama, keputusan #40a; nilai hanya ditulis, tidak pernah dikirim balik)
  "PUT /api/pppoe-shared/password": OWNER_ONLY,

  // /api/settings
  // Per kunci: hanya payment_instructions yang boleh diubah admin (diuji di security.test.ts); kunci lain khusus owner/super admin
  "PUT /api/settings/:key": OWNER_ONLY,

  // /api/sheet-import (kunci penyimpanan impor). Owner dan super admin mencapai handler (badan {} dijawab 400); di dalam handler
  // hanya peran owner yang boleh mengubah kunci, dan membukanya butuh login < 8 jam (diuji di sheet-import.test.ts, blok "kunci penyimpanan")
  "PUT /api/sheet-import/lock": OWNER_ONLY,

  // /api/subscriptions
  "PUT /api/subscriptions/:id/isolation-deferral": ADMIN_KASIR,
  "PUT /api/subscriptions/:id/pppoe-password": OWNER_ONLY,

  // /api/tickets
  "PUT /api/tickets/:id/assignee": ADMIN_KASIR_TEKNISI_NOC,

  // /api/work-orders
  "PUT /api/work-orders/:id/assignees": ADMIN_TEKNISI_NOC_SALES,

  // Di luar sesi staf
  "GET /api/auth/*": AUTH,
  "POST /api/auth/*": AUTH,
  "GET /api/health": PUBLIC,
  "GET /api/public/brand": PUBLIC,
  "GET /api/public/company/logo": PUBLIC,
  "GET /api/public/isolir": PUBLIC,
  "POST /api/public/cek-tagihan": PUBLIC,
  "POST /api/webhooks/payments/:provider": WEBHOOK,
  "POST /api/webhooks/waha": WEBHOOK,
  "GET /api/portal/config": PORTAL_OPEN,
  "POST /api/portal/otp/request": PORTAL_OPEN,
  "POST /api/portal/otp/verify": PORTAL_OPEN,
  "POST /api/portal/link/consume": PORTAL_OPEN,
  "GET /api/portal/home": PORTAL,
  "GET /api/portal/payments": PORTAL,
  "GET /api/portal/payments/:id/receipt": PORTAL,
  "GET /api/portal/profile": PORTAL,
  "GET /api/portal/tickets": PORTAL,
  "GET /api/portal/tickets/:id": PORTAL,
  "GET /api/portal/wifi": PORTAL,
  "POST /api/portal/checkout": PORTAL,
  "POST /api/portal/logout": PORTAL,
  "POST /api/portal/logout-all": PORTAL,
  "POST /api/portal/tickets": PORTAL,
  "POST /api/portal/tickets/:id/comments": PORTAL,
  "POST /api/portal/wifi": PORTAL,
};
