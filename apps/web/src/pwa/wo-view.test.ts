import { describe, expect, it } from "vitest";
import { conflictExplanation, payloadSummary, revisionNote, workBlockedReason } from "./wo-view";

describe("catatan revisi", () => {
  const returned = { fromStatus: "submitted", toStatus: "in_progress", note: "Dikembalikan untuk revisi: Foto rumah buram" };
  it("muncul saat WO dikembalikan dan kejadian terakhir adalah pengembalian", () => {
    expect(revisionNote("in_progress", [{ fromStatus: "assigned", toStatus: "in_progress", note: null }, returned])).toBe("Foto rumah buram");
  });
  it("tidak muncul bila status bukan dikerjakan atau sudah ada kejadian lain sesudahnya", () => {
    expect(revisionNote("submitted", [returned])).toBeNull();
    expect(revisionNote("in_progress", [returned, { fromStatus: "in_progress", toStatus: "in_progress", note: "Teknisi: Budi" }])).toBeNull();
    expect(revisionNote("in_progress", [])).toBeNull();
  });
});

describe("penjelasan status", () => {
  it("WO yang tidak bisa dikerjakan dijelaskan", () => {
    expect(workBlockedReason("cancelled")).toMatch(/dibatalkan.*draf/i);
    expect(workBlockedReason("submitted")).toMatch(/menunggu validasi/i);
    expect(workBlockedReason("validated")).toMatch(/divalidasi/i);
    expect(workBlockedReason("in_progress")).toBeNull();
    expect(workBlockedReason("assigned")).toBeNull();
  });

  it("penjelasan item antrean bentrok vs ditolak", () => {
    expect(conflictExplanation("submit", "conflict", "WO dibatalkan")).toMatch(/draf tetap aman/i);
    expect(conflictExplanation("submit", "conflict", "WO dibatalkan")).toMatch(/WO dibatalkan/);
    expect(conflictExplanation("save", "failed", "Data belum lengkap")).toMatch(/ditolak server/i);
  });

  it("ringkasan data awal per jenis, isian kosong dilewati", () => {
    expect(payloadSummary("gangguan", { complaint: "Internet mati", sourceRef: "" })).toEqual([{ label: "Keluhan", value: "Internet mati" }]);
    expect(payloadSummary("build_rk", { rkNo: 2, placement: "Tiang A", distanceM: 0 })).toEqual([
      { label: "Nomor RK", value: "2" },
      { label: "Penempatan", value: "Tiang A" },
      { label: "Jarak rencana (m)", value: "0" },
    ]);
    expect(payloadSummary("tidak-dikenal", { a: 1 })).toEqual([]);
  });
});
