import { describe, expect, it } from "vitest";
import { DO, DONT, IAC, SB, SE, TelnetNegotiator, WILL, WONT, encodeTelnetText } from "../src/client/telnet-protocol";

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (u: Uint8Array) => new TextDecoder().decode(u);
const ECHO = 1;
const SGA = 3;
const NAWS = 31;
const TTYPE = 24;

describe("TelnetNegotiator", () => {
  it("menerima WILL ECHO/SGA (DO), menolak opsi lain (DONT/WONT)", () => {
    const n = new TelnetNegotiator();
    const r = n.feed(bytes(IAC, WILL, ECHO, IAC, WILL, SGA, IAC, DO, NAWS, IAC, WILL, 99, ...new TextEncoder().encode("Username:")));
    expect(text(r.data)).toBe("Username:");
    expect([...r.replies]).toEqual([IAC, DO, ECHO, IAC, DO, SGA, IAC, WONT, NAWS, IAC, DONT, 99]);
  });

  it("DO SGA dijawab WILL; opsi yang sudah aktif tidak dijawab ulang", () => {
    const n = new TelnetNegotiator();
    expect([...n.feed(bytes(IAC, DO, SGA)).replies]).toEqual([IAC, WILL, SGA]);
    expect([...n.feed(bytes(IAC, DO, SGA)).replies]).toEqual([]);
    expect([...n.feed(bytes(IAC, WILL, ECHO)).replies]).toEqual([IAC, DO, ECHO]);
    expect([...n.feed(bytes(IAC, WILL, ECHO)).replies]).toEqual([]);
    expect([...n.feed(bytes(IAC, WONT, ECHO)).replies]).toEqual([IAC, DONT, ECHO]);
    expect([...n.feed(bytes(IAC, DONT, SGA)).replies]).toEqual([IAC, WONT, SGA]);
  });

  it("urutan IAC yang terpotong di batas paket tetap benar", () => {
    const n = new TelnetNegotiator();
    const a = n.feed(bytes(65, IAC));
    const b = n.feed(bytes(WILL));
    const c = n.feed(bytes(ECHO, 66));
    expect(text(a.data) + text(b.data) + text(c.data)).toBe("AB");
    expect([...c.replies]).toEqual([IAC, DO, ECHO]);
  });

  it("subnegosiasi dibuang, IAC IAC menjadi byte 0xFF, perintah lain diabaikan", () => {
    const n = new TelnetNegotiator();
    const r = n.feed(bytes(IAC, SB, TTYPE, 1, IAC, SE, 65, IAC, IAC, 66, IAC, 241, 67));
    expect([...r.data]).toEqual([65, 255, 66, 67]);
    expect([...r.replies]).toEqual([]);
  });

  it("balasan dibatasi supaya server nakal tidak memicu loop negosiasi", () => {
    const n = new TelnetNegotiator();
    const flood = Array.from({ length: 50 }, () => [IAC, DO, NAWS]).flat();
    expect(n.feed(Uint8Array.from(flood)).replies.length).toBe(3 * 3);
  });

  it("encodeTelnetText: teks dikirim sebagai UTF-8 tanpa byte IAC tunggal", () => {
    expect([...encodeTelnetText("ab\n")]).toEqual([97, 98, 10]);
    // U+00FF di UTF-8 = C3 BF: tidak pernah ada byte 0xFF yang bisa dibaca server sebagai IAC.
    const encoded = [...encodeTelnetText("ÿ")];
    expect(encoded).toEqual([0xc3, 0xbf]);
    expect(encoded).not.toContain(IAC);
  });
});
