import { describe, expect, it } from "vitest";
import { envLabel, titleWithLabel } from "./env-banner";

describe("penanda lingkungan staging", () => {
  it("tanpa VITE_ENV_LABEL tidak ada label (build produksi)", () => {
    expect(envLabel(undefined)).toBeNull();
    expect(envLabel("  ")).toBeNull();
    expect(envLabel("Staging QA")).toBe("Staging QA");
  });

  it("awalan judul tab dipasang sekali saja", () => {
    expect(titleWithLabel("Pelanggan", "Staging QA")).toBe("[Staging QA] Pelanggan");
    expect(titleWithLabel("[Staging QA] Pelanggan", "Staging QA")).toBe("[Staging QA] Pelanggan");
  });
});
