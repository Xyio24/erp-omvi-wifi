import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");

describe("peta dan topologi di layar sentuh", () => {
  it("pemberitahuan di atas peta tidak menutup tombol zoom (kolom kanan) di HP", () => {
    const map = read("routes/map.tsx");
    const line = map.split("\n").find((l) => l.includes("Pemberitahuan") === false && l.includes("top-[7.75rem]"));
    expect(line).toBeDefined();
    expect(line).toContain("right-16");
    expect(line).not.toContain("inset-x-3");
  });

  it.each(["routes/topology/location-input.tsx", "routes/topology/node-detail.tsx"])(
    "tautan Google Maps di %s mencapai 44px di pointer kasar",
    (file) => {
      const src = read(file);
      const link = src.split("<a").find((chunk) => chunk.includes("googleMapsLink("));
      expect(link).toBeDefined();
      expect(link).toContain("pointer-coarse:min-h-11");
    },
  );
});
