/** Akun teknisi: info, pasang aplikasi ke layar utama, kembali ke aplikasi lengkap, keluar (dengan konfirmasi bila ada data lokal). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, Download, LogOut, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { meQuery } from "../../lib/queries";
import { ROLE_LABELS } from "../../lib/types";
import { useOnline } from "../../pwa/hooks";
import { logoutWarning, performLogout } from "../../pwa/logout";
import { BIG_DANGER, BIG_OUTLINE, Notice, Section } from "./ui";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function AccountPage() {
  const { data: me } = useQuery(meQuery);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const [install, setInstall] = useState<InstallPromptEvent | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const standalone = typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches;

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  async function logout() {
    setBusy(true);
    try {
      await performLogout();
      qc.clear();
      await navigate({ to: "/login" });
    } catch (e) {
      toast.error(e instanceof Error ? errorMessage(e) : "Gagal keluar");
      setBusy(false);
      setConfirming(false);
    }
  }

  async function askLogout() {
    const w = await logoutWarning();
    setWarning(w);
    if (w) setConfirming(true);
    else await logout();
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-bold text-slate-900">Akun</h1>
      <Section>
        <p className="text-lg font-semibold text-slate-900">{me?.name}</p>
        <p className="text-sm text-slate-500">{me?.email}</p>
        <p className="mt-1 text-sm text-slate-600">{me?.roles.map((r) => ROLE_LABELS[r]).join(", ")}</p>
      </Section>

      {install && !standalone && (
        <Section title="Pasang aplikasi">
          <p className="mb-3 text-sm text-slate-600">Pasang ke layar utama HP supaya terbuka seperti aplikasi dan tetap bisa dipakai tanpa sinyal.</p>
          <button
            type="button"
            className={`${BIG_OUTLINE} w-full`}
            onClick={async () => {
              await install.prompt();
              await install.userChoice;
              setInstall(null);
            }}
          >
            <Download className="size-5" aria-hidden /> Pasang OMVI Teknisi
          </button>
        </Section>
      )}

      {/* Panduan teknisi di menu Bantuan (aplikasi lengkap); /bantuan?p=teknisi */}
      <Link to="/bantuan" search={{ p: "teknisi" }} className={`${BIG_OUTLINE} w-full`}>
        <BookOpen className="size-5" aria-hidden /> Panduan
      </Link>

      <Link to="/" className={`${BIG_OUTLINE} w-full`}>
        <Monitor className="size-5" aria-hidden /> Buka aplikasi lengkap
      </Link>

      {!online && <Notice tone="offline">Keluar akun butuh sinyal. Data di HP tidak dihapus bila keluar gagal.</Notice>}
      <button type="button" onClick={() => void askLogout()} disabled={busy} className={`${BIG_DANGER} w-full`}>
        <LogOut className="size-5" aria-hidden /> Keluar
      </button>

      <Dialog
        open={confirming}
        onClose={() => !busy && setConfirming(false)}
        title="Keluar dan hapus data di HP?"
        footer={
          <>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-medium">
              Batal
            </button>
            <button type="button" onClick={() => void logout()} disabled={busy} className="min-h-11 rounded-xl bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50">
              Hapus & keluar
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-700">{warning}</p>
        <p className="mt-2 text-sm text-slate-500">Tekan Batal untuk kembali dan kirim dulu data yang tertunda lewat menu Antrean.</p>
      </Dialog>
    </div>
  );
}
