import { describe, expect, it } from "vitest";
import { focusIsLost, lostFocusStep } from "./focus";

/** Elemen tiruan: cukup `isConnected` dan `disabled` (lingkungan uji tanpa DOM). */
const node = (name: string, isConnected = true, disabled = false) => ({ name, isConnected, disabled });

describe("fokus setelah kontrol hilang", () => {
  const body = node("body");
  const origin = node("tombol Ganti");
  const next = node("isian Cari pelanggan");

  it("fokus hilang bila kosong, di body, di elemen lepas, atau di tombol yang kini nonaktif", () => {
    expect(focusIsLost(null, body)).toBe(true);
    expect(focusIsLost(body, body)).toBe(true);
    expect(focusIsLost(node("tombol terhapus", false), body)).toBe(true);
    expect(focusIsLost(node("Kirim (isian kosong)", true, true), body)).toBe(true);
    expect(focusIsLost(origin, body)).toBe(false);
  });

  it("selama fokus masih di kontrol asal, tunggu render ulang", () => {
    expect(lostFocusStep({ active: origin, body, origin, candidates: [() => next] })).toBe("wait");
  });

  it("fokus yang sudah dipindah pengguna tidak direbut", () => {
    expect(lostFocusStep({ active: node("tautan lain"), body, origin, candidates: [() => next] })).toBe("stop");
  });

  it("fokus yang hilang pindah ke kandidat pertama yang terpasang dan aktif", () => {
    const gone = node("baris berikutnya (sudah lepas)", false);
    const off = node("tombol nonaktif", true, true);
    expect(lostFocusStep({ active: body, body, origin, candidates: [() => null, () => gone, () => off, () => next] })).toEqual({ focus: next });
  });

  it("kandidat belum ada (data masih dimuat): tunggu, bukan menyerah", () => {
    expect(lostFocusStep({ active: body, body, origin, candidates: [() => undefined] })).toBe("wait");
  });

  it("kontrol asal yang menjadi nonaktif dianggap hilang (Kirim setelah komentar terkirim)", () => {
    const kirim = node("Kirim", true, true);
    expect(lostFocusStep({ active: kirim, body, origin: kirim, candidates: [() => next] })).toEqual({ focus: next });
  });
});
