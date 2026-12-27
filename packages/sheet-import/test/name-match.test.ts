import { describe, expect, it } from "vitest";
import { dice, isConfident, matchName, nameFromDescription, nameSimilarity, normalizePersonName, type NameCandidate } from "../src/name-match";

const CUSTOMERS: (NameCandidate & { code: string })[] = [
  { id: "c1", code: "123111", name: "Pelanggan Contoh Satu" },
  { id: "c2", code: "123112", name: "Siti Rahmawati Contoh" },
  { id: "c3", code: "123121", name: "Budi Santoso Contoh" },
  { id: "c4", code: "123122", name: "Budi Santosa Contoh" },
  { id: "c5", code: "123131", name: "Dewi Lestari Contoh" },
];

describe("nama dari keterangan buku kas", () => {
  it("sapaan, kata umum & angka dibuang; ID 6 digit diambil", () => {
    expect(nameFromDescription("1st payment Ibu Siti Rahmawati Contoh 123112")).toEqual({ name: "siti rahmawati contoh", codes: ["123112"] });
    expect(nameFromDescription("Payment Bpk. Budi Santoso - wifi Juli")).toEqual({ name: "budi santoso", codes: [] });
    expect(nameFromDescription("Cashback 3x Dewi Lestari")).toMatchObject({ name: "dewi lestari" });
    expect(nameFromDescription("Bensin 25000").name).toBe("bensin");
    expect(nameFromDescription("12345 67890123").codes).toEqual([]); // bukan tepat 6 digit
    expect(nameFromDescription("payment 123111 123111").codes).toEqual(["123111"]);
    expect(nameFromDescription("payment wifi bulan agustus").name).toBeNull();
  });

  it("normalisasi nama: sapaan, tanda baca, diakritik", () => {
    expect(normalizePersonName("Ibu  SITI, Rahmawati")).toBe("siti rahmawati");
    expect(normalizePersonName("Mas Budi-Santoso")).toBe("budi santoso");
    expect(normalizePersonName("Müller Contoh")).toBe("muller contoh");
  });
});

describe("kemiripan nama", () => {
  it("dice & skor", () => {
    expect(dice("abc", "abc")).toBe(1);
    expect(dice("a", "b")).toBe(0);
    expect(dice("rahmawati", "rahmawaty")).toBeGreaterThan(0.7);
    expect(nameSimilarity("siti rahmawati", "Siti Rahmawati Contoh").coverage).toBe(1);
    expect(nameSimilarity("", "x y").score).toBe(0);
  });
});

describe("mencocokkan nama ke pelanggan", () => {
  it("ID di keterangan paling kuat", () => {
    const m = matchName("nama yang salah", CUSTOMERS, ["123131"]);
    expect(m).toMatchObject({ kind: "code", candidate: { id: "c5" } });
    expect(isConfident(m)).toBe(true);
  });

  it("nama persis (urutan bebas, sapaan diabaikan)", () => {
    expect(matchName("rahmawati siti contoh", CUSTOMERS)).toMatchObject({ kind: "exact", candidate: { id: "c2" } });
    expect(matchName(normalizePersonName("Ibu Dewi Lestari Contoh"), CUSTOMERS)).toMatchObject({ kind: "exact", candidate: { id: "c5" } });
  });

  it("salah ketik ringan -> fuzzy (cukup yakin)", () => {
    const m = matchName("dewi lestary contoh", CUSTOMERS);
    expect(m).toMatchObject({ kind: "fuzzy", candidate: { id: "c5" } });
    expect(isConfident(m)).toBe(true);
  });

  it("hanya nama depan -> lemah, belum cukup untuk menautkan", () => {
    const m = matchName("siti", CUSTOMERS);
    expect(m).toMatchObject({ kind: "weak", candidate: { id: "c2" } });
    expect(isConfident(m)).toBe(false);
  });

  it("dua kandidat sama kuat -> ambigu", () => {
    const m = matchName("budi santos contoh", CUSTOMERS);
    expect(m.kind).toBe("ambiguous");
    expect(m.kind === "ambiguous" && m.candidates.map((c) => c.id).sort()).toEqual(["c3", "c4"]);
    expect(isConfident(m)).toBe(false);
  });

  it("nama sama persis milik dua pelanggan -> ambigu", () => {
    const dup = [...CUSTOMERS, { id: "c9", code: "123199", name: "Dewi Lestari Contoh" }];
    expect(matchName("dewi lestari contoh", dup).kind).toBe("ambiguous");
  });

  it("tidak ada kemiripan atau tidak ada nama -> none", () => {
    expect(matchName("xqz wvu", CUSTOMERS)).toEqual({ kind: "none" });
    expect(matchName(null, CUSTOMERS)).toEqual({ kind: "none" });
    expect(matchName("", CUSTOMERS)).toEqual({ kind: "none" });
    expect(matchName("siti", [])).toEqual({ kind: "none" });
  });

  it("ID yang tidak ada di database jatuh ke pencocokan nama", () => {
    expect(matchName("siti rahmawati contoh", CUSTOMERS, ["999999"])).toMatchObject({ kind: "exact", candidate: { id: "c2" } });
  });
});
