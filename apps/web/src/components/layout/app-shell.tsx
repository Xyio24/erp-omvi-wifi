import { accessibleReports, canReadCustomers, canUseTickets, canUseWorkOrders, leadScopeForRoles, ticketPermissions, woPermissions } from "@omvi/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  BellRing,
  BookOpen,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  Handshake,
  Inbox,
  LifeBuoy,
  Landmark,
  Ticket,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  MessageCircle,
  MessageSquareText,
  Network,
  PlugZap,
  RadioTower,
  Siren,
  Server,
  Rocket,
  Router as RouterIcon,
  Scale,
  Settings,
  UserCog,
  Users,
  Smartphone,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { logoutWarning, performLogout } from "../../pwa/logout";
import { errorMessage } from "../../lib/api";
import { meQuery, ticketSummaryQuery } from "../../lib/queries";
import { AlarmNavBadge } from "../../routes/alarms/common";
import { InboxNavBadge } from "../../routes/inbox/badge";
import { ValidationNavBadge } from "../../routes/work-orders/validation-badge";
import { ROLE_LABELS, type StaffRole } from "../../lib/types";
import { cn } from "../../lib/utils";
import { RebootBanner } from "../system/reboot";
import { Button } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  soon?: string;
  /** Lencana jumlah di samping label ("tickets" = tiket berjalan, merah bila ada yang terlambat). */
  counter?: "tickets";
  /** Tampilkan hanya bila role pengguna memenuhi syarat (bawaan: semua). */
  visible?: (roles: readonly StaffRole[]) => boolean;
  /** Penanda kecil di ujung kanan menu (mis. jumlah yang menunggu). */
  badge?: ReactNode;
}

/** Filter visibilitas menu: owner & super admin selalu boleh (sama dengan requireRole di API). */
const anyOf =
  (...allowed: StaffRole[]) =>
  (roles: readonly StaffRole[]) =>
    roles.some((r) => r === "owner" || r === "super_admin" || allowed.includes(r));

