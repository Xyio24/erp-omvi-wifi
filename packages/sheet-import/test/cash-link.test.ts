import { describe, expect, it } from "vitest";
import { DATE_TOLERANCE_DAYS, linkPayments, type LinkPayment, type LinkRow } from "../src/cash/link";

const pay = (id: string, customerId: string, paidOn: string, amount = 150000, accountName: string | null = "Kas Tunai", proofDate: string | null = null): LinkPayment => ({
  id,
  code: `MIG-${id}`,
  customerId,
  amount,
  paidOn,
  proofDate,
  accountName,
});
const row = (at: string, date: string, customerIds: string[], amount = 150000, accountName = "Kas Tunai"): LinkRow => ({ at, date, amount, accountName, customerIds });

describe("menautkan baris buku kas ke pembayaran", () => {
  it("tanggal, nominal, akun & pelanggan sama -> tertaut", () => {
    const out = linkPayments([row("CASH!B6", "2026-06-10", ["a"])], [pay("p1", "a", "2026-06-10")]);
    expect(out.get("CASH!B6")).toMatchObject({ kind: "linked", dateOffset: 0, payment: { id: "p1" } });
  });

  it("tanggal bukti transfer juga dianggap persis", () => {
    const out = linkPayments(
      [row("TRANSFER!B6", "2026-06-12", ["a"], 150000, "Rekening BRI")],
      [pay("p1", "a", "2026-06-10", 150000, "Rekening BRI", "2026-06-12")],
    );
    expect(out.get("TRANSFER!B6")).toMatchObject({ kind: "linked", dateOffset: 0 });
  });

  it("selisih tanggal kecil ditoleransi; pembayaran bulan sebelah tidak ikut terambil", () => {
    const rows = [row("r1", "2026-06-13", ["a"]), row("r2", "2026-07-13", ["a"])];
    const out = linkPayments(rows, [pay("p1", "a", "2026-06-10"), pay("p2", "a", "2026-07-10")]);
    expect(out.get("r1")).toMatchObject({ kind: "linked", payment: { id: "p1" }, dateOffset: -3 });
    expect(out.get("r2")).toMatchObject({ kind: "linked", payment: { id: "p2" } });
    const tooFar = linkPayments([row("r", "2026-06-20", ["a"])], [pay("p1", "a", "2026-06-10")]);
    expect(tooFar.get("r")).toEqual({ kind: "none" });
    expect(DATE_TOLERANCE_DAYS).toBe(7);
  });

  it("satu pembayaran hanya untuk satu baris; selisih terkecil didahulukan", () => {
    const rows = [row("r1", "2026-06-14", ["a"]), row("r2", "2026-06-11", ["a"])];
    const out = linkPayments(rows, [pay("p1", "a", "2026-06-10")]);
    expect(out.get("r2")).toMatchObject({ kind: "linked", payment: { id: "p1" } });
    expect(out.get("r1")).toEqual({ kind: "none" });
  });

  it("nominal berbeda atau pelanggan berbeda -> tidak tertaut", () => {
    const out = linkPayments([row("r1", "2026-06-10", ["a"], 100000), row("r2", "2026-06-10", ["b"])], [pay("p1", "a", "2026-06-10")]);
    expect(out.get("r1")).toEqual({ kind: "none" });
    expect(out.get("r2")).toEqual({ kind: "none" });
  });

  it("akun berbeda pada tanggal & nominal sama -> perlu ditinjau, tidak ditautkan", () => {
    const out = linkPayments([row("r1", "2026-06-10", ["a"], 150000, "Rekening BRI")], [pay("p1", "a", "2026-06-10", 150000, "Kas Tunai")]);
    expect(out.get("r1")).toMatchObject({ kind: "account_mismatch", payment: { id: "p1" } });
  });

  it("kandidat pelanggan ganda: tertaut hanya bila pembayarannya milik satu pelanggan", () => {
    const one = linkPayments([row("r", "2026-06-10", ["a", "b"])], [pay("p1", "b", "2026-06-10")]);
    expect(one.get("r")).toMatchObject({ kind: "linked", payment: { customerId: "b" } });
    const both = linkPayments([row("r", "2026-06-10", ["a", "b"])], [pay("p1", "a", "2026-06-10"), pay("p2", "b", "2026-06-10")]);
    expect(both.get("r")).toMatchObject({ kind: "ambiguous" });
    const near = linkPayments([row("r", "2026-06-12", ["a", "b"])], [pay("p1", "a", "2026-06-10"), pay("p2", "b", "2026-06-10")]);
    expect(near.get("r")).toMatchObject({ kind: "ambiguous" });
  });

  it("pembayaran yang sudah dipakai (migrasi sebelumnya) tidak diambil lagi", () => {
    const used = new Set(["p1"]);
    const out = linkPayments([row("r", "2026-06-10", ["a"])], [pay("p1", "a", "2026-06-10")], used);
    expect(out.get("r")).toEqual({ kind: "none" });
  });

  it("dua baris kembar dipasangkan ke dua pembayaran kembar", () => {
    const out = linkPayments(
      [row("r1", "2026-06-10", ["a"]), row("r2", "2026-06-10", ["a"])],
      [pay("p1", "a", "2026-06-10"), pay("p2", "a", "2026-06-10")],
    );
    const ids = ["r1", "r2"].map((k) => (out.get(k) as { payment: LinkPayment }).payment.id).sort();
    expect(ids).toEqual(["p1", "p2"]);
  });
});
