import { MessageCircle, KeyRound, Send } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Field, Input, Spinner } from "../components/ui";
import { PublicLayout } from "../public/components";
import { portalApi, type PortalConfig } from "./client";
import { errorText, navigate } from "./hooks";

/** Satu kali per muat halaman: StrictMode memanggil efek dua kali, padahal tautan hanya berlaku sekali. */
let linkAttempt: Promise<void> | null = null;

function readLinkToken(): string | null {
  const m = /(?:^#|&)t=([A-Za-z0-9_-]{20,100})(?:&|$)/.exec(window.location.hash);
  return m?.[1] ?? null;
}

export function LoginPage() {
  const [config, setConfig] = useState<PortalConfig | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);

  useEffect(() => {
    const token = readLinkToken();
    if (token) {
      // Token dihapus dari URL segera (tidak tertinggal di riwayat browser)
      window.history.replaceState(null, "", window.location.pathname);
      setLinkBusy(true);
      linkAttempt ??= portalApi
        .consumeLink(token)
        .then(() => navigate("/portal", true))
        .catch((e: unknown) => {
          linkAttempt = null;
          setLinkError(errorText(e));
        });
      void linkAttempt.finally(() => setLinkBusy(false));
    }
    portalApi.config().then(setConfig).catch((e: unknown) => setFatal(errorText(e)));
  }, []);

  const company = config?.company.name ?? "Portal Pelanggan";

  return (
    <PublicLayout companyName={company} title="Masuk ke portal pelanggan">
      {linkBusy ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          <Spinner /> Memeriksa tautan login…
        </div>
      ) : fatal ? (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {fatal}
        </p>
      ) : !config ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : (
        <>
          {linkError && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {linkError}
            </p>
          )}
          {config.otpAvailable ? <OtpForm /> : <LinkInfo whatsappUrl={config.whatsappUrl} />}
          {config.otpAvailable && (
            <p className="px-1 text-center text-xs text-slate-500">
              Tidak menerima kode? Minta tautan login kepada admin
              {config.whatsappUrl && (
                <>
                  {" "}
                  lewat{" "}
                  <a className="font-medium text-brand-700 underline" href={config.whatsappUrl} rel="noopener noreferrer">
                    WhatsApp
                  </a>
                </>
              )}
              .
            </p>
          )}
        </>
      )}
    </PublicLayout>
  );
}

function LinkInfo({ whatsappUrl }: { whatsappUrl: string | null }) {
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <KeyRound className="size-4 text-brand-700" aria-hidden /> Masuk dengan tautan dari admin
      </h2>
      <p className="text-sm text-slate-600">
        Untuk masuk, minta <b>tautan login</b> kepada admin kami. Tautan dikirim lewat WhatsApp ke nomor yang terdaftar, berlaku 24 jam, dan hanya bisa dipakai satu kali.
      </p>
      {whatsappUrl && (
        <a
          href={whatsappUrl}
          rel="noopener noreferrer"
          className="flex h-11 items-center justify-center gap-2 rounded-lg bg-green-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-green-700"
        >
          <MessageCircle className="size-5" aria-hidden /> Minta tautan lewat WhatsApp
        </a>
      )}
    </section>
  );
}

function OtpForm() {
  const [step, setStep] = useState<"id" | "code">("id");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function request(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await portalApi.requestOtp(code.trim());
      setInfo(r.message);
      setStep("code");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await portalApi.verifyOtp(code.trim(), otp.trim());
      navigate("/portal", true);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={step === "id" ? request : verify} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <Field label="ID pelanggan" hint="Tertera di kuitansi atau pesan dari admin.">
        {(id) => (
          <Input id={id} required maxLength={40} autoComplete="username" autoCapitalize="characters" disabled={step === "code"} value={code} onChange={(e) => setCode(e.target.value)} />
        )}
      </Field>
      {step === "code" && (
        <>
          {info && <p className="rounded-md bg-brand-50 px-3 py-2 text-sm text-brand-900">{info}</p>}
          <Field label="Kode 6 angka dari WhatsApp">
            {(id) => (
              <Input
                id={id}
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="000000"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              />
            )}
          </Field>
        </>
      )}
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {step === "id" ? (
          <Button type="submit" className="w-full" loading={busy} disabled={!code.trim()}>
            <Send className="size-4" aria-hidden /> Kirim kode ke WhatsApp
          </Button>
        ) : (
          <>
            <Button type="submit" className="flex-1" loading={busy} disabled={otp.length !== 6}>
              Masuk
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setStep("id");
                setOtp("");
                setError(null);
              }}
            >
              Ganti ID
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
