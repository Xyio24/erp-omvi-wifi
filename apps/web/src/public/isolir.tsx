import { useEffect, useState } from "react";
import { ErrorState, LoadingState } from "../components/ui/states";
import { fetchIsolir, type PublicBillingData } from "./client";
import { BillCard, OnlinePayButton, PaymentCard, PublicLayout, WhatsappButton } from "./components";

/**
 * Halaman tujuan pengalihan HTTP pelanggan yang diisolir (profil ISOLIR di MikroTik).
 * ENERGY 1: pelanggan sedang kesal, jadi tanpa kotak merah atau kuning; satu kalimat status sebagai h1, lalu
 * tagihan. "Bayar online" hanya tampil bila API memberi onlinePayUrl (null di listener isolir :8082, D18).
 */
export function IsolirPage() {
  const [data, setData] = useState<PublicBillingData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    fetchIsolir()
      .then((d) => live && setData(d))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [attempt]);

  const service = data?.services[0];
  const heading = !data ? "Layanan internet dibatasi" : service?.isolated ? "Internet Anda sedang diisolir" : "Layanan internet Anda dibatasi";
  const intro = data
    ? data.recognized
      ? "Layanan akan dibuka kembali setelah pembayaran tagihan diterima dan dikonfirmasi admin."
      : "Kami tidak dapat mengenali sambungan ini secara otomatis. Cek tagihan dengan ID pelanggan Anda, atau hubungi admin."
    : null;

  return (
    <PublicLayout companyName={data?.company.name} title="Layanan internet dibatasi" heading={heading} intro={intro}>
      {!data && !failed && <LoadingState label="Memuat tagihan…" />}
      {failed && !data && (
        <ErrorState
          title="Halaman tidak dapat dimuat"
          message="Periksa sambungan lalu coba lagi, atau hubungi admin."
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )}
      {data && (
        <>
          {service && <BillCard bill={service} customer={data.customer} />}
          <OnlinePayButton url={data.onlinePayUrl} />
          <PaymentCard payment={data.payment} />
          <WhatsappButton url={data.whatsappUrl} label={data.recognized ? "Konfirmasi pembayaran via WhatsApp" : "Hubungi admin via WhatsApp"} />
          {!data.recognized && (
            <p className="text-center">
              <a
                href="/cek-tagihan"
                className="inline-flex min-h-12 items-center text-base font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active"
              >
                Cek tagihan dengan ID pelanggan
              </a>
            </p>
          )}
          <p className="px-1 text-sm text-ink-muted">
            Situs lain yang memakai HTTPS (alamat diawali https://) tidak akan terbuka selama layanan diisolir. Gunakan halaman ini untuk membayar atau hubungi admin.
          </p>
        </>
      )}
    </PublicLayout>
  );
}
