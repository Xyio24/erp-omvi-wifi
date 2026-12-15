import { Link } from "@tanstack/react-router";
import { CircleHelp } from "lucide-react";
import { HELP_TARGETS, type HelpTargetKey } from "../lib/help-path";
import { buttonClass } from "./ui";

/**
 * Tautan "?" kecil ke bagian panduan yang sesuai (halaman Bantuan). Dipasang di kepala halaman kerja utama
 * (Kasir, validasi work order, Penagihan, Provisioning).
 */
export function HelpLink({ target, className }: { target: HelpTargetKey; className?: string }) {
  const { guide, section } = HELP_TARGETS[target];
  return (
    <Link
      to="/bantuan"
      search={{ p: guide, b: section }}
      title="Buka panduan untuk halaman ini"
      aria-label="Bantuan untuk halaman ini"
      className={buttonClass("outline", "md", `gap-1.5 ${className ?? ""}`.trim())}
    >
      <CircleHelp className="size-4" aria-hidden /> Bantuan
    </Link>
  );
}
