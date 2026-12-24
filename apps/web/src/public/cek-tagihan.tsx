import { Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/form";
import { fetchBill, type PublicBillingData } from "./client";
import { BillCard, FormAlert, OnlinePayButton, Panel, PaymentCard, PublicLayout, TOUCH, WhatsappButton } from "./components";

/** Cek tagihan tanpa login: ID pelanggan + 4 digit terakhir nomor HP. */
export function CekTagihanPage() {
  const [code, setCode] = useState("");
  const [last4, setLast4] = useState("");
  const [data, setData] = useState<PublicBillingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setData(null);
    setLoading(true);
    try {
      setData(await fetchBill(code.trim(), last4.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi gangguan. Coba lagi nanti.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <PublicLayout companyName={data?.company.name} title="Cek tagihan" intro="Masukkan ID pelanggan dan 4 digit terakhir nomor HP yang terdaftar.">
      <Panel>
        <form onSubmit={onSubmit} className="space-y-4">
          <Field label="ID pelanggan" hint="Tertera di kuitansi atau pesan dari admin.">
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                required
                maxLength={40}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className={`font-mono ${TOUCH}`}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            )}
          </Field>
          <Field label="4 digit terakhir nomor HP" hint="Nomor HP yang terdaftar di kami.">
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                required
                inputMode="numeric"
                pattern="\d{4}"
                maxLength={4}
                autoComplete="off"
                placeholder="0000"
                className={TOUCH}
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
              />
            )}
          </Field>
          {error && <FormAlert>{error}</FormAlert>}
          <Button type="submit" className={`w-full ${TOUCH}`} loading={loading} disabled={!code.trim() || last4.length !== 4}>
            <Search className="size-5" aria-hidden /> Cek tagihan
          </Button>
        </form>
      </Panel>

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
