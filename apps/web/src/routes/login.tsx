import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { Button, Field, Input } from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { NETWORK_ERROR_MESSAGE } from "../lib/api";
import { authClient } from "../lib/auth";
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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const warning = await otherAccountData(email);
    if (warning && !(await confirm({ title: "Masuk dengan akun lain?", message: warning, confirmLabel: "Ya, masuk dan hapus", destructive: true }))) return;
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

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-brand-900 via-brand-800 to-slate-900 px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-3 text-white">
          <img src="/favicon.svg" alt="" className="size-10" />
          <div>
            <p className="text-lg font-semibold leading-tight">OMVI ERP</p>
            <p className="text-sm text-brand-200">Sistem manajemen ISP FTTH</p>
          </div>
        </div>
        <form onSubmit={onSubmit} className="space-y-4 rounded-xl bg-white p-6 shadow-xl">
          <h1 className="text-base font-semibold text-slate-900">Masuk</h1>
          <Field label="Email">
            {(id) => (
              <Input id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            )}
          </Field>
          <Field label="Password">
            {(id) => (
              <Input
                id={id}
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <Button type="submit" loading={loading} className="w-full justify-center">
            Masuk
          </Button>
          <p className="text-center text-xs text-slate-500">Akun dibuat oleh Owner / Super Admin.</p>
        </form>
      </div>
    </div>
  );
}
