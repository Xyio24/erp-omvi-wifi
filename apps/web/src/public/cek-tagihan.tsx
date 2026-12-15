import { Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Field, Input } from "../components/ui";
import { fetchBill, type PublicBillingData } from "./client";
import { BillCard, OnlinePayButton, PaymentCard, PublicLayout, WhatsappButton } from "./components";

/** Cek tagihan tanpa login: ID pelanggan + 4 digit terakhir nomor HP. */
export function CekTagihanPage() {
  const [code, setCode] = useState("");
  const [last4, setLast4] = useState("");
  const [data, setData] = useState<PublicBillingData | null>(null);
  const [companyName, setCompanyName] = useState("Layanan Internet");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setData(null);
    setLoading(true);
    try {
      const result = await fetchBill(code.trim(), last4.trim());
      setData(result);
      setCompanyName(result.company.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi gangguan. Coba lagi nanti.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <PublicLayout companyName={companyName} title="Cek tagihan">
      <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <Field label="ID pelanggan" hint="Tertera di kuitansi atau pesan dari admin.">
          {(id) => (
            <Input id={id} required maxLength={40} autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} />
          )}
        </Field>
        <Field label="4 digit terakhir nomor HP" hint="Nomor HP yang terdaftar di kami.">
          {(id) => (
            <Input
              id={id}
              required
              inputMode="numeric"
              pattern="\d{4}"
              maxLength={4}
              autoComplete="off"
              placeholder="0000"
              value={last4}
              onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
            />
          )}
        </Field>
        {error && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" className="w-full" loading={loading} disabled={!code.trim() || last4.length !== 4}>
          <Search className="size-4" aria-hidden /> Cek tagihan
        </Button>
      </form>

      {data && (
        <>
          {data.services.map((s, i) => (
            <BillCard key={i} bill={s} customer={data.customer} />
          ))}
          <OnlinePayButton url={data.onlinePayUrl} />
          <PaymentCard payment={data.payment} />
          <WhatsappButton url={data.whatsappUrl} />
        </>
      )}
    </PublicLayout>
  );
}
