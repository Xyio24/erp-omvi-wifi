/**
 * Isi menu utama staf: urutan, peran yang melihat, dan lencana. Predikat `visible` di bawah ini adalah
 * keputusan owner (wave-6 #130/#153) dan disalin APA ADANYA dari kerangka lama: jangan diubah tanpa keputusan baru.
 */
import { accessibleReports, canReadCustomers, canUseTickets, canUseWorkOrders, leadScopeForRoles, ticketPermissions, woPermissions } from "@omvi/core";
import type { StaffRole } from "../../lib/types";
import type { NavIconKey } from "../ui/icons";

export interface NavItem {
  to: NavIconKey;
  label: string;
  /** Lencana jumlah di samping label ("tickets" = tiket berjalan, merah bila ada yang terlambat). */
  counter?: "tickets";
  /** Lencana dari komponen modulnya sendiri (Menunggu Validasi, Inbox, Alarm). */
  badge?: "validation" | "inbox" | "alarms";
  /** Tampilkan hanya bila role pengguna memenuhi syarat (bawaan: semua). */
  visible?: (roles: readonly StaffRole[]) => boolean;
}

export interface NavGroup {
  section: string;
  items: NavItem[];
}

/** Filter visibilitas menu: owner & super admin selalu boleh (sama dengan requireRole di API). */
const anyOf =
  (...allowed: StaffRole[]) =>
  (roles: readonly StaffRole[]) =>
    roles.some((r) => r === "owner" || r === "super_admin" || allowed.includes(r));

// Urutan menu: Dashboard; Pelanggan, Lead & Sales, Work Order, Menunggu Validasi, Tiket, Inbox WhatsApp, Tugas Saya, Aplikasi Teknisi (HP),
// Kasir, Penagihan, Keuangan (termasuk Pembayaran Online), Inventaris, Laporan; Topologi FTTH, Peta Jaringan, NOC, Alarm, Provisioning ONU,
// Perangkat ACS, Router MikroTik, Voucher Hotspot, Rekonsiliasi MikroTik; Pesan WhatsApp, Template Pesan, Pegawai & Akses, Pengaturan,
// Status Server, Kesiapan Go-Live, Impor Data (owner dan super admin), Bantuan (terakhir, semua peran). Lencana: Menunggu Validasi, Tiket, Inbox (belum dibaca), Alarm (alarm akar aktif).
export const NAV: readonly NavGroup[] = [
  {
    section: "Utama",
    items: [{ to: "/", label: "Dashboard" }],
  },
  {
    section: "Operasional",
    items: [
      { to: "/customers", label: "Pelanggan", visible: (roles) => canReadCustomers(roles) },
      { to: "/leads", label: "Lead & Sales", visible: (roles) => leadScopeForRoles(roles) !== null },
      { to: "/work-orders", label: "Work Order", visible: (roles) => canUseWorkOrders(woPermissions(roles)) },
      { to: "/work-orders/validation", label: "Menunggu Validasi", visible: anyOf("admin"), badge: "validation" },
      { to: "/tickets", label: "Tiket", counter: "tickets", visible: (roles) => canUseTickets(ticketPermissions(roles)) },
      { to: "/inbox", label: "Inbox WhatsApp", visible: anyOf("admin", "kasir", "noc"), badge: "inbox" },
      { to: "/my-tasks", label: "Tugas Saya", visible: (roles) => roles.includes("teknisi") },
      // Area teknisi di HP (PWA, bisa dipakai tanpa sinyal) dengan tata letak sendiri
      { to: "/teknisi", label: "Aplikasi Teknisi (HP)", visible: (roles) => roles.includes("teknisi") },
      { to: "/kasir", label: "Kasir", visible: anyOf("kasir", "admin") },
      { to: "/penagihan", label: "Penagihan", visible: anyOf("kasir", "admin") },
      { to: "/finance", label: "Keuangan", visible: anyOf("admin", "kasir") },
      { to: "/inventory", label: "Inventaris", visible: anyOf("admin", "teknisi", "noc") },
      { to: "/laporan", label: "Laporan", visible: (roles) => accessibleReports(roles).length > 0 },
    ],
  },
  {
    section: "Jaringan",
    items: [
      { to: "/topology", label: "Topologi FTTH" },
      { to: "/map", label: "Peta Jaringan" },
      { to: "/noc", label: "NOC", visible: anyOf("admin", "noc") },
      { to: "/noc/alarms", label: "Alarm", visible: anyOf("admin", "noc"), badge: "alarms" },
      { to: "/noc/provisioning", label: "Provisioning ONU", visible: anyOf("admin", "noc") },
      { to: "/noc/acs", label: "Perangkat ACS", visible: anyOf("admin", "noc") },
      { to: "/network/routers", label: "Router MikroTik", visible: anyOf("admin", "noc") },
      { to: "/voucher-hotspot", label: "Voucher Hotspot", visible: anyOf("admin", "noc", "kasir") },
      { to: "/network/reconciliation", label: "Rekonsiliasi MikroTik", visible: anyOf("admin", "noc") },
    ],
  },
  {
    section: "Sistem",
    items: [
      { to: "/messages", label: "Pesan WhatsApp", visible: anyOf("admin", "kasir", "noc") },
      // Keputusan owner #130/#153: tersembunyi bagi kasir, sales, dan teknisi (GET /api/settings juga hanya admin & NOC)
      { to: "/templates", label: "Template Pesan", visible: anyOf("admin", "noc") },
      { to: "/staff", label: "Pegawai & Akses", visible: anyOf("admin", "noc") },
      { to: "/settings", label: "Pengaturan", visible: anyOf("admin", "noc") },
      { to: "/system", label: "Status Server", visible: anyOf("admin", "noc") },
      { to: "/go-live", label: "Kesiapan Go-Live", visible: anyOf("admin") },
      // Permintaan owner: "buatkan menu khusus di web frontend supaya bisa langsung import dari web". Hanya owner dan
      // super admin (anyOf() tanpa peran tambahan), sama dengan requireRole() di semua route /api/sheet-import;
      // admin dan peran lain tidak melihat menunya dan jawaban API-nya 403. Menyimpan langkah keuangan lebih ketat lagi
      // (hanya owner), diatur di halaman dan di server.
      { to: "/impor-data", label: "Impor Data", visible: anyOf() },
      // Panduan per peran; selalu paling bawah dan terlihat oleh semua peran
      { to: "/bantuan", label: "Bantuan" },
    ],
  },
];

