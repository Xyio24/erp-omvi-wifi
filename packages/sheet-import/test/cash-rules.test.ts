import { describe, expect, it } from "vitest";
import { accountFromLabel, methodOf } from "../src/cash/accounts";
import { categorizeCash } from "../src/cash/categories";

describe("kategori buku kas dari kata kunci", () => {
  const cat = (d: string, dir: "in" | "out" = "in") => categorizeCash(d, dir).key;

  it("pembayaran pelanggan (uang masuk)", () => {
    expect(cat("Payment Ibu Pelanggan Contoh 123111")).toBe("payment");
    expect(cat("1st payment Pak Contoh")).toBe("payment");
    expect(cat("Bayar wifi bulan Juli")).toBe("payment");
    expect(cat("Pembayaran PSB Pelanggan Contoh")).toBe("payment");
  });

  it("fee PSB teknisi, fee AE/sales, cashback, kasbon (uang keluar)", () => {
    expect(cat("Fee PSB Teknisi Contoh", "out")).toBe("psb_fee");
    expect(cat("Payment fee pemasangan Pelanggan Contoh", "out")).toBe("psb_fee");
    expect(cat("Upah instalasi", "out")).toBe("psb_fee");
    expect(cat("Fee AE Sales Contoh", "out")).toBe("ae_fee");
    expect(cat("Komisi sales", "out")).toBe("ae_fee");
    expect(cat("Cashback pelanggan contoh", "out")).toBe("cashback");
    expect(cat("Cash back 3 bulan", "out")).toBe("cashback");
    expect(cat("Kasbon Teknisi Contoh", "out")).toBe("kasbon");
    expect(cat("Pinjam uang", "out")).toBe("kasbon");
  });

  it("kasbon dikembalikan = uang masuk, tetap kasbon", () => {
    expect(cat("Kasbon kembali Contoh", "in")).toBe("kasbon");
  });

  it("pembelian material dan operasional", () => {
    expect(cat("Beli kabel dropcore 1 roll", "out")).toBe("purchase");
    expect(cat("Splitter 1:8", "out")).toBe("purchase");
    expect(cat("Bensin teknisi", "out")).toBe("operational");
    expect(cat("Uang makan teknisi", "out")).toBe("operational");
  });

  it("transfer antar akun & lainnya", () => {
    expect(cat("Setor ke rekening", "out")).toBe("transfer");
    expect(cat("Tarik tunai", "in")).toBe("transfer");
    expect(cat("lain-lain", "out")).toBe("other");
  });

  it("arah mempengaruhi: 'payment' pada uang keluar bukan pembayaran pelanggan", () => {
    expect(categorizeCash("Payment Pelanggan Contoh", "out").key).not.toBe("payment");
  });

  it("tidak dikenali -> other + matched=false (perlu ditinjau)", () => {
    expect(categorizeCash("xyz abc", "out")).toMatchObject({ key: "other", matched: false });
    expect(categorizeCash("", "in")).toMatchObject({ key: "other", matched: false });
    expect(categorizeCash("Payment Contoh", "in").matched).toBe(true);
  });
});

describe("akun kas dari label", () => {
  it("tunai, bank, e-wallet", () => {
    expect(accountFromLabel("Tunai")).toEqual({ name: "Kas Tunai", type: "cash" });
    expect(accountFromLabel("kas tunai")).toEqual({ name: "Kas Tunai", type: "cash" });
    expect(accountFromLabel("Rekening BRI")).toEqual({ name: "Rekening BRI", type: "bank" });
    expect(accountFromLabel("rek bca")).toEqual({ name: "Rekening BCA", type: "bank" });
    expect(accountFromLabel("BRI")).toEqual({ name: "Rekening BRI", type: "bank" });
    expect(accountFromLabel("DANA")).toEqual({ name: "DANA", type: "ewallet" });
    expect(accountFromLabel("Shopee Pay")).toEqual({ name: "ShopeePay", type: "ewallet" });
  });
  it("tidak dikenal atau kosong -> null", () => {
    expect(accountFromLabel("Pak Contoh")).toBeNull();
    expect(accountFromLabel("")).toBeNull();
    expect(accountFromLabel(null)).toBeNull();
  });
  it("metode: tunai -> cash, selain itu transfer", () => {
    expect(methodOf({ name: "Kas Tunai", type: "cash" })).toBe("cash");
    expect(methodOf({ name: "Rekening BRI", type: "bank" })).toBe("transfer");
    expect(methodOf({ name: "DANA", type: "ewallet" })).toBe("transfer");
  });
});
