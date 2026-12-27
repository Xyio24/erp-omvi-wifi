/**
 * Kerangka aplikasi staf (gelombang 7, rencana bagian 5 "Shell").
 *
 * - Desktop (>= 1024px): sidebar kaca 248px (merek, "Menu utama", kaki berisi nama perusahaan dan versi build).
 * - HP/tablet: laci <dialog> bawaan berbingkai kaca (Esc, fokus terkunci, latar inert), dibuka tombol menu 44px.
 *   Sidebar desktop dan isi laci tidak pernah dirender bersamaan: hanya satu navigasi "Menu utama" di DOM.
 * - Bilah atas kaca 56px melayang di atas <main>; <main> tetap wadah gulir (peta memakai h-full, Lead cepat
 *   menggulir <main>), isinya bergulir di bawah bilah (kaca membiaskan isi asli, bukan hiasan).
 * - Kanan bilah atas: penanda reboot (noc/owner/super admin), chip LIVE (owner/super_admin/admin/noc, Q4), dan
 *   menu akun (nama, peran, "Efek kaca" Penuh/Ringan/Mati, Keluar).
 * - Tautan "Lewati ke konten" adalah elemen pertama yang bisa difokus.
 */
import { canUseTickets, ticketPermissions } from "@omvi/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { LogOut, Menu as MenuIcon, Radio, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { toast } from "sonner";
import { errorMessage } from "../../lib/api";
import { useBrand } from "../../lib/brand";
import { BUILD_ID } from "../../lib/build-info";
import { cn } from "../../lib/cn";
import { liveSummary, useDeviceModes } from "../../lib/device-modes";
import { GLASS_PREF_HINTS, GLASS_PREF_LABELS, GLASS_PREFS, useGlassPref } from "../../lib/glass-pref";
import { APP_TITLE, TITLE_PRIORITY_FALLBACK, usePageTitle } from "../../lib/page-title";
import { meQuery, ticketSummaryQuery } from "../../lib/queries";
import { DEVICE_MODE } from "../../lib/status";
import { ROLE_LABELS, type StaffRole } from "../../lib/types";
import { useMediaQuery } from "../../lib/use-media-query";
import { endImportSession } from "../../pwa/import-session";
import { logoutWarning, performLogout } from "../../pwa/logout";
import { AlarmNavBadge } from "../../routes/alarms/common";
import { InboxNavBadge } from "../../routes/inbox/badge";
import { ValidationNavBadge } from "../../routes/work-orders/validation-badge";
import { BrandLogo } from "../brand/brand-logo";
import { RebootChip } from "../system/reboot";
import { Button, CountBadge, GlassSurface, Menu, type MenuEntry } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { NAV_ICONS } from "../ui/icons";
import { activeNavTo, initials, navTitleFor, visibleNav, type NavItem } from "./nav-model";

const DESKTOP_QUERY = "(min-width: 1024px)";
export const MAIN_ID = "konten";

// ---------------------------------------------------------------------------
// Menu utama
// ---------------------------------------------------------------------------

function TicketCounter({ descriptionId }: { descriptionId: string }) {
  const { data: me } = useQuery(meQuery);
  const enabled = canUseTickets(ticketPermissions(me?.roles ?? []));
  const tickets = useQuery(ticketSummaryQuery(enabled));
  const open = tickets.data?.open ?? 0;
  const breached = tickets.data?.breached ?? 0;
  return (
    <>
      {open > 0 && <CountBadge count={open} tone={breached > 0 ? "alert" : "neutral"} />}
      <span id={descriptionId} hidden>
        {open > 0 ? (breached > 0 ? `${open} tiket berjalan, ${breached} terlambat` : `${open} tiket berjalan`) : ""}
      </span>
    </>
  );
}

function NavBadge({ item, descriptionId }: { item: NavItem; descriptionId: string }) {
  if (item.counter === "tickets") return <TicketCounter descriptionId={descriptionId} />;
  if (item.badge === "validation") return <ValidationNavBadge descriptionId={descriptionId} />;
  if (item.badge === "inbox") return <InboxNavBadge descriptionId={descriptionId} />;
  if (item.badge === "alarms") return <AlarmNavBadge descriptionId={descriptionId} />;
  return null;
}

