import { describe, expect, it } from "vitest";
import { accuracyLevel, accuracyText, bestReading, isGoodEnough } from "./gps";

describe("GPS", () => {
  it("tingkat akurasi", () => {
    expect(accuracyLevel(5)).toBe("good");
    expect(accuracyLevel(15)).toBe("good");
    expect(accuracyLevel(16)).toBe("fair");
    expect(accuracyLevel(50)).toBe("fair");
    expect(accuracyLevel(51)).toBe("poor");
  });

  it("teks akurasi dibulatkan", () => {
    expect(accuracyText(12.4)).toBe("±12 m · Akurat");
    expect(accuracyText(80)).toBe("±80 m · Kurang akurat");
  });

  it("memilih pembacaan dengan akurasi terbaik", () => {
    const a = { lat: -6.17, lng: 106.82, accuracy: 40 };
    const b = { lat: -6.171, lng: 106.821, accuracy: 9 };
    expect(bestReading([a, b])).toBe(b);
    expect(bestReading([])).toBeNull();
    expect(isGoodEnough(b)).toBe(true);
    expect(isGoodEnough(a)).toBe(false);
  });
});
