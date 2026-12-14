/** Paket kecil halaman publik: tanpa router, query client, maupun sesi login. */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import { CekTagihanPage } from "./cek-tagihan";
import { IsolirPage } from "./isolir";

const path = window.location.pathname.replace(/\/+$/, "");

createRoot(document.getElementById("root")!).render(<StrictMode>{path === "/cek-tagihan" ? <CekTagihanPage /> : <IsolirPage />}</StrictMode>);
