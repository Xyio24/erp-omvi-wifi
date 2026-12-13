import { describe, expect, it } from "vitest";
import {
  addMonths,
  decodePlusCode,
  distanceMeters,
  encodePlusCode,
  formatAssetCode,
  formatDateId,
  formatRupiah,
  fromSheetSerial,
  fullMonthsBetween,
  normalizeGponSn,
  normalizeMsisdn,
  parseCoordinate,
  parseIndonesianDate,
  parseRupiah,
  todayLocal,
  waMeLink,
} from "../src";

describe("tanggal", () => {
  it("serial sheet -> tanggal (TODAY() di sheet = 46370)", () => {
    expect(fromSheetSerial(46370)).toBe("2026-12-14");
    expect(fromSheetSerial(46219.878)).toBe("2026-07-16");
  });
  it("format teks campuran di LOG UANG & STOCK", () => {
    expect(parseIndonesianDate("19/Juli/2026")).toBe("2026-07-19");
    expect(parseIndonesianDate("01/Agustus/2026")).toBe("2026-08-01");
    expect(parseIndonesianDate("11/August/2026")).toBe("2026-08-11");
    expect(parseIndonesianDate("30/7/2026")).toBe("2026-07-30");
    expect(parseIndonesianDate("7/28/2026", "mdy")).toBe("2026-07-28");
    expect(parseIndonesianDate("31/Februari/2026")).toBeNull();
    expect(parseIndonesianDate("kemarin")).toBeNull();
  });
  it("hari ini dihitung di Asia/Jakarta", () => {
    expect(todayLocal(new Date("2026-12-14T18:00:00Z"))).toBe("2026-12-15");
    expect(todayLocal(new Date("2026-12-14T16:59:00Z"))).toBe("2026-12-14");
  });
  it("EDATE & DATEDIF", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(fullMonthsBetween("2026-07-16", "2026-08-15")).toBe(0);
    expect(fullMonthsBetween("2026-07-16", "2026-08-16")).toBe(1);
  });
  it("format tanggal Indonesia untuk pesan WA", () => {
    expect(formatDateId("2026-12-07")).toBe("07 Des 2026");
    expect(formatDateId("2027-01-06", "dd/mmm/yy")).toBe("06/Jan/27");
    expect(formatDateId("2026-08-03", "d/mmm/yyyy")).toBe("3/Agu/2026");
  });
});

describe("uang", () => {
  it("format & parse rupiah", () => {
    expect(formatRupiah(120000)).toBe("Rp 120.000");
    expect(formatRupiah(8005000, false)).toBe("Rp8.005.000");
    expect(parseRupiah("Rp8.005.000")).toBe(8005000);
    expect(parseRupiah("Rp36,400")).toBe(36400);
    expect(parseRupiah("-")).toBeNull();
    expect(parseRupiah(150000)).toBe(150000);
  });
});

describe("nomor WhatsApp", () => {
  it("menormalkan format dari sheet", () => {
    expect(normalizeMsisdn("6.28123456789E11")).toBe("628123456789");
    expect(normalizeMsisdn(6.281298765432e12)).toBe("6281298765432");
    expect(normalizeMsisdn("0812-3456-7890")).toBe("6281234567890");
    expect(normalizeMsisdn("+62 812 3456 7890")).toBe("6281234567890");
    expect(normalizeMsisdn("12345")).toBeNull();
    expect(normalizeMsisdn("")).toBeNull();
  });
  it("link wa.me", () => {
    expect(waMeLink("6281234567890", "Halo & salam")).toBe("https://wa.me/6281234567890?text=Halo%20%26%20salam");
  });
});

describe("aset ONT", () => {
  it("kode aset & SN", () => {
    expect(formatAssetCode("F609V3", 8)).toBe("F609V3-008");
    expect(normalizeGponSn("SN:ZTEGC0E7D839")).toBe("ZTEGC0E7D839");
    expect(normalizeGponSn(" zte gc0e7d839 ")).toBe("ZTEGC0E7D839");
  });
});

describe("koordinat", () => {
  // Semua koordinat di sini sintetis (sekitar Monas, Jakarta), bukan data lapangan.
  it("desimal dengan pemisah campur", () => {
    expect(parseCoordinate("-6.17539200,106.82715300")).toMatchObject({ lat: -6.175392, lng: 106.827153, source: "decimal", inIndonesia: true });
    expect(parseCoordinate("-6.1761234. 106.8279876")).toMatchObject({ lat: -6.1761234, lng: 106.8279876 });
    expect(parseCoordinate("-6.1761234. 106,8279876")).toMatchObject({ lat: -6.1761234, lng: 106.8279876 });
    expect(parseCoordinate("-6.176512, 106.828734")).toMatchObject({ lat: -6.176512, lng: 106.828734 });
    expect(parseCoordinate("106.828734, -6.176512")).toMatchObject({ lat: -6.176512, lng: 106.828734 });
  });

  it("teks tanpa koordinat -> null", () => {
    expect(parseCoordinate("a")).toBeNull();
    expect(parseCoordinate("")).toBeNull();
    expect(parseCoordinate(null)).toBeNull();
  });

  it("vektor uji resmi Open Location Code", () => {
    expect(encodePlusCode({ lat: 20.3700625, lng: 2.7821875 })).toBe("7FG49QCJ+2V");
    expect(encodePlusCode({ lat: 47.0000625, lng: 8.0000625 })).toBe("8FVC2222+22");
    expect(encodePlusCode({ lat: -41.2730625, lng: 174.7859375 })).toBe("4VCPPQGP+Q9");
    const area = decodePlusCode("7FG49QCJ+2V");
    expect(area.latLo).toBeCloseTo(20.37, 9);
    expect(area.lngLo).toBeCloseTo(2.782125, 9);
    expect(area.latSize).toBeCloseTo(0.000125, 12);
    const padded = decodePlusCode("7FG49Q00+");
    expect(padded.lat).toBeCloseTo(20.375, 9);
    expect(padded.lng).toBeCloseTo(2.775, 9);
  });

  it("Plus Code pendek (format Google Maps) dipulihkan dengan titik referensi", () => {
    const reference = { lat: -6.18, lng: 106.83 };
    const p = parseCoordinate("RRFH+9F Gambir, Jakarta Pusat", reference)!;
    expect(p.source).toBe("pluscode");
    expect(distanceMeters(p, { lat: -6.176512, lng: 106.828734 })).toBeLessThan(15);
  });

  it("Plus Code lengkap & pendek menghasilkan titik yang sama", () => {
    const monas = { lat: -6.175392, lng: 106.827153 };
    expect(encodePlusCode(monas)).toBe("6P58RRFG+RV");
    const full = decodePlusCode("6P58RRFG+RV");
    const short = parseCoordinate("RRFG+RV", { lat: -6.18, lng: 106.83 })!;
    expect(full.lat).toBeCloseTo(short.lat, 7);
    expect(full.lng).toBeCloseTo(short.lng, 7);
  });
});
