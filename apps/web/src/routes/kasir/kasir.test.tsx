import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FactList } from "../../components/ui";
import type { CashierSubscription } from "../../lib/types";
import { subscriptionFacts } from "./facts";
import { CashierForbidden, PAYMENT_VALIDITY, SummaryRow, VoidBadge, WhatsappConfirmation } from "./shared";

/** Layanan fiktif secukupnya untuk uji rail fakta kasir. */
function sub(patch: Partial<CashierSubscription>): CashierSubscription {
  return {
    id: "00000000-0000-4000-8000-000000000101",
    customerId: "00000000-0000-4000-8000-000000000100",
    status: "active",
    isFasum: false,
    pppoeUsername: "TSTM-0001",
    nextDueDate: "2026-12-10",
    isolatedSince: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    package: { id: "p1", name: "15 Mbps", price: 150_000 },
    lastPayment: null,
    dueState: "ok",
    daysOverdue: null,
    isolated: false,
    payable: true,
    blockedReason: null,
    ...patch,
  } as CashierSubscription;
}

const withQuery = (node: ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;

describe("kasir: tanpa akses", () => {
  it("memakai ForbiddenState dengan judul yang dicari E2E spec 01", () => {
    const html = renderToStaticMarkup(<CashierForbidden />);
    expect(html).toMatch(/tidak punya akses/i);
    expect(html).toContain("Modul kasir hanya untuk kasir");
  });
});

describe("kasir: rail fakta layanan", () => {
  it("terlambat bayar ditandai teks bahaya dengan glyph, bukan warna saja", () => {
    const facts = subscriptionFacts(sub({ dueState: "overdue", daysOverdue: 5, nextDueDate: "2026-12-05" }), "2026-12-10");
    const late = facts.find((f) => f.label === "Terlambat");
    expect(late).toBeDefined();
    const html = renderToStaticMarkup(<FactList facts={facts} />);
    expect(html).toContain("5 hari");
    expect(html).toContain("text-danger");
    expect(html).toContain('aria-hidden="true"');
  });

  it("isolir tampil sebagai tanggal biasa, tanpa teks bahaya (isolir bukan gangguan)", () => {
    const facts = subscriptionFacts(sub({ status: "isolated", isolated: true, isolatedSince: "2026-12-01", dueState: "ok" }), "2026-12-10");
    const isolated = facts.find((f) => f.label === "Isolir sejak");
    expect(isolated).toBeDefined();
    const html = renderToStaticMarkup(<>{isolated!.value}</>);
    expect(html).not.toContain("text-danger");
    expect(facts.some((f) => f.label === "Terlambat")).toBe(false);
  });

  it("PPPoE ditulis mono", () => {
    expect(subscriptionFacts(sub({}), "2026-12-10").find((f) => f.label === "PPPoE")?.mono).toBe(true);
  });
});

describe("kasir: status pembayaran", () => {
  it("dibatalkan memakai StatusTag keluarga bahaya, tidak tampil bila sah", () => {
    expect(PAYMENT_VALIDITY.void.family).toBe("danger");
    expect(renderToStaticMarkup(<VoidBadge voidedAt={null} />)).toBe("");
    const html = renderToStaticMarkup(<VoidBadge voidedAt="2026-12-10T03:00:00.000Z" reason="Salah input" />);
    expect(html).toContain("Dibatalkan");
    expect(html).toContain('title="Salah input"');
  });

  it("SummaryRow menulis pasangan dt/dd", () => {
    const html = renderToStaticMarkup(
      <dl>
        <SummaryRow label="Total" strong>
          Rp150.000
        </SummaryRow>
      </dl>,
    );
    expect(html).toMatch(/<dt[^>]*>Total<\/dt>/);
    expect(html).toMatch(/<dd[^>]*>Rp150\.000<\/dd>/);
  });
});

describe("kasir: konfirmasi WhatsApp", () => {
  it("mode manual: status menunggu dengan tombol buka, salin, dan tandai terkirim", () => {
    const html = renderToStaticMarkup(
      withQuery(
        <WhatsappConfirmation
          paymentId="00000000-0000-4000-8000-000000000001"
          initial={{ ok: true, mode: "manual", status: "manual_pending", messageId: "m1", text: "Terima kasih, Pelanggan Contoh", waMeLink: "https://wa.me/6281200000001", holdReason: null } as never}
        />,
      ),
    );
    expect(html).toContain("Menunggu dikirim kasir");
    expect(html).toContain("Buka WhatsApp");
    expect(html).toContain("Salin teks");
    expect(html).toContain("Tandai terkirim");
  });

  it("gagal membuat pesan: alasan terlihat dan ada Coba lagi", () => {
    const html = renderToStaticMarkup(withQuery(<WhatsappConfirmation paymentId="p1" initial={{ ok: false, error: "Nomor HP kosong" }} />));
    expect(html).toContain("Nomor HP kosong");
    expect(html).toContain("Coba lagi");
  });

  it("pembayaran dibatalkan: tidak ada tombol kirim", () => {
    const html = renderToStaticMarkup(withQuery(<WhatsappConfirmation paymentId="p1" initial={null} voided />));
    expect(html).toContain("konfirmasi tidak dikirim");
    expect(html).not.toContain("<button");
  });
});
