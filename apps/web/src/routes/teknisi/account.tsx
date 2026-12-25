/**
 * Akun teknisi: info, Efek kaca per perangkat, pasang aplikasi ke layar utama, Panduan, kembali ke aplikasi lengkap,
 * keluar (dengan konfirmasi bila ada data lokal).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, Download, LogOut, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, LoadingState } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { GLASS_PREF_HINTS, GLASS_PREF_LABELS, GLASS_PREFS, useGlassPref } from "../../lib/glass-pref";
import { meQuery } from "../../lib/queries";
import { ROLE_LABELS } from "../../lib/types";
import { cn } from "../../lib/utils";
import { useOnline } from "../../pwa/hooks";
import { logoutWarning, performLogout } from "../../pwa/logout";
import { BIG_DANGER, BIG_OUTLINE, Notice, PwaError, PwaTitle, Section } from "./ui";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function Profile() {
  const me = useQuery(meQuery);
  if (me.isPending) return <LoadingState label="Memuat akun…" className="py-6" />;
  if (!me.data) {
    return (
      <PwaError title="Data akun gagal dimuat" onRetry={() => void me.refetch()} retrying={me.isFetching}>
        {errorMessage(me.error)}
      </PwaError>
    );
  }
  return (
    <Section>
      <p className="text-lg font-semibold [overflow-wrap:anywhere] text-ink">{me.data.name}</p>
      <p className="text-base [overflow-wrap:anywhere] text-ink-muted">{me.data.email}</p>
      <p className="mt-1 text-base text-ink">{me.data.roles.map((r) => ROLE_LABELS[r]).join(", ")}</p>
    </Section>
  );
}

/**
 * Efek kaca per perangkat (rencana 2.8). Di PWA tanpa pilihan tersimpan yang berlaku "Ringan", jadi itu yang
 * tercentang. Radio bawaan dengan baris label penuh 48px+ (bukan tombol segmen kecil): mudah diketuk satu tangan.
 */
function GlassSetting() {
  const glass = useGlassPref();
  const current = glass.stored ?? "ringan";
  return (
    <Section>
      <fieldset>
        <legend className="mb-1 text-base font-semibold text-ink">Efek kaca</legend>
        <p className="mb-3 text-base text-ink-muted">Tampilan bilah kaca (menu bawah, bilah tombol, dialog) di HP ini. Berlaku juga di aplikasi lengkap pada HP yang sama.</p>
        <div className="divide-y divide-outline overflow-hidden rounded-control border border-outline">
          {GLASS_PREFS.map((p) => (
            <label key={p} className={cn("flex min-h-14 items-center gap-3 px-3 py-2 transition-colors hover:bg-surface-raised", current === p && "bg-surface-raised")}>
              <input type="radio" name="efek-kaca" value={p} checked={current === p} onChange={() => glass.setPref(p)} className="size-5 shrink-0 accent-primary-strong" />
              <span className="min-w-0">
                <span className={cn("block text-base text-ink", current === p ? "font-semibold" : "font-medium")}>{GLASS_PREF_LABELS[p]}</span>
                <span className="block text-sm text-ink-soft">{GLASS_PREF_HINTS[p]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </Section>
  );
}

export function AccountPage() {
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
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-5">
      <PwaTitle>Akun</PwaTitle>
      <Profile />

      <GlassSetting />

      {install && !standalone && (
        <Section title="Pasang aplikasi">
          <p className="mb-3 text-base text-ink-muted">Pasang ke layar utama HP supaya terbuka seperti aplikasi dan tetap bisa dipakai tanpa sinyal.</p>
          <button
            type="button"
            className={cn(BIG_OUTLINE, "w-full")}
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

      <div className="space-y-3">
        {/* Panduan teknisi di menu Bantuan (aplikasi lengkap); /bantuan?p=teknisi (spec 13 memakai nama "Panduan") */}
        <Link to="/bantuan" search={{ p: "teknisi" }} className={cn(BIG_OUTLINE, "w-full")}>
          <BookOpen className="size-5" aria-hidden /> Panduan
        </Link>

        <Link to="/" className={cn(BIG_OUTLINE, "w-full")}>
          <Monitor className="size-5" aria-hidden /> Buka aplikasi lengkap
        </Link>
      </div>

      <div className="space-y-3 pt-2">
        {!online && <Notice tone="offline">Keluar akun butuh sinyal. Data di HP tidak dihapus bila keluar gagal.</Notice>}
        <button type="button" onClick={() => void askLogout()} disabled={busy} className={cn(BIG_DANGER, "w-full")}>
          <LogOut className="size-5" aria-hidden /> Keluar
        </button>
      </div>

      <Dialog
        open={confirming}
        onClose={() => !busy && setConfirming(false)}
        touchTarget="pwa"
        title="Keluar dan hapus data di HP?"
        footer={
          <>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className={BIG_OUTLINE}>
              Batal
            </button>
            <button type="button" onClick={() => void logout()} disabled={busy} className={BIG_DANGER}>
              Hapus data dan keluar
            </button>
          </>
        }
      >
        <p className="text-base text-ink">{warning}</p>
        <p className="mt-2 text-base text-ink-muted">Tekan Batal untuk kembali dan kirim dulu data yang tertunda lewat menu Antrean.</p>
      </Dialog>
    </div>
  );
}