/** Murni (diuji): grup menu yang terlihat untuk peran ini (grup tanpa item terlihat dibuang). */
export function visibleNav(roles: readonly StaffRole[], groups: readonly NavGroup[] = NAV): NavGroup[] {
  return groups
    .map((g) => ({ section: g.section, items: g.items.filter((item) => !item.visible || item.visible(roles)) }))
    .filter((g) => g.items.length > 0);
}

/**
 * Murni (diuji): tujuan menu yang sedang aktif untuk path ini, dengan awalan terpanjang. "/" hanya cocok persis;
 * "/work-orders/validation" mengalahkan "/work-orders" (dulu keduanya menyala bersamaan), sedangkan detail
 * "/work-orders/<id>" tetap menyalakan Work Order.
 */
export function activeNavTo(pathname: string, items: readonly Pick<NavItem, "to">[]): NavIconKey | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  let best: NavIconKey | null = null;
  for (const { to } of items) {
    const hit = to === "/" ? path === "/" : path === to || path.startsWith(`${to}/`);
    if (hit && (best === null || to.length > best.length)) best = to;
  }
  return best;
}

/** Semua item menu (untuk judul cadangan tab peramban), tanpa memandang peran. */
export const ALL_NAV_ITEMS: readonly NavItem[] = NAV.flatMap((g) => g.items);

/** Murni (diuji): judul cadangan tab peramban dari menu, mis. "/customers/123" -> "Pelanggan". */
export function navTitleFor(pathname: string): string | null {
  const to = activeNavTo(pathname, ALL_NAV_ITEMS);
  return to ? (ALL_NAV_ITEMS.find((i) => i.to === to)?.label ?? null) : null;
}

/** Inisial untuk tombol akun: dua huruf dari dua kata pertama, mis. "Admin Contoh" -> "AC". */
export function initials(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}
