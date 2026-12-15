/** Portal pelanggan: kerangka, navigasi, dan pemilihan halaman berdasarkan path (/portal/*). */
import { formatDateId, formatRupiah } from "@omvi/core/public";
import { CreditCard, FileText, Home, LifeBuoy, LogOut, User, Wifi } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Badge, Button, ErrorBlock, LoadingBlock } from "../components/ui";
import { cn } from "../lib/cn";
import { BillCard, PublicLayout, WhatsappButton } from "../public/components";
import { PORTAL_DISABLED_EVENT, portalApi, type PortalHome } from "./client";
import { LOGIN_PATH, linkProps, navigate, useLoad, usePath } from "./hooks";
import { LoginPage } from "./login";
import { PayPage, PaymentsPage, ProfilePage, ReceiptPage, TicketsPage, WifiPage } from "./pages";

const NAV = [
  { path: "/portal", label: "Beranda", icon: Home },
  { path: "/portal/bayar", label: "Bayar", icon: CreditCard },
  { path: "/portal/pembayaran", label: "Riwayat", icon: FileText },
  { path: "/portal/gangguan", label: "Gangguan", icon: LifeBuoy },
  { path: "/portal/wifi", label: "WiFi", icon: Wifi },
  { path: "/portal/profil", label: "Akun", icon: User },
] as const;

/** Portal dimatikan: tampil seperti halaman yang tidak ada (tanpa menu, tanpa petunjuk bahwa portal ada). */
function NotFoundPage() {
  useEffect(() => {
    document.title = "Halaman tidak ditemukan";
  }, []);
  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center">
      <h1 className="text-xl font-semibold text-slate-800">404</h1>
      <p className="mt-2 text-sm text-slate-600">Halaman tidak ditemukan.</p>
    </div>
  );
}

export function PortalApp() {
  const path = usePath();
  const [disabled, setDisabled] = useState(false);
  useEffect(() => {
    const on = () => setDisabled(true);
    window.addEventListener(PORTAL_DISABLED_EVENT, on);
    return () => window.removeEventListener(PORTAL_DISABLED_EVENT, on);
  }, []);
  if (disabled) return <NotFoundPage />;
  if (path === LOGIN_PATH) return <LoginPage />;
  // Kuitansi: halaman cetak tanpa menu
  const receipt = /^\/portal\/kuitansi\/([0-9a-f-]{36})$/.exec(path);
  if (receipt) return <ReceiptPage id={receipt[1]!} />;
  return <Authed path={path} />;
}

function Authed({ path }: { path: string }) {
  const home = useLoad(() => portalApi.home(), []);
  const ticketMatch = /^\/portal\/gangguan(?:\/([0-9a-f-]{36}))?$/.exec(path);

  let page: ReactNode;
  if (!home.data) {
    page = home.error ? <ErrorBlock error={new Error(home.error)} onRetry={home.reload} /> : <LoadingBlock />;
  } else if (path === "/portal") page = <HomePage home={home.data} />;
  else if (path === "/portal/bayar") page = <PayPage home={home.data} />;
  else if (path === "/portal/pembayaran") page = <PaymentsPage />;
  else if (ticketMatch) page = <TicketsPage home={home.data} ticketId={ticketMatch[1] ?? null} />;
  else if (path === "/portal/wifi") page = <WifiPage home={home.data} />;
  else if (path === "/portal/profil") page = <ProfilePage />;
  else page = <HomePage home={home.data} />;

  return (
    <PublicLayout companyName={home.data?.company.name ?? "Portal Pelanggan"} title="Portal pelanggan">
      <nav className="-mx-1 flex gap-1 overflow-x-auto pb-1 print:hidden" aria-label="Menu portal">
        {NAV.map((n) => {
          const active = n.path === "/portal" ? path === "/portal" : path.startsWith(n.path);
          return (
            <a
              key={n.path}
              {...linkProps(n.path)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium",
                active ? "bg-brand-700 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50",
              )}
            >
              <n.icon className="size-4" aria-hidden /> {n.label}
            </a>
          );
        })}
      </nav>
      {page}
    </PublicLayout>
  );
}

function HomePage({ home }: { home: PortalHome }) {
  const logout = async () => {
    try {
      await portalApi.logout();
    } finally {
      navigate(LOGIN_PATH, true);
    }
  };
  useEffect(() => {
    document.title = `Beranda - ${home.company.name}`;
  }, [home.company.name]);
  const due = home.services.filter((s) => s.bill.amountDue > 0);
  return (
    <>
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <p className="text-xs text-slate-500">Halo,</p>
        <p className="text-lg font-semibold text-slate-900">{home.customer.name}</p>
        <p className="text-sm text-slate-500">
          ID pelanggan <span className="font-mono font-semibold text-brand-700">{home.customer.code}</span>
        </p>
      </section>

      {home.services.length === 0 && <p className="rounded-xl bg-white p-4 text-sm text-slate-600 shadow-xs">Belum ada layanan aktif atas nama Anda.</p>}

      {home.services.map((s) => (
        <div key={s.id} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 px-1">
            <Badge tone={s.status === "active" ? "green" : s.status === "isolated" ? "red" : "amber"}>{s.statusLabel}</Badge>
            {s.speedMbps && <span className="text-xs text-slate-500">{s.speedMbps} Mbps</span>}
            {s.dueText && s.bill.state !== "fasum" && <span className="text-xs text-slate-500">· jatuh tempo {s.dueDate ? formatDateId(s.dueDate) : ""} ({s.dueText})</span>}
          </div>
          <BillCard bill={s.bill} customer={null} />
        </div>
      ))}

      {due.length > 0 && (
        <a
          {...linkProps("/portal/bayar")}
          className="flex h-11 items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 text-sm font-semibold text-white shadow-sm hover:bg-brand-800"
        >
          <CreditCard className="size-5" aria-hidden /> Bayar {formatRupiah(due.reduce((a, s) => a + s.bill.amountDue, 0))}
        </a>
      )}
      <WhatsappButton url={home.whatsappUrl} label="Hubungi admin lewat WhatsApp" />
      <div className="flex justify-center print:hidden">
        <Button variant="ghost" size="sm" onClick={() => void logout()}>
          <LogOut className="size-4" aria-hidden /> Keluar
        </Button>
      </div>
    </>
  );
}
