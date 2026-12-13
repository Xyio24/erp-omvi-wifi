import { describe, expect, it } from "vitest";
import { extractSentMessageId, parseWahaAck, parseWahaWebhook, signWahaWebhook, verifyWahaWebhook, wahaMessageKey } from "../src";

const KEY = "kunci-hmac-uji";
const BODY = JSON.stringify({ event: "message.ack", session: "default", payload: { id: "true_6281200000001@c.us_3EB0AA", ack: 3 } });

describe("verifikasi HMAC webhook", () => {
  it("tanda tangan benar diterima (hex huruf besar/kecil)", () => {
    const sig = signWahaWebhook(BODY, KEY);
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyWahaWebhook(BODY, sig, KEY)).toBe(true);
    expect(verifyWahaWebhook(Buffer.from(BODY), sig.toUpperCase(), KEY, "sha512")).toBe(true);
  });

  it("kunci salah, badan diubah, header/kunci kosong, algoritma lain -> ditolak", () => {
    const sig = signWahaWebhook(BODY, KEY);
    expect(verifyWahaWebhook(BODY, signWahaWebhook(BODY, "kunci-lain"), KEY)).toBe(false);
    expect(verifyWahaWebhook(BODY.replace('"ack":3', '"ack":4'), sig, KEY)).toBe(false);
    expect(verifyWahaWebhook(BODY, undefined, KEY)).toBe(false);
    expect(verifyWahaWebhook(BODY, "", KEY)).toBe(false);
    expect(verifyWahaWebhook(BODY, sig, "")).toBe(false);
    expect(verifyWahaWebhook(BODY, sig, undefined)).toBe(false);
    expect(verifyWahaWebhook(BODY, sig, KEY, "sha256")).toBe(false);
    expect(verifyWahaWebhook(BODY, "zz".repeat(64), KEY)).toBe(false);
    expect(verifyWahaWebhook(BODY, sig.slice(0, 64), KEY)).toBe(false);
  });
});

describe("ID & ack pesan", () => {
  it("kunci pesan sama untuk format ID yang berbeda", () => {
    expect(wahaMessageKey("true_6281200000001@c.us_3EB0ABC")).toBe("3EB0ABC");
    expect(wahaMessageKey("false_120363000000000001@g.us_3EB0ABC_6281200000001@c.us")).toBe("3EB0ABC");
    expect(wahaMessageKey("true_111111111111111@lid_4CC5EDD6")).toBe("4CC5EDD6");
    expect(wahaMessageKey(" 3EB0ABC ")).toBe("3EB0ABC");
  });

  it("ID dari respons sendText berbagai engine", () => {
    expect(extractSentMessageId({ id: "true_6281200000001@c.us_A1" })).toBe("true_6281200000001@c.us_A1");
    expect(extractSentMessageId({ id: { _serialized: "true_6281200000001@c.us_A2", fromMe: true } })).toBe("true_6281200000001@c.us_A2");
    expect(extractSentMessageId({ key: { remoteJid: "6281200000001@s.whatsapp.net", fromMe: true, id: "A3" } })).toBe("A3");
    expect(extractSentMessageId({ ID: "A4" })).toBe("A4");
    expect(extractSentMessageId(null)).toBeNull();
    expect(extractSentMessageId({})).toBeNull();
  });

  it("event & ack", () => {
    const evt = parseWahaWebhook(JSON.parse(BODY));
    expect(evt).toMatchObject({ event: "message.ack", session: "default" });
    expect(parseWahaAck(evt!.payload)).toEqual({ messageId: "true_6281200000001@c.us_3EB0AA", messageKey: "3EB0AA", ack: 3 });
    expect(parseWahaAck({ id: "true_x@c.us_B", ackName: "device" })).toMatchObject({ messageKey: "B", ack: 2 });
    expect(parseWahaAck({ id: "true_x@c.us_B", ack: -1 })).toMatchObject({ ack: -1 });
    expect(parseWahaAck({ id: "true_x@c.us_B", ack: 9 })).toBeNull();
    expect(parseWahaAck({ ack: 3 })).toBeNull();
    expect(parseWahaWebhook([])).toBeNull();
    expect(parseWahaWebhook({ payload: {} })).toBeNull();
  });
});