function NavRow({ item, current, onNavigate }: { item: NavItem; current: boolean; onNavigate?: () => void }) {
  const descId = useId();
  const hasBadge = Boolean(item.counter || item.badge);
  const Icon = NAV_ICONS[item.to].icon;
  return (
    <li>
      <Link
        to={item.to}
        onClick={onNavigate}
        // Penanda aktif dihitung sendiri (awalan terpanjang, lihat activeNavTo); Link tidak menandai apa pun
        activeOptions={{ exact: true, includeSearch: false }}
        activeProps={{}}
        aria-current={current ? "page" : undefined}
        aria-describedby={hasBadge ? descId : undefined}
        className={cn(
          "flex min-h-10 items-center gap-3 rounded-chip px-3 text-sm transition-colors pointer-coarse:min-h-11",
          // Item aktif di dalam kaca selalu putih padat (aturan kaca 3): ikon aksen #0A84FF 3,65:1, teks #0066CC 5,57:1
          current ? "bg-surface font-semibold text-primary-ink shadow-raised" : "text-ink hover:bg-ink/6 active:bg-ink/10",
        )}
      >
        <Icon className={cn("size-4 shrink-0", current ? "text-primary" : "text-ink-soft")} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {hasBadge && <NavBadge item={item} descriptionId={descId} />}
      </Link>
    </li>
  );
}

