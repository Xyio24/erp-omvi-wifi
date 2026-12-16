import { describe, expect, it } from "vitest";
import { assertLoadDatabase, loadDatabaseIssue, parseDatabaseUrl } from "../src/load-guard";

const url = (name: string, host = "localhost") => `postgres://u:p@${host}:5442/${name}`;

describe("pengaman database uji beban", () => {
  it("menolak database kerja dan database uji bersama, apa pun flag-nya", () => {
    for (const name of ["omvi", "omvi_test", "postgres", "template1"]) {
      expect(loadDatabaseIssue(url(name)), name).toMatch(/dilindungi/);
      expect(loadDatabaseIssue(url(name), { allowDb: name }), `${name} + allow-db`).toMatch(/dilindungi/);
    }
  });

  it("mengizinkan nama berakhiran _load", () => {
    expect(loadDatabaseIssue(url("omvi_w5_ops_load"))).toBeNull();
    expect(loadDatabaseIssue(url("x_load"))).toBeNull();
  });

  it("menolak nama lain kecuali dinyatakan persis lewat allowDb", () => {
    expect(loadDatabaseIssue(url("omvi_w5_ops"))).toMatch(/tidak berakhiran _load/);
    expect(loadDatabaseIssue(url("omvi_w5_ops"), { allowDb: "lain" })).toMatch(/tidak berakhiran _load/);
    expect(loadDatabaseIssue(url("omvi_w5_ops"), { allowDb: "omvi_w5_ops" })).toBeNull();
  });

  it("database uji tes otomatis (_test) tidak bisa diizinkan lewat allowDb", () => {
    expect(loadDatabaseIssue(url("omvi_w5_ops_test"), { allowDb: "omvi_w5_ops_test" })).toMatch(/database uji/);
  });

  it("menolak server non-lokal kecuali allowRemote", () => {
    expect(loadDatabaseIssue(url("a_load", "db.example.com"))).toMatch(/bukan lokal/);
    expect(loadDatabaseIssue(url("a_load", "db.example.com"), { allowRemote: true })).toBeNull();
    expect(loadDatabaseIssue(url("a_load", "127.0.0.1"))).toBeNull();
    expect(loadDatabaseIssue("postgres://u:p@[::1]:5432/a_load")).toBeNull();
  });

  it("menolak nama aneh, URL rusak, dan skema salah", () => {
    expect(loadDatabaseIssue(url("A_load"))).toMatch(/tidak valid/);
    expect(loadDatabaseIssue(url("a-b_load"))).toMatch(/tidak valid/);
    expect(loadDatabaseIssue(url("a%22;drop_load"))).toMatch(/tidak valid/);
    expect(loadDatabaseIssue("bukan url")).toMatch(/tidak valid/);
    expect(loadDatabaseIssue("mysql://u:p@localhost/a_load")).toMatch(/skema/);
    expect(loadDatabaseIssue("postgres://u:p@localhost:5442/")).toMatch(/kosong/);
  });

  it("assertLoadDatabase melempar dengan pesan jelas dan tidak membocorkan kata sandi", () => {
    expect(() => assertLoadDatabase(url("omvi"))).toThrow(/menolak berjalan.*dilindungi/);
    try {
      assertLoadDatabase("postgres://user:rahasia-banget@localhost:5442/omvi");
    } catch (e) {
      expect((e as Error).message).not.toContain("rahasia-banget");
    }
    expect(assertLoadDatabase(url("abc_load"))).toBe("abc_load");
    expect(parseDatabaseUrl(url("abc_load"))).toEqual({ host: "localhost", name: "abc_load" });
  });
});
