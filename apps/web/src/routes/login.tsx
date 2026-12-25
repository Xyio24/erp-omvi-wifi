import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { BrandLogo } from "../components/brand/brand-logo";
import { Button, Field, Input, StatusGlyph } from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { NETWORK_ERROR_MESSAGE } from "../lib/api";
import { authClient } from "../lib/auth";
import { useBrand } from "../lib/brand";
import { BUILD_ID } from "../lib/build-info";
import { usePageTitle } from "../lib/page-title";
import { meQuery } from "../lib/queries";
import { landingPath } from "../pwa/landing";
import { localDataSentence } from "../pwa/drafts";
import { cachedMe, hasLocalData, wipeLocalData } from "../pwa/local-store";
import { bindLocalDataToUser, isMe } from "../pwa/owner";
import { clearApiCache } from "../pwa/register";

/** Masih ada draf/antrean milik akun lain di perangkat ini? Mengembalikan kalimatnya untuk konfirmasi. */
async function otherAccountData(email: string): Promise<string | null> {
  try {
    const stored = await cachedMe.get();
    if (!isMe(stored) || stored.email.trim().toLowerCase() === email.trim().toLowerCase()) return null;
    const { drafts, outbox } = await hasLocalData();
    const s = localDataSentence(drafts, outbox);
    return s ? `Perangkat ini masih menyimpan ${s} milik ${stored.name}. Masuk dengan akun lain akan MENGHAPUS semuanya. Lanjutkan?` : null;
  } catch {
    return null;
  }
}

export function LoginPage({ redirectTo }: { redirectTo?: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { confirm } = useConfirm();
  const brand = useBrand();
  usePageTitle("Masuk");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const warning = await otherAccountData(email);
    if (warning && !(await confirm({ title: "Masuk dengan akun lain?", message: warning, confirmLabel: "Masuk dan hapus data akun lain", destructive: true }))) return;
    setLoading(true);
    const { error: err } = await authClient.signIn.email({ email, password });
    setLoading(false);
    if (err) {
      setError(err.status === 401 ? "Email atau password salah" : /fetch|network/i.test(err.message ?? "") ? NETWORK_ERROR_MESSAGE : (err.message ?? "Gagal masuk"));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["me"] });
    // Tujuan: ?redirect= (hanya internal), teknisi di HP langsung ke PWA /teknisi, selain itu dashboard
    const me = await qc.fetchQuery(meQuery).catch(() => null);
    // Data lokal akun sebelumnya (draf, antrean, cache) dibersihkan sebelum dipakai akun baru
    if (me) {
      await bindLocalDataToUser(me, {
        getStored: () => cachedMe.get(),
        putStored: (m) => cachedMe.put(m).catch(() => undefined),
        wipeLocal: wipeLocalData,
        clearApi: clearApiCache,
      }).catch(() => undefined);
    }
    const isPhone = window.matchMedia("(max-width: 767px)").matches || window.matchMedia("(pointer: coarse)").matches;
    await navigate({ to: landingPath({ roles: me?.roles ?? [], isPhone, redirectTo }) });
  }

  // Permukaan terang tanpa gradien (R-01): satu fokus, yaitu formulir masuk. Logo unggahan perusahaan dipakai
  // bila ada, selain itu logo prototipe (A4).
  // Landmark lengkap seperti halaman publik lain (R-39): banner (logo), main (formulir), contentinfo (nama dan versi).
  return (
    <div className="flex min-h-full flex-col bg-surface-raised">
      <div className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <header className="mb-6 flex flex-col items-center gap-1 text-center">
            <BrandLogo variant="header" logoUrl={brand?.logoUrl} name={brand?.companyName} />
            <p className="text-sm text-ink-muted">Sistem manajemen ISP FTTH</p>
          </header>
          <main>
            <form onSubmit={onSubmit} aria-labelledby="judul-masuk" className="space-y-4 rounded-sheet border border-outline bg-surface p-6">
              <h1 id="judul-masuk" className="text-xl font-semibold text-ink">
                Masuk ke OMVI ERP
              </h1>
              <Field label="Email">
                {(id) => <Input id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}
              </Field>
              <Field label="Password">
                {(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
              </Field>
              {error && (
                <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-tint px-3 py-2 text-sm text-danger-strong">
                  <StatusGlyph shape="square" className="mt-1.5" />
                  <span>{error}</span>
                </p>
              )}
              <Button type="submit" loading={loading} className="w-full justify-center">
                Masuk
              </Button>
              <p className="text-center text-xs text-ink-muted">Akun dibuat oleh Owner atau Super Admin.</p>
            </form>
          </main>
        </div>
      </div>
      <footer className="px-4 pb-8 text-center text-xs text-ink-muted">
        <p>{brand?.companyName || "OMVI NET"}</p>
        <p>
          Versi <span className="font-mono">{BUILD_ID}</span>
        </p>
      </footer>
    </div>
  );
}
