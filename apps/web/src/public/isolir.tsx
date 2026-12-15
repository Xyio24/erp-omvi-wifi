import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { Spinner } from "../components/ui";
import { fetchIsolir, type PublicBillingData } from "./client";
import { BillCard, OnlinePayButton, PaymentCard, PublicLayout, WhatsappButton } from "./components";

/** Halaman tujuan pengalihan HTTP pelanggan yang diisolir (profil ISOLIR di MikroTik). */
export function IsolirPage() {
  const [data, setData] = useState<PublicBillingData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetchIsolir()
      .then((d) => live && setData(d))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  const company = data?.company.name ?? "Layanan Internet";
  const service = data?.services[0];

  return (
    <PublicLayout companyName={company} title="Layanan internet dibatasi">
      {!data && !failed && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500" role="status">
          <Spinner /> Memuat…
        </div>
      )}
      {failed && (
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
          Halaman tidak dapat dimuat. Muat ulang, atau hubungi admin.
        </p>
      )}
      {data && (
        <>
          <section className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
            <div>
              <p className="font-semibold">{service?.isolated ? "Internet Anda sedang diisolir" : "Layanan internet Anda dibatasi"}</p>
              <p className="mt-1">
                {data.recognized
                  ? "Layanan akan dibuka kembali setelah pembayaran tagihan diterima dan dikonfirmasi admin."
                  : "Kami tidak dapat mengenali sambungan ini secara otomatis. Cek tagihan dengan ID pelanggan Anda, atau hubungi admin."}
              </p>
            </div>
          </section>
          {service && <BillCard bill={service} customer={data.customer} />}
          <OnlinePayButton url={data.onlinePayUrl} />
          <PaymentCard payment={data.payment} />
          <WhatsappButton url={data.whatsappUrl} label={data.recognized ? "Konfirmasi pembayaran via WhatsApp" : "Hubungi admin via WhatsApp"} />
          {!data.recognized && (
            <a href="/cek-tagihan" className="block text-center text-sm font-medium text-brand-700 underline">
              Cek tagihan dengan ID pelanggan
            </a>
          )}
          <p className="px-1 text-xs text-slate-500">
            Situs lain yang memakai HTTPS (alamat diawali https://) tidak akan terbuka selama layanan diisolir. Gunakan halaman ini untuk membayar atau hubungi admin.
          </p>
        </>
      )}
    </PublicLayout>
  );
}
