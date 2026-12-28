/** Kartu laporan harian NOC: status jadwal, tombol kirim sesuai peran, dan catatan saat kirim otomatis WhatsApp mati. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmProvider } from "../ui/confirm-dialog";
import { NocReportCard } from "./noc-report-card";

function render(props: Parameters<typeof NocReportCard>[0]): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider>
        <NocReportCard {...props} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

const SEND = "Kirim laporan sekarang";
const HELD = "Kirim otomatis WhatsApp masih mati";

describe("NocReportCard", () => {
  it("tanpa data tersimpan: jadwal menyala (bawaan) dan tidak ada 'belum disimpan'", () => {
    const html = render({ value: undefined, canEdit: true, canSend: true, autoSendOn: true });
    expect(html).toContain("Terjadwal 16.00 WIB");
    expect(html).not.toContain("Perubahan belum disimpan");
    expect(html).toContain("Kirim otomatis setiap hari pukul 16.00 WIB");
  });

  it("jadwal dimatikan: status Jadwal mati", () => {
    expect(render({ value: { enabled: false }, canEdit: true, canSend: true, autoSendOn: true })).toContain("Jadwal mati");
  });

  it("tombol kirim hanya untuk yang boleh mengirim", () => {
    expect(render({ value: undefined, canEdit: false, canSend: true, autoSendOn: true })).toContain(SEND);
    expect(render({ value: undefined, canEdit: false, canSend: false, autoSendOn: true })).not.toContain(SEND);
  });

  it("tanpa hak ubah: kotak jadwal nonaktif dan ada penjelasan", () => {
    const html = render({ value: undefined, canEdit: false, canSend: true, autoSendOn: true });
    expect(html).toMatch(/<input[^>]*\sdisabled(?:=""|[\s>])/);
    expect(html).toContain("Hanya Owner dan Super Admin");
  });

  it("catatan 'Ditahan' muncul hanya saat kirim otomatis WhatsApp mati", () => {
    expect(render({ value: undefined, canEdit: true, canSend: true, autoSendOn: false })).toContain(HELD);
    expect(render({ value: undefined, canEdit: true, canSend: true, autoSendOn: true })).not.toContain(HELD);
  });
});
