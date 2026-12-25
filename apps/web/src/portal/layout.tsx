/**
 * Kerangka portal pelanggan: kepala halaman publik + SATU navigasi "Menu portal" (Q3a). Elemen nav yang sama
 * menjadi bilah bawah tetap di HP dan bilah atas lengket di layar lebar (hanya CSS yang berubah), sehingga
 * pembaca layar dan spec 07 selalu menemukan tepat satu landmark "Menu portal".
 *
 * Kaca hanya di bilah (2.8); item aktif putih padat, teks primary-ink 600, ikon dan garis 2px Vivid Blue
 * (gestur aksen "di sini"), plus aria-current. Bukan warna saja: ketebalan huruf dan garis ikut berubah.
 */
import { CreditCard, FileText, Home, LifeBuoy, User, Wifi } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { GlassSurface } from "../components/ui/glass";
import { cn } from "../lib/cn";
import { PublicLayout } from "../public/components";
import { linkProps } from "./hooks";

/**
 * Ikon (R-04): rumah = beranda, kartu = bayar, dokumen = kuitansi/riwayat, pelampung = bantuan gangguan,
 * gelombang WiFi = jaringan rumah pelanggan, orang = akun.
 */
export const PORTAL_NAV = [
  { path: "/portal", label: "Beranda", title: "Beranda", icon: Home },
  { path: "/portal/bayar", label: "Bayar", title: "Bayar tagihan", icon: CreditCard },
  { path: "/portal/pembayaran", label: "Riwayat", title: "Riwayat pembayaran", icon: FileText },
  { path: "/portal/gangguan", label: "Gangguan", title: "Lapor gangguan", icon: LifeBuoy },
  { path: "/portal/wifi", label: "WiFi", title: "Ganti WiFi", icon: Wifi },
  { path: "/portal/profil", label: "Akun", title: "Akun saya", icon: User },
] as const;

/** Item menu yang aktif untuk sebuah path (murni, diuji). */
export function activePortalPath(path: string): string {
  const hit = [...PORTAL_NAV].filter((n) => (n.path === "/portal" ? path === "/portal" : path === n.path || path.startsWith(`${n.path}/`)));
  return hit[0]?.path ?? "/portal";
}

/** Judul tab untuk path portal (dipakai saat data beranda belum ada). */
export function portalTitle(path: string): string {
  return PORTAL_NAV.find((n) => n.path === activePortalPath(path))?.title ?? "Beranda";
}

export function PortalNav({ path }: { path: string }) {
  const active = activePortalPath(path);
  return (
    <GlassSurface
      as="nav"
      variant="bar"
      aria-label="Menu portal"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-outline pb-[env(safe-area-inset-bottom)] sm:sticky sm:top-16 sm:bottom-auto sm:border-t-0 sm:border-b sm:pb-0 print:hidden"
    >
      <ul className="mx-auto grid max-w-2xl grid-cols-6 sm:flex sm:gap-1 sm:px-4">
        {PORTAL_NAV.map((n) => {
          const current = n.path === active;
          return (
            <li key={n.path} className="min-w-0">
              <a
                {...linkProps(n.path)}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "relative flex h-14 flex-col items-center justify-center gap-0.5 px-0.5 text-xs transition-colors sm:h-12 sm:flex-row sm:gap-2 sm:rounded-chip sm:px-3 sm:text-sm",
                  current ? "bg-surface font-semibold text-primary-ink" : "font-medium text-ink-soft hover:bg-surface/70 hover:text-ink",
                )}
              >
                <n.icon className={cn("size-5 shrink-0", current ? "text-primary" : undefined)} aria-hidden />
                <span className="whitespace-nowrap">{n.label}</span>
                {current && <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 rounded-pill bg-primary sm:top-auto sm:bottom-0" />}
              </a>
            </li>
          );
        })}
      </ul>
    </GlassSurface>
  );
}

interface PortalFrame {
  path: string;
  companyName: string | null;
}

const PortalFrameContext = createContext<PortalFrame>({ path: "/portal", companyName: null });

export function PortalFrameProvider({ value, children }: { value: PortalFrame; children: ReactNode }) {
  return <PortalFrameContext.Provider value={value}>{children}</PortalFrameContext.Provider>;
}

/**
 * Satu halaman portal: judul tab "<title> · <perusahaan>", h1 (bawaan = title), menu portal, isi.
 * Setiap halaman memanggil ini sekali, sehingga setiap halaman punya h1 dan judul tab sendiri.
 */
export function PortalPage({ title, heading, intro, children }: { title: string; heading?: ReactNode; intro?: ReactNode; children: ReactNode }) {
  const frame = useContext(PortalFrameContext);
  return (
    <PublicLayout companyName={frame.companyName} title={title} heading={heading} intro={intro} width="wide" bottomBar nav={<PortalNav path={frame.path} />}>
      {children}
    </PublicLayout>
  );
}
