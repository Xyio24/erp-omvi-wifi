import { describe, expect, it } from "vitest";
import { extractGponSn, scanBackend, supportsBarcodeScan } from "./scan";

describe("SN dari barcode", () => {
  it("mengambil SN murni", () => {
    expect(extractGponSn("ZTEG00000001")).toBe("ZTEG00000001");
    expect(extractGponSn("zteg0000abcd")).toBe("ZTEG0000ABCD");
  });

  it("mengambil SN dari teks label yang berisi hal lain", () => {
    expect(extractGponSn("SN:ZTEG00000002 MAC:00:00:5E:00:53:01")).toBe("ZTEG00000002");
    expect(extractGponSn("S/N ZTEG0000000A;PON")).toBe("ZTEG0000000A");
  });

  it("menolak yang bukan SN GPON", () => {
    expect(extractGponSn("")).toBeNull();
    expect(extractGponSn("1234567890123")).toBeNull();
    expect(extractGponSn("ZTEG0000000")).toBeNull(); // kurang 1 karakter
    expect(extractGponSn("ZTEG000000011")).toBeNull(); // kepanjangan menempel
    expect(extractGponSn("ZTEG0000000G")).toBeNull(); // bukan heksadesimal
  });

  it("deteksi dukungan BarcodeDetector", () => {
    expect(supportsBarcodeScan({})).toBe(false);
    expect(supportsBarcodeScan({ BarcodeDetector: class {} as never })).toBe(true);
  });

  it("pilih cara memindai: BarcodeDetector, dekoder JS (iPhone), atau manual", () => {
    const cam = { navigator: { mediaDevices: { getUserMedia: () => undefined } }, isSecureContext: true };
    expect(scanBackend({ ...cam, BarcodeDetector: class {} as never })).toBe("native");
    expect(scanBackend(cam)).toBe("decoder"); // iOS Safari: tanpa BarcodeDetector, kamera ada
    expect(scanBackend({ ...cam, isSecureContext: false })).toBeNull(); // getUserMedia butuh HTTPS
    expect(scanBackend({ navigator: { mediaDevices: {} } })).toBeNull(); // tanpa kamera
    expect(scanBackend({})).toBeNull();
  });
});
