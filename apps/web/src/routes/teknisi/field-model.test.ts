import { describe, expect, it } from "vitest";
import { cameraErrorText, photoUploadKind, ScannerError, sendBlockReason } from "./field-model";

describe("photoUploadKind", () => {
  it("foto server tidak berpita", () => {
    expect(photoUploadKind({ local: false, queued: undefined, hasPreview: true })).toBeNull();
  });
  it("foto lokal di antrean: menunggu atau gagal", () => {
    expect(photoUploadKind({ local: true, queued: { status: "pending" }, hasPreview: true })).toBe("pending");
    expect(photoUploadKind({ local: true, queued: { status: "conflict" }, hasPreview: true })).toBe("failed");
    expect(photoUploadKind({ local: true, queued: { status: "failed" }, hasPreview: false })).toBe("failed");
  });
  it("foto lokal di luar antrean: terkirim bila pratinjau ada, hilang bila tidak", () => {
    expect(photoUploadKind({ local: true, queued: undefined, hasPreview: true })).toBe("sent");
    expect(photoUploadKind({ local: true, queued: undefined, hasPreview: false })).toBe("missing");
  });
});

describe("cameraErrorText", () => {
  const named = (name: string) => Object.assign(new Error("english text"), { name });
  it("menerjemahkan galat getUserMedia", () => {
    expect(cameraErrorText(named("NotAllowedError"))).toBe("Izin kamera ditolak");
    expect(cameraErrorText(named("NotFoundError"))).toBe("Kamera tidak ditemukan");
    expect(cameraErrorText(named("NotReadableError"))).toBe("Kamera sedang dipakai aplikasi lain");
    expect(cameraErrorText(named("NotSupportedError"))).toBe("Kamera tidak didukung di perangkat ini");
  });
  it("pesan buatan sendiri dipakai apa adanya; galat lain tidak membocorkan teks Inggris", () => {
    expect(cameraErrorText(new ScannerError("Pemindai tidak didukung browser ini"))).toBe("Pemindai tidak didukung browser ini");
    expect(cameraErrorText(new TypeError("Failed to fetch dynamically imported module"))).toBe("Kamera tidak bisa dibuka");
    expect(cameraErrorText("x")).toBe("Kamera tidak bisa dibuka");
  });
});

describe("sendBlockReason", () => {
  const ok = { blocked: false, needsStart: false, issueCount: 0, missingCount: 0 };
  it("null bila boleh kirim", () => expect(sendBlockReason(ok)).toBeNull());
  it("urutan: diblokir, belum mulai, isian salah, isian kosong", () => {
    expect(sendBlockReason({ blocked: true, needsStart: true, issueCount: 2, missingCount: 3 })).toBe("Work order ini tidak bisa dikirim saat ini.");
    expect(sendBlockReason({ ...ok, needsStart: true, issueCount: 2 })).toBe("Mulai kerjakan dulu.");
    expect(sendBlockReason({ ...ok, issueCount: 1, missingCount: 3 })).toBe("Perbaiki isian yang salah.");
    expect(sendBlockReason({ ...ok, missingCount: 3 })).toBe("3 isian wajib belum terisi.");
  });
});
