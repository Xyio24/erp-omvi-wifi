/** Paket kecil halaman publik: tanpa router, query client, maupun sesi login. */
import { isPortalPath } from "@omvi/core/public";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import { CekTagihanPage } from "./cek-tagihan";
import { IsolirPage } from "./isolir";

// Portal pelanggan (/portal/*): paket sendiri, dimuat hanya bila dibuka
const PortalApp = lazy(() => import("../portal/app").then((m) => ({ default: m.PortalApp })));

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

createRoot(document.getElementById("root")!).render(<StrictMode>{page}</StrictMode>);
