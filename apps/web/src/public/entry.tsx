/** Paket kecil halaman publik: tanpa router, query client, maupun sesi login. */
import { isPortalPath } from "@omvi/core/public";
import { Component, StrictMode, Suspense, lazy, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorState, LoadingState } from "../components/ui/states";
import { ConfirmProvider } from "../components/ui/confirm-dialog";
import { setGlassCeiling } from "../lib/glass-pref";
import "../styles.css";
import { CekTagihanPage } from "./cek-tagihan";
import { IsolirPage } from "./isolir";

// Portal pelanggan (/portal/*): paket sendiri, dimuat hanya bila dibuka
const PortalApp = lazy(() => import("../portal/app").then((m) => ({ default: m.PortalApp })));

// Paket publik tidak pernah memuat mesin kaca (aturan kaca 2.8): paling tinggi kaca CSS
setGlassCeiling("css");

const path = window.location.pathname.replace(/\/+$/, "");

function PortalFrame({ children }: { children: ReactNode }) {
  return <main className="mx-auto max-w-lg px-4 py-16">{children}</main>;
}

/**
 * Potongan portal gagal dimuat (jaringan putus, atau rilis baru setelah muat ulang otomatis di main.tsx):
 * galat dengan "Coba lagi" yang memuat ulang halaman, bukan layar kosong (R-27).
 */
class PortalLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <PortalFrame>
        <ErrorState title="Portal gagal dimuat" message="Periksa sambungan internet, lalu coba lagi." onRetry={() => window.location.reload()} />
      </PortalFrame>
    );
  }
}

const page = isPortalPath(path) ? (
  <PortalLoadBoundary>
    {/* Selama potongan portal dimuat (jaringan lambat): keterangan memuat, bukan layar kosong (R-27) */}
    <Suspense
      fallback={
        <PortalFrame>
          <LoadingState label="Memuat portal pelanggan…" />
        </PortalFrame>
      }
    >
      <PortalApp />
    </Suspense>
  </PortalLoadBoundary>
) : path === "/cek-tagihan" ? (
  <CekTagihanPage />
) : (
  <IsolirPage />
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConfirmProvider>{page}</ConfirmProvider>
  </StrictMode>,
);
