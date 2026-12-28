/**
 * Tulisan "Perubahan belum disimpan" harus hilang setelah simpan berhasil. Nilai tersimpan dibaca dari kolom jsonb
 * Postgres yang mengurutkan kunci sendiri (pendek dulu, lalu alfabet), jadi urutannya tidak sama dengan isian form.
 * Kartu lain yang membandingkan isian dengan nilai server ditutup oleh uji sameJson (lib/same-json.test.ts) dan
 * penjaga di tools/settings-dirty-guard.test.ts.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmProvider } from "../ui/confirm-dialog";
import { PaymentInstructionsCard } from "./payment-instructions-card";

const BELUM_DISIMPAN = "Perubahan belum disimpan";

function render(node: React.ReactNode): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ConfirmProvider>{node}</ConfirmProvider>
    </QueryClientProvider>,
  );
}

describe("Cara pembayaran: nilai tersimpan dari jsonb", () => {
  // Persis urutan kunci hasil jsonb: note, ewallets, bankAccounts; di dalam rekening: bank, holder, number
  const tersimpan = {
    note: "Kirim bukti ke admin",
    ewallets: [{ name: "DANA", holder: "Budi", number: "081200000001" }],
    bankAccounts: [{ bank: "BCA", holder: "Budi", number: "1234567890" }],
  };

  it("tidak menampilkan 'belum disimpan' bila isian sama dengan yang tersimpan", () => {
    expect(render(<PaymentInstructionsCard value={tersimpan} canEdit />)).not.toContain(BELUM_DISIMPAN);
  });

  it("tanpa data tersimpan (bawaan kosong) juga bersih", () => {
    expect(render(<PaymentInstructionsCard value={undefined} canEdit />)).not.toContain(BELUM_DISIMPAN);
  });
});
