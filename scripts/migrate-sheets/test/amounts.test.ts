import { describe, expect, it } from "vitest";
import { parseAmount, parseAmountText } from "../src/amounts";

describe("nominal rupiah dari sel", () => {
  it("angka dan teks bergaya Indonesia/Inggris", () => {
    expect(parseAmount(150000).value).toBe(150000);
    expect(parseAmount("Rp120.000")).toMatchObject({ value: 120000, fromText: true, invalid: false });
    expect(parseAmount("Rp 1.856.000,00").value).toBe(1856000);
    expect(parseAmount("Rp. 75.000").value).toBe(75000);
    expect(parseAmount("IDR 75,000").value).toBe(75000);
    expect(parseAmount("120,000").value).toBe(120000);
    expect(parseAmount("1,856,000").value).toBe(1856000);
    expect(parseAmount("120000").value).toBe(120000);
    expect(parseAmount("  150.000  ").value).toBe(150000);
    expect(parseAmount("150.000,-").value).toBe(150000);
  });

  it("singkatan rb/ribu/k/jt/juta", () => {
    expect(parseAmount("150rb").value).toBe(150000);
    expect(parseAmount("150 ribu").value).toBe(150000);
    expect(parseAmount("75k").value).toBe(75000);
    expect(parseAmount("1,5jt").value).toBe(1500000);
    expect(parseAmount("2 juta").value).toBe(2000000);
  });

  it("negatif: minus, Rp negatif, dan tanda kurung", () => {
    expect(parseAmount(-50000).value).toBe(-50000);
    expect(parseAmount("-Rp50.000").value).toBe(-50000);
    expect(parseAmount("Rp -50.000").value).toBe(-50000);
    expect(parseAmount("(50.000)").value).toBe(-50000);
  });

  it("pecahan dibulatkan dan ditandai", () => {
    expect(parseAmount(100000.4)).toMatchObject({ value: 100000, rounded: true });
    expect(parseAmount("Rp 1.000,50")).toMatchObject({ value: 1001, rounded: true });
    expect(parseAmount(100000).rounded).toBe(false);
  });

  it("kosong, placeholder, dan tidak terbaca", () => {
    for (const empty of [null, "", "  ", "-", "--", "#N/A"]) expect(parseAmount(empty), String(empty)).toMatchObject({ value: null, invalid: false });
    for (const bad of ["abc", "Rp", "12a34", "1.2.3", "satu juta"]) expect(parseAmount(bad), bad).toMatchObject({ value: null, invalid: true });
    expect(parseAmount(Number.NaN).invalid).toBe(true);
    expect(parseAmount(true).invalid).toBe(true);
    expect(parseAmountText("1.2345")).toBeNull(); // bukan pemisah ribuan yang sah
  });
});
