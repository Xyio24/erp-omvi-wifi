/** Portal pelanggan: pemilihan halaman berdasarkan path (/portal/*) dan beranda. */
import { formatDateId, formatRupiah } from "@omvi/core/public";
import { CreditCard } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { buttonClass } from "../components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/states";
import { StatusTag } from "../components/ui/status-tag";
import { cn } from "../lib/cn";
import { FASUM_TAG, SERVICE_STATUS } from "../lib/status";
import { BillCard, CustomerIdChip, TOUCH_WRAP, WhatsappButton } from "../public/components";
import { PORTAL_DISABLED_EVENT, portalApi, type PortalHome } from "./client";
import { LOGIN_PATH, linkProps, useLoad, usePath } from "./hooks";
import { PortalFrameProvider, PortalPage, portalTitle } from "./layout";
import { LoginPage } from "./login";
import { PayPage, PaymentsPage, ProfilePage, ReceiptPage, TicketsPage, WifiPage } from "./pages";
import { registerPortalServiceWorker } from "./service-worker";

/** Portal dimatikan: tampil seperti halaman yang tidak ada (tanpa menu, tanpa petunjuk bahwa portal ada). */
function NotFoundPage() {
  useEffect(() => {
    document.title = "Halaman tidak ditemukan";
  }, []);
  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center">
      <h1 className="text-display text-ink">404</h1>
      <p className="mt-2 text-base text-ink-muted">Halaman tidak ditemukan.</p>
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
  // Worker tanpa cache supaya portal bisa dipasang di peramban lama; tidak menyentuh data portal (portal-sw.js)
  useEffect(registerPortalServiceWorker, []);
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
    page = (
      <PortalPage title={portalTitle(path)}>
        {home.error ? (
          <ErrorState title="Data akun tidak dapat dimuat" error={new Error(home.error)} onRetry={home.reload} />
        ) : (
          <LoadingState label="Memuat data akun…" />
        )}
      </PortalPage>
    );
  } else if (path === "/portal/bayar") page = <PayPage home={home.data} />;
  else if (path === "/portal/pembayaran") page = <PaymentsPage />;
  else if (ticketMatch) page = <TicketsPage home={home.data} ticketId={ticketMatch[1] ?? null} />;
  else if (path === "/portal/wifi") page = <WifiPage home={home.data} />;
  else if (path === "/portal/profil") page = <ProfilePage />;
  else if (path === "/portal") page = <HomePage home={home.data} />;
  else
    // Alamat yang tidak dikenal: jangan menampilkan Beranda di alamat itu (R-39: halaman yang tidak ada harus terbaca tidak ada)
    page = (
      <PortalPage title="Halaman tidak ditemukan">
        <EmptyState
          title="Halaman ini tidak ada di portal"
          action={
            <a {...linkProps("/portal")} className={buttonClass("outline", "md", TOUCH_WRAP)}>
              Kembali ke Beranda
            </a>
          }
        >
          Periksa alamat yang dibuka.
        </EmptyState>
      </PortalPage>
    );

  return <PortalFrameProvider value={{ path, companyName: home.data?.company.name ?? null }}>{page}</PortalFrameProvider>;
}

function HomePage({ home }: { home: PortalHome }) {
  const due = home.services.filter((s) => s.bill.amountDue > 0);
  return (
    <PortalPage
      title="Beranda"
      heading={
        <>
          <span className="block text-base font-normal text-ink-muted">Halo,</span>
          <span className="break-words">{home.customer.name}</span>
        </>
      }
      intro={
        <span className="flex flex-wrap items-center gap-2">
          ID pelanggan <CustomerIdChip code={home.customer.code} />
        </span>
      }
    >
      {home.services.length === 0 && (
        <EmptyState title="Belum ada layanan aktif">
          Layanan internet atas nama Anda akan tampil di sini setelah terpasang.
        </EmptyState>
      )}

      {home.services.map((s) => (
        <div key={s.id} className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
            <StatusTag map={SERVICE_STATUS} value={s.status} label={s.statusLabel} size="md" />
            {s.isFasum && <StatusTag meta={FASUM_TAG} size="md" />}
            {s.speedMbps && <span className="text-sm text-ink-muted">{s.speedMbps} Mbps</span>}
            {s.dueText && s.bill.state !== "fasum" && (
              <span className="text-sm text-ink-muted">
                Jatuh tempo {s.dueDate ? formatDateId(s.dueDate) : ""} ({s.dueText})
              </span>
            )}
          </div>
          <BillCard bill={s.bill} customer={null} />
        </div>
      ))}

      {due.length > 0 && (
        <a {...linkProps("/portal/bayar")} className={buttonClass("primary", "md", cn("w-full", TOUCH_WRAP))}>
          <CreditCard className="size-5 shrink-0" aria-hidden /> Bayar {formatRupiah(due.reduce((a, s) => a + s.bill.amountDue, 0))}
        </a>
      )}
      <WhatsappButton url={home.whatsappUrl} label="Hubungi admin lewat WhatsApp" />
    </PortalPage>
  );
}
