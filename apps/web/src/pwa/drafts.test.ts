import { describe, expect, it } from "vitest";
import { isDraftDirty, localDataSentence, pickDraftSource } from "./drafts";

describe("draf lokal", () => {
  it("dirty hanya bila berbeda dari awal", () => {
    expect(isDraftDirty({ a: "1", b: ["x"] }, { a: "1", b: ["x"] })).toBe(false);
    expect(isDraftDirty({ a: "2", b: ["x"] }, { a: "1", b: ["x"] })).toBe(true);
  });

  it("draf lokal diutamakan dan menandai server yang berubah", () => {
    expect(pickDraftSource(undefined, "t1")).toEqual({ source: "server", serverChanged: false });
    expect(pickDraftSource({ baseUpdatedAt: "t1" }, "t1")).toEqual({ source: "local", serverChanged: false });
    expect(pickDraftSource({ baseUpdatedAt: "t1" }, "t2")).toEqual({ source: "local", serverChanged: true });
    expect(pickDraftSource({ baseUpdatedAt: null }, "t2")).toEqual({ source: "local", serverChanged: false });
  });

  it("kalimat konfirmasi keluar akun", () => {
    expect(localDataSentence(0, 0)).toBeNull();
    expect(localDataSentence(2, 0)).toBe("2 draf hasil kerja");
    expect(localDataSentence(0, 3)).toBe("3 kiriman yang belum terkirim");
    expect(localDataSentence(1, 3)).toBe("1 draf hasil kerja dan 3 kiriman yang belum terkirim");
  });
});
