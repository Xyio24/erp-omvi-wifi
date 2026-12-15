import { describe, expect, it } from "vitest";
import { parseWahaIncomingMessage, wahaChatKind } from "../src/inbound";

const base = { id: "false_6281200000001@c.us_3EB0AAA", from: "6281200000001@c.us", fromMe: false, body: "TAGIHAN", hasMedia: false, timestamp: 1_765_000_000 };

describe("parseWahaIncomingMessage", () => {
  it("chat pribadi", () => {
    const m = parseWahaIncomingMessage({ ...base, _data: { notifyName: "Pelanggan Contoh" } })!;
    expect(m).toMatchObject({ kind: "private", senderPhone: "6281200000001", fromMe: false, body: "TAGIHAN", pushName: "Pelanggan Contoh", key: "3EB0AAA" });
    expect(m.sentAt?.getTime()).toBe(1_765_000_000_000);
  });
  it("grup, status, channel dikenali", () => {
    expect(wahaChatKind("1203630@g.us")).toBe("group");
    expect(wahaChatKind("status@broadcast")).toBe("status");
    expect(wahaChatKind("123@newsletter")).toBe("channel");
    expect(parseWahaIncomingMessage({ ...base, from: "1203630@g.us" })!.senderPhone).toBeNull();
  });
  it("hanya metadata media", () => {
    const m = parseWahaIncomingMessage({ ...base, body: "", hasMedia: true, media: { mimetype: "image/jpeg", filename: "a.jpg", size: 123, url: "http://x/y", data: "AAAA" } })!;
    expect(m.media).toEqual({ mimetype: "image/jpeg", filename: "a.jpg", size: 123 });
    expect(JSON.stringify(m)).not.toContain("AAAA");
  });
  it("JID @lid tanpa nomor asli", () => {
    expect(parseWahaIncomingMessage({ ...base, from: "9999@lid" })!.senderPhone).toBeNull();
    expect(parseWahaIncomingMessage({ ...base, from: "9999@lid", _data: { key: { remoteJidAlt: "6281200000003@s.whatsapp.net" } } })!.senderPhone).toBe("6281200000003");
  });
  it("payload tidak valid", () => {
    expect(parseWahaIncomingMessage(null)).toBeNull();
    expect(parseWahaIncomingMessage({ body: "x" })).toBeNull();
    expect(parseWahaIncomingMessage({ ...base, id: "x".repeat(400) })).toBeNull();
  });
});
