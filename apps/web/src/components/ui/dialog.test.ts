import { describe, expect, it } from "vitest";
import { focusReturnTarget } from "./dialog";

/** Elemen tiruan: cukup `isConnected` (lingkungan uji tanpa DOM). */
const node = (name: string, isConnected = true) => ({ name, isConnected });

describe("pengembalian fokus Dialog", () => {
  const body = node("body");
  const opener = node("tombol pembuka");
  const rowLink = node("tautan baris");

  it("fokus yang hilang (body, kosong, atau elemen lepas) kembali ke pembuka yang masih terpasang", () => {
    expect(focusReturnTarget({ active: body, body, opener })).toBe(opener);
    expect(focusReturnTarget({ active: null, body, opener })).toBe(opener);
    expect(focusReturnTarget({ active: node("tombol Tutup", false), body, opener })).toBe(opener);
  });

  it("fokus yang sudah dipindah (pengguna atau dialog berikutnya) tidak direbut", () => {
    expect(focusReturnTarget({ active: node("isian dialog berikutnya"), body, opener, fallback: () => rowLink })).toBeNull();
  });

  it("pembuka yang ikut hilang (baris terhapus) memakai target cadangan bila ada", () => {
    const gone = node("tombol baris terhapus", false);
    expect(focusReturnTarget({ active: body, body, opener: gone, fallback: () => rowLink })).toBe(rowLink);
    expect(focusReturnTarget({ active: body, body, opener: gone })).toBeNull();
  });

  it("dialog yang dibuka dari URL (pembuka = body) memakai target cadangan, mis. tautan baris ?onu=<id>", () => {
    expect(focusReturnTarget({ active: body, body, opener: body, fallback: () => rowLink })).toBe(rowLink);
    expect(focusReturnTarget({ active: body, body, opener: null, fallback: () => rowLink })).toBe(rowLink);
  });

  it("target cadangan yang tidak ditemukan atau sudah lepas diabaikan", () => {
    expect(focusReturnTarget({ active: body, body, opener: null, fallback: () => null })).toBeNull();
    expect(focusReturnTarget({ active: body, body, opener: null, fallback: () => undefined })).toBeNull();
    expect(focusReturnTarget({ active: body, body, opener: null, fallback: () => node("tautan lama", false) })).toBeNull();
  });

  it("target cadangan tidak dipanggil selama pembuka masih ada", () => {
    let calls = 0;
    const fallback = () => {
      calls += 1;
      return rowLink;
    };
    expect(focusReturnTarget({ active: body, body, opener, fallback })).toBe(opener);
    expect(calls).toBe(0);
  });
});
