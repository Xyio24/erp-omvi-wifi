/** Masuk ke portal pelanggan: tautan sekali pakai dari admin (#t=...) atau kode OTP lewat WhatsApp. */
import { KeyRound, MessageCircle, Send } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, buttonClass } from "../components/ui/button";
import { Field, Input } from "../components/ui/form";
import { ErrorState, LoadingState } from "../components/ui/states";
import { cn } from "../lib/cn";
import { FormAlert, Notice, Panel, PublicLayout, TOUCH, TOUCH_WRAP } from "../public/components";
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

  const loadConfig = useCallback(() => {
    setFatal(null);
    portalApi
      .config()
      .then(setConfig)
      .catch((e: unknown) => setFatal(errorText(e)));
  }, []);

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
    loadConfig();
  }, [loadConfig]);

  return (
    <PublicLayout
      companyName={config?.company.name ?? null}
      title="Masuk ke portal pelanggan"
      heading="Masuk ke portal"
      intro="Lihat tagihan, bayar online, dan lapor gangguan dari HP Anda."
    >
      {linkBusy ? (
        <LoadingState label="Memeriksa tautan login…" />
      ) : fatal ? (
        <ErrorState title="Halaman masuk tidak dapat dimuat" message={fatal} onRetry={loadConfig} />
      ) : !config ? (
        <LoadingState label="Memuat halaman masuk…" />
      ) : (
        <>
          {linkError && <FormAlert>{linkError}</FormAlert>}
          {config.otpAvailable ? <OtpForm /> : <LinkInfo whatsappUrl={config.whatsappUrl} />}
          {config.otpAvailable && (
            <p className="px-1 text-center text-sm text-ink-muted">
              Tidak menerima kode? Minta tautan login kepada admin
              {config.whatsappUrl && (
                <>
                  {" "}
                  lewat{" "}
                  <a className="inline-flex min-h-12 items-center font-medium text-primary-ink underline" href={config.whatsappUrl} rel="noopener noreferrer">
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
    <Panel
      title={
        <span className="flex items-center gap-2">
          <KeyRound className="size-5 text-ink-soft" aria-hidden /> Masuk dengan tautan dari admin
        </span>
      }
    >
      <p className="text-base text-ink">
        Untuk masuk, minta <b>tautan login</b> kepada admin kami. Tautan dikirim lewat WhatsApp ke nomor yang terdaftar, berlaku 24 jam, dan hanya bisa dipakai satu kali.
      </p>
      {whatsappUrl && (
        <a href={whatsappUrl} rel="noopener noreferrer" className={buttonClass("outline", "md", cn("mt-4 w-full", TOUCH_WRAP))}>
          <MessageCircle className="size-5 shrink-0" aria-hidden /> Minta tautan lewat WhatsApp
        </a>
      )}
    </Panel>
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
    <Panel>
      <form onSubmit={step === "id" ? request : verify} className="space-y-4">
        <Field label="ID pelanggan" hint="Tertera di kuitansi atau pesan dari admin.">
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              className={cn("font-mono", TOUCH)}
              required
              maxLength={40}
              autoComplete="username"
              autoCapitalize="characters"
              disabled={step === "code"}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
        {step === "code" && (
          <>
            {info && <Notice tone="info">{info}</Notice>}
            <Field label="Kode 6 angka dari WhatsApp">
              {(id) => (
                <Input
                  id={id}
                  className={cn("font-mono tracking-widest", TOUCH)}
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
        {error && <FormAlert>{error}</FormAlert>}
        <div className="flex flex-wrap gap-3">
          {step === "id" ? (
            <Button type="submit" className={cn("w-full", TOUCH_WRAP)} loading={busy} disabled={!code.trim()}>
              <Send className="size-5" aria-hidden /> Kirim kode ke WhatsApp
            </Button>
          ) : (
            <>
              <Button type="submit" className={cn("flex-1", TOUCH)} loading={busy} disabled={otp.length !== 6}>
                Masuk
              </Button>
              <Button
                type="button"
                variant="outline"
                className={TOUCH}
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
    </Panel>
  );
}
