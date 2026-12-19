import { describe, expect, it } from "vitest";
import { isTechnicianPath } from "./route-states";

describe("404 di luar kerangka", () => {
  it("alamat aplikasi teknisi kembali ke Tugas Saya, alamat lain ke dashboard", () => {
    expect(isTechnicianPath("/teknisi")).toBe(true);
    expect(isTechnicianPath("/teknisi/tidak-ada")).toBe(true);
    expect(isTechnicianPath("/teknisi-lain")).toBe(false);
    expect(isTechnicianPath("/tidak-ada")).toBe(false);
  });
});
