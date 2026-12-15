import { describe, expect, it } from "vitest";
import {
  canUseInbox,
  classifyPhoneMatch,
  DEFAULT_INBOX_SETTINGS,
  decideAutoReply,
  describeOfficeHours,
  detectInboxIntent,
  firstWord,
  inboxPreview,
  inboxRetentionCutoff,
  isWithinOfficeHours,
  ticketDraftFromMessage,
  type AutoReplyContext,
} from "../src/inbox";

const kw = DEFAULT_INBOX_SETTINGS.keywords;
const hours = { enabled: true, days: [1, 2, 3, 4, 5, 6], start: "08:00", end: "17:00" };

describe("kata kunci", () => {
  it("memakai kata pertama tanpa membedakan huruf dan tanda baca", () => {
    expect(firstWord("  Tagihan!! saya")).toBe("tagihan");
    expect(detectInboxIntent("TAGIHAN", kw)).toBe("bill");
    expect(detectInboxIntent("cek tagihan saya", kw)).toBe("bill");
    expect(detectInboxIntent("Gangguan, internet mati", kw)).toBe("ticket");
    expect(detectInboxIntent("menu", kw)).toBe("menu");
  });
  it("obrolan biasa tidak memicu kata kunci", () => {
    expect(detectInboxIntent("kapan tagihan saya jatuh tempo", kw)).toBeNull();
    expect(detectInboxIntent("", kw)).toBeNull();
    expect(detectInboxIntent("😀", kw)).toBeNull();
  });
});

describe("jam kerja", () => {
  it("memakai zona Asia/Jakarta", () => {
    // Senin 2026-12-14 02:00 UTC = 09:00 WIB
    expect(isWithinOfficeHours(new Date("2026-12-14T02:00:00Z"), hours)).toBe(true);
    // Senin 11:00 UTC = 18:00 WIB (selesai eksklusif)
    expect(isWithinOfficeHours(new Date("2026-12-14T10:00:00Z"), hours)).toBe(false);
    // Minggu 2026-12-13 03:00 UTC = 10:00 WIB, hari libur
    expect(isWithinOfficeHours(new Date("2026-12-13T03:00:00Z"), hours)).toBe(false);
    expect(isWithinOfficeHours(new Date("2026-12-13T03:00:00Z"), { ...hours, enabled: false })).toBe(true);
  });
  it("menggambarkan jam kerja", () => {
    expect(describeOfficeHours(hours)).toBe("Senin–Sabtu 08:00–17:00 WIB");
    expect(describeOfficeHours({ ...hours, enabled: false })).toBe("setiap hari, 24 jam");
  });
});

describe("pencocokan nomor", () => {
  const cs = [
    { id: "a", phone: "0812-0000-0001" },
    { id: "b", phone: "+62 812 0000 0002" },
    { id: "c", phone: "081200000002" },
    { id: "d", phone: null },
  ];
  it("single / ambiguous / none", () => {
    expect(classifyPhoneMatch("6281200000001", cs)).toMatchObject({ state: "single", customerId: "a" });
    expect(classifyPhoneMatch("6281200000002", cs)).toMatchObject({ state: "ambiguous", customerId: null, customerIds: ["b", "c"] });
    expect(classifyPhoneMatch("6281200000009", cs)).toMatchObject({ state: "none", customerId: null });
  });
});

describe("keputusan balasan otomatis", () => {
  const base: AutoReplyContext = {
    settings: { ...DEFAULT_INBOX_SETTINGS, autoReply: true, officeHours: hours },
    intent: null,
    match: "single",
    now: new Date("2026-12-14T02:00:00Z"),
    autoRepliesLastHour: 0,
    humanActive: false,
  };
  it("mati secara bawaan", () => {
    expect(decideAutoReply({ ...base, settings: DEFAULT_INBOX_SETTINGS, intent: "bill" })).toBe("none");
  });
  it("tagihan dan gangguan hanya untuk satu pelanggan yang cocok", () => {
    expect(decideAutoReply({ ...base, intent: "bill" })).toBe("bill");
    expect(decideAutoReply({ ...base, intent: "ticket" })).toBe("ticket");
    for (const match of ["none", "ambiguous"] as const) {
      expect(decideAutoReply({ ...base, intent: "bill", match })).toBe("unknown_sender");
      expect(decideAutoReply({ ...base, intent: "ticket", match })).toBe("unknown_sender");
    }
  });
  it("menu, pesan tak dikenal, dan di luar jam kerja", () => {
    expect(decideAutoReply({ ...base, intent: "menu" })).toBe("menu");
    expect(decideAutoReply({ ...base })).toBe("menu");
    expect(decideAutoReply({ ...base, now: new Date("2026-12-13T03:00:00Z") })).toBe("outside_hours");
    expect(decideAutoReply({ ...base, humanActive: true })).toBe("none");
  });
  it("batas per pengirim per jam", () => {
    expect(decideAutoReply({ ...base, intent: "menu", autoRepliesLastHour: 5 })).toBe("rate_limited");
    expect(decideAutoReply({ ...base, intent: "menu", autoRepliesLastHour: 4 })).toBe("menu");
  });
});

describe("lain-lain", () => {
  it("hak akses", () => {
    for (const r of ["owner", "super_admin", "admin", "kasir", "noc"]) expect(canUseInbox([r])).toBe(true);
    for (const r of ["teknisi", "sales"]) expect(canUseInbox([r])).toBe(false);
  });
  it("batas retensi", () => {
    expect(inboxRetentionCutoff(new Date("2026-12-15T00:00:00Z"), 12).toISOString()).toBe("2025-12-15T00:00:00.000Z");
  });
  it("pratinjau & draf tiket", () => {
    expect(inboxPreview("  halo\n\n dunia ", null)).toBe("halo dunia");
    expect(inboxPreview("", "image/jpeg")).toBe("[Lampiran: image/jpeg]");
    expect(ticketDraftFromMessage("x".repeat(200)).subject.length).toBe(80);
    expect(ticketDraftFromMessage("").subject).toBe("Pesan WhatsApp dari pelanggan");
  });
});
