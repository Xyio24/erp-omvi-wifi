import { describe, expect, it } from "vitest";
import { parseNumberInput, toggleSign } from "./number-input";

describe("isian angka HP", () => {
  it("membalik tanda", () => {
    expect(toggleSign("")).toBe("-");
    expect(toggleSign("20.5")).toBe("-20.5");
    expect(toggleSign("-20.5")).toBe("20.5");
    expect(toggleSign("+3")).toBe("-3");
  });
  it("membaca angka dengan koma desimal; kosong -> null; sampah -> NaN", () => {
    expect(parseNumberInput("-20,5")).toBe(-20.5);
    expect(parseNumberInput(" 12 ")).toBe(12);
    expect(parseNumberInput("")).toBeNull();
    expect(parseNumberInput("-")).toBeNaN();
    expect(parseNumberInput("1,2,3")).toBeNaN();
    expect(parseNumberInput("abc")).toBeNaN();
  });
});
