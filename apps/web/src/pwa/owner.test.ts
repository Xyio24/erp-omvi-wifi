import { describe, expect, it } from "vitest";
import type { Me } from "../lib/types";
import { bindLocalDataToUser, isDifferentOwner, type OwnerDeps } from "./owner";

// Data fiktif
const A: Me = { id: "user-a", name: "Teknisi Contoh A", email: "a@test.local", staffId: null, roles: ["teknisi"] };
const B: Me = { id: "user-b", name: "Teknisi Contoh B", email: "b@test.local", staffId: null, roles: ["teknisi"] };

function deps(stored: unknown, opts: { wipeFails?: boolean } = {}) {
  const log: string[] = [];
  const state = { stored };
  const d: OwnerDeps = {
    getStored: async () => state.stored,
    putStored: async (me) => {
      log.push("put");
      state.stored = me;
    },
    wipeLocal: async () => {
      log.push("wipe");
      if (opts.wipeFails) throw new Error("idb rusak");
    },
    clearApi: async () => void log.push("clearApi"),
  };
  return { d, log, state };
}

describe("data lokal terikat ke pengguna", () => {
  it("pemilik sama: tidak ada yang dihapus, identitas diperbarui", async () => {
    const { d, log } = deps(A);
    expect(await bindLocalDataToUser({ ...A, name: "Nama Baru" }, d)).toBe(false);
    expect(log).toEqual(["put"]);
  });

  it("belum ada pemilik tersimpan: hanya menyimpan identitas", async () => {
    const { d, log, state } = deps(undefined);
    expect(await bindLocalDataToUser(A, d)).toBe(false);
    expect(log).toEqual(["put"]);
    expect((state.stored as Me).id).toBe("user-a");
  });

  it("pengguna lain masuk tanpa Keluar: cache API dan semua data lokal dibersihkan SEBELUM identitas baru disimpan", async () => {
    const { d, log, state } = deps(A);
    expect(await bindLocalDataToUser(B, d)).toBe(true);
    expect(log).toEqual(["clearApi", "wipe", "put"]);
    expect((state.stored as Me).id).toBe("user-b");
  });

  it("pembersihan gagal: kesalahan diteruskan dan identitas lama tidak ditimpa", async () => {
    const { d, state } = deps(A, { wipeFails: true });
    await expect(bindLocalDataToUser(B, d)).rejects.toThrow();
    expect((state.stored as Me).id).toBe("user-a");
  });

  it("isDifferentOwner mengabaikan data tersimpan yang bukan identitas valid", () => {
    expect(isDifferentOwner(undefined, B)).toBe(false);
    expect(isDifferentOwner({ foo: 1 }, B)).toBe(false);
    expect(isDifferentOwner(A, B)).toBe(true);
    expect(isDifferentOwner(A, A)).toBe(false);
  });
});
