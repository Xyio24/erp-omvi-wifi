/** Salin teks & buka WhatsApp (dipakai menu Pesan WhatsApp dan panel sukses kasir). */
import { toast } from "sonner";

/** Salin ke clipboard; cadangan execCommand untuk akses lewat http di jaringan lokal. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    return ok;
  }
}

export async function copyWithToast(text: string) {
  if (await copyText(text)) toast.success("Teks pesan disalin");
  else toast.error("Gagal menyalin; salin manual dari pratinjau");
}

/** Buka link wa.me di tab baru (tanpa akses balik ke halaman ini). */
export function openWhatsApp(link: string) {
  window.open(link, "_blank", "noopener,noreferrer");
}
