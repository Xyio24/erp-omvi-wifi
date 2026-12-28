import { describe, expect, it } from "vitest";
import { canonicalJson, sameJson } from "./same-json";

describe("sameJson", () => {
  it("objek yang sama dengan urutan kunci berbeda dianggap sama, di semua tingkat", () => {
    // Urutan kunci yang dikembalikan jsonb Postgres: kunci pendek dulu, lalu alfabet
    const dariServer = { note: "", ewallets: [], bankAccounts: [{ bank: "BCA", holder: "Budi", number: "123456" }] };
    const dariForm = { bankAccounts: [{ bank: "BCA", number: "123456", holder: "Budi" }], ewallets: [], note: "" };
    expect(JSON.stringify(dariServer)).not.toBe(JSON.stringify(dariForm));
    expect(sameJson(dariServer, dariForm)).toBe(true);
  });

  it("isi yang berbeda tetap terdeteksi, termasuk di dalam objek bersarang dan array", () => {
    expect(sameJson({ a: { b: 1 } }, { a: { b: 2 } })).toBe(false);
    expect(sameJson({ a: [{ x: 1 }] }, { a: [{ x: 1 }, { x: 2 }] })).toBe(false);
    expect(sameJson({ a: "BCA " }, { a: "BCA" })).toBe(false);
    expect(sameJson({ a: null }, { a: 0 })).toBe(false);
  });

  it("urutan elemen array bermakna", () => {
    expect(sameJson({ banks: ["BCA", "BNI"] }, { banks: ["BNI", "BCA"] })).toBe(false);
    expect(sameJson([{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: 2 }])).toBe(true);
  });

  it("kunci bernilai undefined sama dengan kunci yang tidak ada (seperti JSON.stringify)", () => {
    expect(sameJson({ name: "OMVI", address: undefined }, { name: "OMVI" })).toBe(true);
  });

  it("nilai sederhana dan null", () => {
    expect(sameJson(null, null)).toBe(true);
    expect(sameJson("a", "a")).toBe(true);
    expect(sameJson(1, 2)).toBe(false);
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
});
