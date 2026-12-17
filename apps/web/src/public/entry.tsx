/** Paket kecil halaman publik: tanpa router, query client, maupun sesi login. */
import { isPortalPath } from "@omvi/core/public";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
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

const page = isPortalPath(path) ? (
  <Suspense fallback={null}>
    <PortalApp />
  </Suspense>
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
