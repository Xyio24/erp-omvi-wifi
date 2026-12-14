import { describe, expect, it } from "vitest";
import {
  initialOutboxState,
  nextAck,
  OUTBOX_STATUS_LABELS,
  OUTBOX_STATUSES,
  outboxActionAllowed,
  outboxActionStatuses,
} from "../src";

describe("status awal pesan baru", () => {
  it("manual selalu menunggu kirim manual", () => {
    expect(initialOutboxState({ mode: "manual", autoEnabled: false, wahaConfigured: false })).toEqual({
      channel: "manual",
      status: "manual_pending",
      holdReason: null,
    });
  });

  it("otomatis: antre bila kirim otomatis aktif & WAHA dikonfigurasi", () => {
    expect(initialOutboxState({ mode: "auto", autoEnabled: true, wahaConfigured: true })).toEqual({
      channel: "waha",
      status: "queued",
      holdReason: null,
    });
  });

  it("otomatis: langsung ditahan dengan alasan yang jelas", () => {
    expect(initialOutboxState({ mode: "auto", autoEnabled: false, wahaConfigured: true })).toEqual({
      channel: "waha",
      status: "held",
      holdReason: "Kirim otomatis dimatikan di Pengaturan › WhatsApp",
    });
    const noWaha = initialOutboxState({ mode: "auto", autoEnabled: true, wahaConfigured: false, wahaProblem: "WAHA_URL belum diisi" });
    expect(noWaha).toMatchObject({ status: "held", holdReason: "WAHA belum dikonfigurasi: WAHA_URL belum diisi" });
  });
});

describe("aksi pada pesan", () => {
  it("coba ulang hanya untuk pesan WAHA yang gagal / dibatalkan", () => {
    expect(outboxActionAllowed("retry", { status: "failed", channel: "waha" })).toBe(true);
    expect(outboxActionAllowed("retry", { status: "cancelled", channel: "waha" })).toBe(true);
    expect(outboxActionAllowed("retry", { status: "failed", channel: "manual" })).toBe(false);
    expect(outboxActionAllowed("retry", { status: "sent", channel: "waha" })).toBe(false);
    expect(outboxActionAllowed("retry", { status: "sending", channel: "waha" })).toBe(false);
  });

  it("pesan yang sedang dikirim atau sudah terkirim tidak bisa dibatalkan / ditandai", () => {
    for (const status of ["sending", "sent", "manual_done", "cancelled"] as const) {
      expect(outboxActionAllowed("cancel", { status, channel: "waha" })).toBe(false);
      expect(outboxActionAllowed("markSent", { status, channel: "manual" })).toBe(false);
    }
    expect(outboxActionAllowed("cancel", { status: "held", channel: "waha" })).toBe(true);
    expect(outboxActionAllowed("markSent", { status: "manual_pending", channel: "manual" })).toBe(true);
    expect(outboxActionAllowed("markSent", { status: "failed", channel: "waha" })).toBe(true);
  });

  it("daftar status asal per aksi", () => {
    expect(outboxActionStatuses("retry")).toEqual(["failed", "cancelled"]);
    expect(outboxActionStatuses("cancel")).toEqual(["queued", "held", "failed", "manual_pending"]);
    expect(outboxActionStatuses("markSent")).not.toContain("sending");
  });

  it("setiap status punya label", () => {
    for (const s of OUTBOX_STATUSES) expect(OUTBOX_STATUS_LABELS[s]).toBeTruthy();
  });
});

describe("ack webhook", () => {
  it("ack hanya naik walau event datang tidak berurutan", () => {
    expect(nextAck(null, 1)).toBe(1);
    expect(nextAck(1, 3)).toBe(3);
    expect(nextAck(3, 2)).toBe(3);
  });

  it("ack gagal hanya berlaku sebelum pesan diterima", () => {
    expect(nextAck(1, -1)).toBe(-1);
    expect(nextAck(2, -1)).toBe(2);
    expect(nextAck(-1, 1)).toBe(-1);
    expect(nextAck(-1, 3)).toBe(3);
  });
});
