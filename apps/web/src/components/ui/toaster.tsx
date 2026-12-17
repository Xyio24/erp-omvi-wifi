/**
 * Toast (sonner) dengan gaya kit: kaca renderer css 80% (bukan mesin: toast hidup singkat dan banyak),
 * radius 12, bayangan melayang, teks ink. Glyph status duduk di chip tint buram. Kanan atas di desktop,
 * tengah bawah di HP (di atas bilah bawah dan area aman). Maksimal 3 tampil.
 * Pasang sekali di akar aplikasi: <AppToaster />.
 */
import { Toaster } from "sonner";
import { FAMILY_CLASSES, FAMILY_GLYPH, type StatusFamily } from "../../lib/status";
import { MOBILE_QUERY, useMediaQuery } from "../../lib/use-media-query";
import { cn } from "../../lib/cn";
import { StatusGlyph } from "./status-tag";

function ToastGlyph({ family }: { family: StatusFamily }) {
  return (
    <span aria-hidden className={cn("inline-flex size-5 items-center justify-center rounded-chip", FAMILY_CLASSES[family].tag)}>
      <StatusGlyph shape={FAMILY_GLYPH[family]} />
    </span>
  );
}

export function AppToaster() {
  const mobile = useMediaQuery(MOBILE_QUERY);
  return (
    <Toaster
      className="omvi-toaster"
      position={mobile ? "bottom-center" : "top-right"}
      visibleToasts={3}
      closeButton
      // Di HP toast muncul di atas bilah tab teknisi / bilah aksi lengket
      mobileOffset={{ bottom: "calc(5rem + env(safe-area-inset-bottom))" }}
      icons={{
        success: <ToastGlyph family="success" />,
        error: <ToastGlyph family="danger" />,
        warning: <ToastGlyph family="warning" />,
        info: <ToastGlyph family="info" />,
      }}
      toastOptions={{ closeButtonAriaLabel: "Tutup pemberitahuan" }}
    />
  );
}
