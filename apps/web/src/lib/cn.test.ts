import { describe, expect, it } from "vitest";
import { cn } from "./cn";

describe("cn mengenal token kustom (extendTailwindMerge)", () => {
  it("text-display adalah ukuran huruf: warna teks tidak ikut terhapus", () => {
    expect(cn("text-ink", "text-display")).toBe("text-ink text-display");
    expect(cn("text-headline", "text-primary-ink")).toBe("text-headline text-primary-ink");
  });

  it("ukuran huruf kustom menimpa ukuran bawaan dan sebaliknya", () => {
    expect(cn("text-sm", "text-display")).toBe("text-display");
    expect(cn("text-headline", "text-xl")).toBe("text-xl");
  });

  it("radius kustom saling menimpa dengan radius bawaan", () => {
    expect(cn("rounded-pill", "rounded-chip")).toBe("rounded-chip");
    expect(cn("rounded-md", "rounded-control")).toBe("rounded-control");
    expect(cn("rounded-t-sheet-top", "rounded-t-lg")).toBe("rounded-t-lg");
  });

  it("bayangan kustom menimpa bayangan bawaan, warna bayangan tetap", () => {
    expect(cn("shadow-sm", "shadow-floating")).toBe("shadow-floating");
    expect(cn("shadow-raised", "shadow-none")).toBe("shadow-none");
  });

  it("lebar kontainer kustom", () => {
    expect(cn("max-w-4xl", "max-w-page")).toBe("max-w-page");
    expect(cn("max-w-form", "max-w-read")).toBe("max-w-read");
  });

  it("warna token semantik saling menimpa", () => {
    expect(cn("bg-surface", "bg-surface-raised")).toBe("bg-surface-raised");
    expect(cn("text-ink-muted", "text-ink-soft")).toBe("text-ink-soft");
  });
});
