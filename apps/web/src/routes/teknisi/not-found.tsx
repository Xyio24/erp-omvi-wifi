/**
 * 404 di dalam aplikasi teknisi (rute "$" di bawah /teknisi). Tanpa rute ini splat "$" kerangka kantor yang
 * menangkap alamatnya, sehingga teknisi di HP mendarat di dashboard kantor. Tetap di kerangka teknisi dan
 * kembali ke Tugas Saya dengan target sentuh 48px.
 */
import { Link } from "@tanstack/react-router";
import { usePageTitle } from "../../lib/page-title";
import { TEK_APP } from "./shell-model";
import { BIG_OUTLINE, PwaTitle } from "./ui";

export function NotFoundPage() {
  usePageTitle("Halaman tidak ditemukan", TEK_APP);
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-5">
      <PwaTitle description="Alamat ini tidak ada di aplikasi teknisi.">Halaman tidak ditemukan</PwaTitle>
      <Link to="/teknisi" className={BIG_OUTLINE}>
        Kembali ke tugas
      </Link>
    </div>
  );
}