// Urutan menu: Dashboard; Pelanggan, Lead & Sales, Work Order, Menunggu Validasi, Tiket, Inbox WhatsApp, Tugas Saya, Aplikasi Teknisi (HP),
// Kasir, Penagihan, Keuangan (termasuk Pembayaran Online), Inventaris, Laporan; Topologi FTTH, Peta Jaringan, NOC, Alarm, Provisioning ONU,
// Perangkat ACS, Router MikroTik, Voucher Hotspot, Rekonsiliasi MikroTik; Pesan WhatsApp, Template Pesan, Pegawai & Akses, Pengaturan,
// Status Server, Kesiapan Go-Live, Bantuan (terakhir, semua peran). Lencana: Menunggu Validasi, Tiket, Inbox (belum dibaca), Alarm (alarm akar aktif).
const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Utama",
    items: [{ to: "/", label: "Dashboard", icon: LayoutDashboard }],
  },
  {
    section: "Operasional",
    items: [
      { to: "/customers", label: "Pelanggan", icon: Users, visible: (roles) => canReadCustomers(roles) },
      { to: "/leads", label: "Lead & Sales", icon: Handshake, visible: (roles) => leadScopeForRoles(roles) !== null },
      { to: "/work-orders", label: "Work Order", icon: ClipboardList, visible: (roles) => canUseWorkOrders(woPermissions(roles)) },
      { to: "/work-orders/validation", label: "Menunggu Validasi", icon: ClipboardCheck, visible: anyOf("admin"), badge: <ValidationNavBadge /> },
      { to: "/tickets", label: "Tiket", icon: LifeBuoy, counter: "tickets", visible: (roles) => canUseTickets(ticketPermissions(roles)) },
      { to: "/inbox", label: "Inbox WhatsApp", icon: Inbox, visible: anyOf("admin", "kasir", "noc"), badge: <InboxNavBadge /> },
      { to: "/my-tasks", label: "Tugas Saya", icon: ClipboardCheck, visible: (roles) => roles.includes("teknisi") },
      // Area teknisi di HP (PWA, bisa dipakai tanpa sinyal) dengan tata letak sendiri
      { to: "/teknisi", label: "Aplikasi Teknisi (HP)", icon: Smartphone, visible: (roles) => roles.includes("teknisi") },
      { to: "/kasir", label: "Kasir", icon: Banknote, visible: anyOf("kasir", "admin") },
      { to: "/penagihan", label: "Penagihan", icon: BellRing, visible: anyOf("kasir", "admin") },
      { to: "/finance", label: "Keuangan", icon: Landmark, visible: anyOf("admin", "kasir") },
      { to: "/inventory", label: "Inventaris", icon: Boxes, visible: anyOf("admin", "teknisi", "noc") },
      { to: "/laporan", label: "Laporan", icon: BarChart3, visible: (roles) => accessibleReports(roles).length > 0 },
    ],
  },
  {
    section: "Jaringan",
    items: [
      { to: "/topology", label: "Topologi FTTH", icon: Network },
      { to: "/map", label: "Peta Jaringan", icon: MapIcon },
      { to: "/noc", label: "NOC", icon: RadioTower, visible: anyOf("admin", "noc") },
      { to: "/noc/alarms", label: "Alarm", icon: Siren, visible: anyOf("admin", "noc"), badge: <AlarmNavBadge /> },
      { to: "/noc/provisioning", label: "Provisioning ONU", icon: PlugZap, visible: anyOf("admin", "noc") },
      { to: "/noc/acs", label: "Perangkat ACS", icon: Cpu, visible: anyOf("admin", "noc") },
      { to: "/network/routers", label: "Router MikroTik", icon: RouterIcon, visible: anyOf("admin", "noc") },
      { to: "/voucher-hotspot", label: "Voucher Hotspot", icon: Ticket, visible: anyOf("admin", "noc", "kasir") },
      { to: "/network/reconciliation", label: "Rekonsiliasi MikroTik", icon: Scale, visible: anyOf("admin", "noc") },
    ],
  },
  {
    section: "Sistem",
    items: [
      { to: "/messages", label: "Pesan WhatsApp", icon: MessageCircle, visible: anyOf("admin", "kasir", "noc") },
      // Keputusan owner #130/#153: tersembunyi bagi kasir, sales, dan teknisi (GET /api/settings juga hanya admin & NOC)
      { to: "/templates", label: "Template Pesan", icon: MessageSquareText, visible: anyOf("admin", "noc") },
      { to: "/staff", label: "Pegawai & Akses", icon: UserCog, visible: anyOf("admin", "noc") },
      { to: "/settings", label: "Pengaturan", icon: Settings, visible: anyOf("admin", "noc") },
      { to: "/system", label: "Status Server", icon: Server, visible: anyOf("admin", "noc") },
      { to: "/go-live", label: "Kesiapan Go-Live", icon: Rocket, visible: anyOf("admin") },
      // Panduan per peran; selalu paling bawah dan terlihat oleh semua peran
      { to: "/bantuan", label: "Bantuan", icon: BookOpen },
    ],
  },
];

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useQuery(meQuery);
  const roles = me?.roles ?? [];
  const tickets = useQuery(ticketSummaryQuery(canUseTickets(ticketPermissions(roles))));
  return (
    <nav className="flex flex-1 flex-col gap-6 overflow-y-auto px-3 py-4">
      {NAV.map((group) => (
        <div key={group.section}>
          <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-brand-200/70">{group.section}</p>
          <ul className="space-y-0.5">
            {group.items.filter((item) => !item.visible || item.visible(roles)).map((item) => (
              <li key={item.to}>
                {item.soon ? (
                  <span
                    className="flex cursor-not-allowed items-center gap-3 rounded-md px-3 py-2 text-sm text-brand-100/40"
                    title={`Menyusul di ${item.soon}`}
                  >
                    <item.icon className="size-4" />
                    <span className="flex-1">{item.label}</span>
                    <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px]">{item.soon}</span>
                  </span>
                ) : (
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    activeOptions={{ exact: item.to === "/" || item.to === "/noc" }}
                    className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-brand-50/85 transition-colors hover:bg-white/10 hover:text-white"
                    activeProps={{ className: "bg-white/15 font-medium text-white" }}
                  >
                    <item.icon className="size-4" />
                    <span className="flex-1">{item.label}</span>
                    {item.counter === "tickets" && tickets.data && tickets.data.open > 0 && (
                      <span
                        className={cn(
                          "rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                          tickets.data.breached > 0 ? "bg-red-500 text-white" : "bg-white/20 text-white",
                        )}
                        title={tickets.data.breached > 0 ? `${tickets.data.open} tiket berjalan, ${tickets.data.breached} terlambat` : `${tickets.data.open} tiket berjalan`}
                      >
                        {tickets.data.open}
                      </span>
                    )}
                    {item.badge}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  return (
    <div className="flex h-14 items-center gap-2.5 border-b border-white/10 px-5">
      <img src="/favicon.svg" alt="" className="size-7" />
      <div className="leading-tight">
        <p className="text-sm font-semibold text-white">OMVI ERP</p>
        <p className="text-[11px] text-brand-200/80">ISP FTTH</p>
      </div>
    </div>
  );
}

export function AppShell() {
  const { data: me } = useQuery(meQuery);
  const [mobileOpen, setMobileOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { confirm } = useConfirm();

  async function logout() {
    // Draf & antrean PWA teknisi di perangkat ini ikut terhapus saat keluar: minta konfirmasi bila ada
    const warning = await logoutWarning();
    if (warning && !(await confirm({ title: "Keluar dari aplikasi?", message: warning, confirmLabel: "Ya, keluar", destructive: true }))) return;
    try {
      await performLogout();
    } catch (e) {
      toast.error(e instanceof Error ? errorMessage(e) : "Gagal keluar");
      return;
    }
    qc.clear();
    await navigate({ to: "/login" });
  }

  return (
    <div className="flex h-full">
      {/* Sidebar desktop */}
      <aside className="hidden w-60 shrink-0 flex-col bg-brand-900 lg:flex">
        <Brand />
        <Sidebar />
      </aside>

      {/* Sidebar mobile */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative flex h-full w-64 flex-col bg-brand-900">
            <button
              className="absolute right-2 top-3 rounded p-1.5 text-white/80 hover:bg-white/10"
              onClick={() => setMobileOpen(false)}
              aria-label="Tutup menu"
            >
              <X className="size-5" />
            </button>
            <Brand />
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
          <button className="rounded p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Buka menu">
            <Menu className="size-5" />
          </button>
          <div className="flex-1" />
          {me && (
            <div className="flex items-center gap-3">
              <div className="hidden text-right leading-tight sm:block">
                <p className="text-sm font-medium text-slate-800">{me.name}</p>
                <p className="text-xs text-slate-500">{me.roles.map((r) => ROLE_LABELS[r]).join(", ") || "Tanpa role"}</p>
              </div>
              <div className="flex size-8 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-800">
                {me.name.slice(0, 1).toUpperCase()}
              </div>
              <Button variant="ghost" size="icon" onClick={logout} title="Keluar" aria-label="Keluar">
                <LogOut className="size-4" />
              </Button>
            </div>
          )}
        </header>
        <RebootBanner />
        <main className={cn("min-h-0 flex-1 overflow-y-auto")}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Pembungkus konten halaman standar (padding & lebar maksimum). */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mx-auto max-w-7xl px-4 py-6 lg:px-8", className)}>{children}</div>;
}
