import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_KINDS,
  ATTACHMENT_OWNER_TYPES,
  ATTACHMENT_OWNERS,
  attachmentFileName,
  attachmentKindLabel,
  canAccessAttachments,
  canDeleteAttachments,
  canViewAttachmentContent,
  detectFileType,
  isAttachmentKindAllowed,
  isAttachmentOwnerType,
  isGoogleDriveUrl,
  isImageMimeType,
  isUploadMimeType,
  restrictedKindRoles,
  safeExternalUrl,
  scaleToFit,
  uploadTypesLabel,
} from "../src";

/** Susun byte dari potongan teks ASCII & angka. */
const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

/** Box ftyp ISO-BMFF dengan major brand & compatible brands. */
const ftyp = (major: string, ...compatible: string[]) => {
  const size = 16 + compatible.length * 4;
  return bytes([0, 0, 0, size], "ftyp", major, [0, 0, 0, 0], ...compatible, [0, 0, 0, 8], "meta");
};

describe("deteksi jenis file dari magic bytes", () => {
  it("mengenali JPEG, PNG, WebP, PDF", () => {
    expect(detectFileType(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], "JFIF"))).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(detectFileType(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d], "IHDR"))).toEqual({ mime: "image/png", ext: "png" });
    expect(detectFileType(bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 "))).toEqual({ mime: "image/webp", ext: "webp" });
    expect(detectFileType(bytes("%PDF-1.7\n%"))).toEqual({ mime: "application/pdf", ext: "pdf" });
  });

  it("mengenali HEIC (iPhone) & HEIF, menolak AVIF", () => {
    expect(detectFileType(ftyp("heic", "mif1", "heic"))).toEqual({ mime: "image/heic", ext: "heic" });
    expect(detectFileType(ftyp("heix", "mif1"))?.mime).toBe("image/heic");
    expect(detectFileType(ftyp("mif1", "mif1", "heic"))?.mime).toBe("image/heic");
    expect(detectFileType(ftyp("mif1", "mif1", "miaf"))).toEqual({ mime: "image/heif", ext: "heif" });
    expect(detectFileType(ftyp("avif", "avif", "mif1", "miaf"))).toBeNull();
    expect(detectFileType(ftyp("mif1", "avif", "mif1"))).toBeNull();
    // video MP4 juga memakai box ftyp
    expect(detectFileType(ftyp("isom", "isom", "mp41"))).toBeNull();
  });

  it("menolak HTML, SVG, GIF, file kosong & potongan", () => {
    expect(detectFileType(bytes("<!DOCTYPE html><html><script>alert(1)</script>"))).toBeNull();
    expect(detectFileType(bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectFileType(bytes('<?xml version="1.0"?><svg/>'))).toBeNull();
    expect(detectFileType(bytes("GIF89a", [1, 0, 1, 0]))).toBeNull();
    expect(detectFileType(bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt "))).toBeNull();
    expect(detectFileType(bytes(" %PDF-1.7"))).toBeNull();
    expect(detectFileType(bytes([0xff, 0xd8]))).toBeNull();
    expect(detectFileType(new Uint8Array())).toBeNull();
  });

  it("daftar jenis yang diterima", () => {
    expect(isUploadMimeType("image/png")).toBe(true);
    expect(isUploadMimeType("image/svg+xml")).toBe(false);
    expect(isUploadMimeType("toString")).toBe(false);
    expect(isImageMimeType("image/heic")).toBe(true);
    expect(isImageMimeType("application/pdf")).toBe(false);
    expect(uploadTypesLabel()).toBe("JPG, PNG, WebP, HEIC, HEIF, atau PDF");
  });
});

describe("perkecil foto sebelum upload", () => {
  it("sisi terpanjang dibatasi, rasio tetap, tidak pernah diperbesar", () => {
    expect(scaleToFit(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(scaleToFit(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(scaleToFit(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(scaleToFit(8000, 2, 1600)).toEqual({ width: 1600, height: 1 });
    expect(() => scaleToFit(0, 10, 1600)).toThrow();
  });
});

describe("aturan lampiran", () => {
  it("jenis pemilik & jenis lampiran dari daftar tetap", () => {
    expect(ATTACHMENT_OWNER_TYPES).toEqual(["customer", "subscription", "rk", "odp", "payment", "work_order", "lead", "cash_transaction", "ticket"]);
    expect(isAttachmentOwnerType("rk")).toBe(true);
    expect(isAttachmentOwnerType("user")).toBe(false);
    expect(isAttachmentOwnerType("__proto__")).toBe(false);
    for (const t of ATTACHMENT_OWNER_TYPES) {
      expect(ATTACHMENT_OWNERS[t].roles.length).toBeGreaterThan(0);
      for (const k of ATTACHMENT_OWNERS[t].kinds) expect(Object.hasOwn(ATTACHMENT_KINDS, k)).toBe(true);
    }
  });

  it("foto RK/ODP hasil migrasi sheet termasuk jenis yang sah", () => {
    for (const kind of ["wo_location", "install_inside", "install_far"]) {
      expect(isAttachmentKindAllowed("rk", kind)).toBe(true);
      expect(isAttachmentKindAllowed("odp", kind)).toBe(true);
    }
    expect(isAttachmentKindAllowed("rk", "transfer_proof")).toBe(false);
    expect(isAttachmentKindAllowed("payment", "transfer_proof")).toBe(true);
    expect(isAttachmentKindAllowed("lead", "ktp")).toBe(true);
    expect(attachmentKindLabel("install_far")).toBe("Tampak jauh");
    expect(attachmentKindLabel("jenis_lama")).toBe("jenis_lama");
  });

  it("foto layanan hasil migrasi pelanggan: jenis sah dengan label Indonesia", () => {
    for (const kind of ["ont", "power_reading", "cable_route", "speedtest"]) {
      expect(isAttachmentKindAllowed("subscription", kind)).toBe(true);
    }
    expect(isAttachmentKindAllowed("subscription", "ktp")).toBe(false);
    expect(attachmentKindLabel("cable_route")).toBe("Jalur kabel");
    expect(attachmentKindLabel("speedtest")).toBe("Speedtest");
    // Sama dengan lampiran pelanggan: admin, kasir, teknisi, noc
    expect(canAccessAttachments(["kasir"], "subscription")).toBe(true);
    expect(canAccessAttachments(["noc"], "subscription")).toBe(true);
    expect(canAccessAttachments(["sales"], "subscription")).toBe(false);
  });

  it("role per jenis pemilik; owner & super admin selalu boleh", () => {
    expect(canAccessAttachments(["teknisi"], "rk")).toBe(true);
    expect(canAccessAttachments(["noc"], "odp")).toBe(true);
    expect(canAccessAttachments(["sales"], "rk")).toBe(false);
    expect(canAccessAttachments(["kasir"], "rk")).toBe(false);
    expect(canAccessAttachments(["kasir"], "payment")).toBe(true);
    expect(canAccessAttachments(["teknisi"], "payment")).toBe(false);
    expect(canAccessAttachments(["sales"], "lead")).toBe(true);
    expect(canAccessAttachments(["teknisi"], "work_order")).toBe(true);
    // Keputusan owner #50: NOC melihat/mengunggah foto WO, kasir dan sales tidak; hapus tetap admin
    expect(canAccessAttachments(["noc"], "work_order")).toBe(true);
    expect(canAccessAttachments(["kasir"], "work_order")).toBe(false);
    expect(canAccessAttachments(["sales"], "work_order")).toBe(false);
    expect(canAccessAttachments(["kasir", "teknisi"], "customer")).toBe(true);
    expect(canAccessAttachments(["owner"], "payment")).toBe(true);
    expect(canAccessAttachments(["super_admin"], "lead")).toBe(true);
    expect(canAccessAttachments([], "rk")).toBe(false);

    expect(canDeleteAttachments(["admin"])).toBe(true);
    expect(canDeleteAttachments(["owner"])).toBe(true);
    expect(canDeleteAttachments(["teknisi", "noc"])).toBe(false);
  });

  it("isi foto KTP hanya untuk admin & kasir, walau role lain boleh mengunggah", () => {
    expect(canAccessAttachments(["teknisi"], "customer")).toBe(true);
    expect(canViewAttachmentContent(["teknisi"], "customer", "ktp")).toBe(false);
    expect(canViewAttachmentContent(["noc"], "customer", "ktp")).toBe(false);
    expect(canViewAttachmentContent(["sales"], "customer", "ktp")).toBe(false);
    expect(canViewAttachmentContent(["kasir"], "customer", "ktp")).toBe(true);
    expect(canViewAttachmentContent(["sales"], "lead", "ktp")).toBe(false);
    expect(canViewAttachmentContent(["admin"], "customer", "ktp")).toBe(true);
    expect(canViewAttachmentContent(["super_admin"], "lead", "ktp")).toBe(true);
    // jenis lain cukup akses ke pemiliknya
    expect(canViewAttachmentContent(["teknisi"], "customer", "house")).toBe(true);
    expect(canViewAttachmentContent(["sales"], "rk", "install_inside")).toBe(false);
    expect(restrictedKindRoles("ktp")).toEqual(["admin", "kasir"]);
    expect(restrictedKindRoles("house")).toBeUndefined();
  });

  it("nama file unduhan aman dan tidak memakai nama dari klien", () => {
    const id = "1a2b3c4d-1111-4222-8333-444455556666";
    expect(attachmentFileName({ id, ownerType: "odp", kind: "install_inside", mimeType: "image/jpeg" })).toBe("odp-install-inside-1a2b3c4d.jpg");
    expect(attachmentFileName({ id, ownerType: "payment", kind: "transfer_proof", mimeType: "application/pdf" })).toBe(
      "payment-transfer-proof-1a2b3c4d.pdf",
    );
    const nasty = attachmentFileName({ id: '../"x', ownerType: "rk", kind: '"; filename=evil.html\r\n', mimeType: "text/html" });
    expect(nasty).toMatch(/^[a-z0-9.-]+$/);
    expect(nasty.endsWith(".bin")).toBe(true);
  });

  it("link eksternal hanya http/https; label Google Drive", () => {
    expect(safeExternalUrl("https://drive.google.com/open?id=abc123")).toBe("https://drive.google.com/open?id=abc123");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<b>x</b>")).toBeNull();
    expect(safeExternalUrl("bukan url")).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(isGoogleDriveUrl("https://drive.google.com/file/d/abc123/view")).toBe(true);
    expect(isGoogleDriveUrl("https://docs.google.com/uc?id=abc123")).toBe(true);
    expect(isGoogleDriveUrl("https://drive.google.com.contoh.test/x")).toBe(false);
    expect(isGoogleDriveUrl("https://contoh.test/foto.jpg")).toBe(false);
  });
});
