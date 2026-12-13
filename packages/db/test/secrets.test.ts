/** Enkripsi kredensial bersama (API & skrip migrasi). Murni, tanpa database. */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox, isSet } from "../src/index";

const key = () => randomBytes(32).toString("base64");

describe("createSecretBox (AES-256-GCM)", () => {
  it("enkripsi lalu dekripsi kembali ke teks asli; ciphertext selalu berbeda (IV acak)", () => {
    const box = createSecretBox(key());
    const a = box.encrypt("rahasia-uji");
    const b = box.encrypt("rahasia-uji");
    expect(a).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]*$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("rahasia-uji");
    expect(box.decrypt(a)).toBe("rahasia-uji");
    expect(box.decrypt(box.encrypt(""))).toBe("");
  });

  it("kunci selain 32 byte ditolak", () => {
    expect(() => createSecretBox(randomBytes(16).toString("base64"))).toThrow(/32 byte/);
  });

  it("kunci lain atau data yang diubah tidak bisa didekripsi", () => {
    const box = createSecretBox(key());
    const boxed = box.encrypt("rahasia-uji");
    expect(() => createSecretBox(key()).decrypt(boxed)).toThrow();
    const [v, iv, tag, ct] = boxed.split(":");
    const tampered = `${ct!.startsWith("A") ? "B" : "A"}${ct!.slice(1)}`;
    expect(() => box.decrypt([v, iv, tag, tampered].join(":"))).toThrow();
    expect(() => box.decrypt("bukan-format")).toThrow(/Format/);
  });

  it("isSet hanya true untuk string berisi", () => {
    expect(isSet("v1:x")).toBe(true);
    expect(isSet("")).toBe(false);
    expect(isSet(null)).toBe(false);
    expect(isSet(undefined)).toBe(false);
  });
});