function MainNav({ roles, onNavigate }: { roles: readonly StaffRole[]; onNavigate?: () => void }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const groups = visibleNav(roles);
  const current = activeNavTo(
    pathname,
    groups.flatMap((g) => g.items),
  );
  const baseId = useId();
  return (
    <nav aria-label="Menu utama" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4">
      <div className="flex flex-col gap-5">
        {groups.map((group, gi) => (
          <div key={group.section}>
            <p id={`${baseId}-g${gi}`} className="px-3 pb-1.5 text-xs font-semibold text-ink-soft">
              {group.section}
            </p>
            <ul aria-labelledby={`${baseId}-g${gi}`} className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <NavRow key={item.to} item={item} current={item.to === current} onNavigate={onNavigate} />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

function ShellBrand({ trailing }: { trailing?: ReactNode }) {
  const brand = useBrand();
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-outline px-4">
      {/* Nama tautan = teks yang terlihat ("OMVI NET ERP"); sengaja tanpa kata "Dashboard" agar tidak bentrok dengan menu */}
      <Link to="/" className="flex min-h-11 min-w-0 items-center gap-2 rounded-chip">
        <BrandLogo variant="shell" logoUrl={brand?.logoUrl} name={brand?.companyName} />
        <span className="shrink-0 text-xs font-medium text-ink-soft">ERP</span>
      </Link>
      {trailing && <div className="ml-auto shrink-0">{trailing}</div>}
    </div>
  );
}

/** Kaki menu: info dukungan nyata (nama perusahaan dan versi build), landmark footer (R-39). */
function ShellFooter({ srOnly }: { srOnly?: boolean }) {
  const brand = useBrand();
  return (
    <footer className={srOnly ? "sr-only" : "shrink-0 border-t border-outline px-6 py-3 text-xs text-ink-soft"}>
      <p className="truncate font-medium">{brand?.companyName || "OMVI NET"}</p>
      <p>
        Versi <span className="font-mono">{BUILD_ID}</span>
      </p>
    </footer>
  );
}

// ---------------------------------------------------------------------------
// Laci HP (<dialog> bawaan)
// ---------------------------------------------------------------------------

function Drawer({ id, open, onClose, roles }: { id: string; open: boolean; onClose: () => void; roles: readonly StaffRole[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <GlassSurface
      as="dialog"
      id={id}
      variant="frame"
      // Laci berisi daftar teks yang panjang: refraksi mesin membuat judul halaman di belakang ikut terbaca samar
      // di sela baris menu (QA 390px, Penuh). Batas blur CSS memberi kaca yang sama tanpa bayangan teks itu.
      max="css"
      ref={ref as never}
      aria-label="Menu"
      onClose={(e) => {
        if (e.target === ref.current) onClose();
      }}
      onClick={(e) => {
        // Klik di latar (di luar kotak laci) menutup; laci hanya berisi tautan, tidak ada isian yang bisa hilang
        if (e.target === ref.current) onClose();
      }}
      className={cn(
        "m-0 h-dvh max-h-none w-[min(20rem,85vw)] max-w-none border-0 border-r border-outline p-0 text-ink shadow-floating backdrop:bg-scrim",
        "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]",
      )}
    >
      {open && (
        <div className="flex h-full flex-col">
          <ShellBrand
            trailing={
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Tutup menu" className="size-11 text-ink-soft pointer-coarse:size-11">
                <X className="size-5" aria-hidden />
              </Button>
            }
          />
          <MainNav roles={roles} onNavigate={onClose} />
          <ShellFooter />
        </div>
      )}
    </GlassSurface>
  );
}

// ---------------------------------------------------------------------------
// Bilah atas
// ---------------------------------------------------------------------------

/** Chip LIVE (Q4): satu-satunya chip merah padat; hanya diminta untuk owner/super_admin/admin/noc. */
function LiveChip({ roles }: { roles: readonly StaffRole[] | undefined }) {
  const modes = useDeviceModes(roles);
  const summary = liveSummary(modes);
  if (!summary) return null;
  const device = summary.replace(/^LIVE: /, "");
  return (
    <div role="status" className="flex">
      <span
        title={DEVICE_MODE.live.sentence(device)}
        className="inline-flex h-9 max-w-56 items-center gap-1.5 rounded-chip bg-danger-strong px-2.5 text-xs font-semibold text-on-primary pointer-coarse:h-11"
      >
        {/* Radio = siaran langsung: perintah benar-benar dikirim ke perangkat */}
        <Radio className="size-3.5 shrink-0" aria-hidden />
        <span>
          LIVE<span className="max-sm:sr-only">:</span>
        </span>
        <span className="truncate max-sm:sr-only">{device}</span>
      </span>
    </div>
  );
}

function UserMenu({ name, roles, onLogout }: { name: string; roles: readonly StaffRole[]; onLogout: () => void }) {
  const glass = useGlassPref();
  const items: MenuEntry[] = [
    { type: "label", label: "Efek kaca" },
    ...GLASS_PREFS.map(
      (p): MenuEntry => ({ type: "radio", label: GLASS_PREF_LABELS[p], hint: GLASS_PREF_HINTS[p], checked: glass.pref === p, onSelect: () => glass.setPref(p) }),
    ),
    { type: "separator" },
    { label: "Keluar", onSelect: onLogout, icon: <LogOut /> },
  ];
  return (
    <Menu
      variant="ghost"
      size="sm"
      solid
      triggerLabel={`Akun ${name}`}
      triggerClassName="h-11 gap-2 px-1.5 pointer-coarse:h-11 lg:pr-3"
      trigger={
        <>
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-xs font-semibold text-primary-ink">
            {initials(name)}
          </span>
          <span className="hidden max-w-48 truncate text-sm font-medium text-ink lg:inline">{name}</span>
        </>
      }
      header={
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{name}</p>
          <p className="text-xs text-ink-soft">{roles.map((r) => ROLE_LABELS[r]).join(", ") || "Tanpa peran"}</p>
        </div>
      }
      items={items}
    />
  );
}

/** Lebar scrollbar <main>: bilah atas berhenti sebelum scrollbar supaya panah gulir tidak tertutup. */
function useScrollbarWidth(el: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setW(Math.max(0, node.offsetWidth - node.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [el]);
  return w;
}

// ---------------------------------------------------------------------------
// Kerangka
// ---------------------------------------------------------------------------

export function AppShell() {
  const { data: me } = useQuery(meQuery);
  const roles = me?.roles ?? [];
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerId = useId();
  const mainRef = useRef<HTMLElement>(null);
  const scrollbar = useScrollbarWidth(mainRef);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { confirm } = useConfirm();

  // Judul tab cadangan dari menu; PageHeader halaman menimpanya (prioritas lebih tinggi)
  usePageTitle(navTitleFor(pathname), APP_TITLE, TITLE_PRIORITY_FALLBACK);

  // Laci ditutup saat pindah halaman atau saat layar melebar ke ukuran desktop
  useEffect(() => setDrawerOpen(false), [pathname]);
  useEffect(() => {
    if (desktop) setDrawerOpen(false);
  }, [desktop]);

  async function logout() {
    // Draf & antrean PWA teknisi di perangkat ini ikut terhapus saat keluar: minta konfirmasi bila ada
    const warning = await logoutWarning();
    if (warning && !(await confirm({ title: "Keluar dari aplikasi?", message: warning, confirmLabel: "Keluar dan hapus draf", destructive: true }))) return;
    try {
      await endImportSession(roles);
      await performLogout();
    } catch (e) {
      toast.error(e instanceof Error ? errorMessage(e) : "Gagal keluar");
      return;
    }
    qc.clear();
    await navigate({ to: "/login" });
  }

  function skipToContent(e: React.MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <div className="flex h-full bg-surface">
      <a
        href={`#${MAIN_ID}`}
        onClick={skipToContent}
        className="sr-only z-50 rounded-pill bg-surface text-sm font-semibold text-primary-ink shadow-floating focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:inline-flex focus:min-h-11 focus:items-center focus:px-4"
      >
        Lewati ke konten
      </a>

      {desktop && (
        <GlassSurface variant="bar" className="hidden w-62 shrink-0 flex-col border-r border-outline lg:flex">
          <ShellBrand />
          <MainNav roles={roles} />
          <ShellFooter />
        </GlassSurface>
      )}
      {!desktop && <Drawer id={drawerId} open={drawerOpen} onClose={() => setDrawerOpen(false)} roles={roles} />}

      <div className="relative flex min-w-0 flex-1 flex-col">
        <GlassSurface
          as="header"
          variant="bar"
          className="absolute top-0 left-0 z-30 flex h-14 items-center gap-2 border-b border-outline px-2 sm:px-4 lg:px-6"
          style={{ right: scrollbar } as CSSProperties}
        >
          {!desktop && (
            // Di bawah 1024px menu utama ada di laci <dialog> yang hanya terpasang saat dibuka: tombol pembukanya dan
            // tautan beranda menjadi landmark navigasi halaman (R-39). Nama sengaja tidak memuat "Menu utama".
            <nav aria-label="Navigasi bilah atas" className="flex min-w-0 items-center gap-2">
              <Button
                variant="ghost"
                size="icon"
                className="size-11 text-ink pointer-coarse:size-11"
                aria-label="Buka menu"
                aria-haspopup="dialog"
                aria-expanded={drawerOpen}
                aria-controls={drawerId}
                onClick={() => setDrawerOpen(true)}
              >
                <MenuIcon className="size-5" aria-hidden />
              </Button>
              <MobileBrand />
            </nav>
          )}
          <div className="flex-1" />
          <RebootChip />
          <LiveChip roles={me?.roles} />
          {me && <UserMenu name={me.name} roles={me.roles} onLogout={() => void logout()} />}
        </GlassSurface>
        <main
          ref={mainRef}
          id={MAIN_ID}
          tabIndex={-1}
          // scroll-padding: fokus keyboard dan gulir otomatis tidak pernah berhenti di bawah bilah atas (aturan kaca 6).
          // scroll-pb-24: ruang untuk bilah aksi lengket bawah (StickyActionBar, bilah simpan) supaya isian yang
          // difokus tidak tertutup; halaman dengan bilah lebih tinggi menimpanya sendiri.
          // relative: elemen sr-only (absolute tanpa offset) memakai pembungkus berposisi terdekat sebagai acuan. Tanpa ini
          // acuannya pembungkus di luar <main>: elemen itu tidak terpotong, dan posisinya yang melewati tinggi layar membuat
          // dokumen ikut bisa digulir (roda di bilah atas, PageDown dan End menggeser seluruh kerangka ke atas).
          // Tanpa cincin fokus: <main> hanya tujuan tautan lewati, bukan kontrol.
          className="relative min-h-0 flex-1 overflow-y-auto pt-14 scroll-pt-16 scroll-pb-24 focus-visible:shadow-none focus-visible:outline-none"
        >
          <Outlet />
        </main>
        {/* Di bawah 1024px kaki yang terlihat ada di laci (hanya terpasang saat dibuka): landmark contentinfo (R-39) tetap
            ada di halaman lewat footer khusus pembaca layar di luar <main> (footer di dalam <main> bukan landmark).
            sr-only = tanpa tinggi: layar HP tidak kehilangan satu piksel pun. Hanya satu footer di pohon aksesibilitas:
            laci terbuka bersifat modal, jadi halaman di belakangnya inert. */}
        {!desktop && <ShellFooter srOnly />}
      </div>
    </div>
  );
}

function MobileBrand() {
  const brand = useBrand();
  return (
    <Link to="/" className="flex min-h-11 min-w-0 items-center rounded-chip">
      <BrandLogo variant="shell" logoUrl={brand?.logoUrl} name={brand?.companyName} />
    </Link>
  );
}

/** Pembungkus konten halaman standar (padding & lebar maksimum 1248px, DESIGN). */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mx-auto max-w-page px-4 py-6 sm:px-6 lg:py-8", className)}>{children}</div>;
}
