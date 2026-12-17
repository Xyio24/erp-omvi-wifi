/**
 * Uji kontras token (rencana 2.1 sampai 2.10). Membaca @theme di styles.css, bukan palette.ts, supaya yang
 * diuji adalah nilai yang benar-benar dipakai browser. Ambang: 4,5 untuk teks, 3,0 untuk teks besar dan
 * elemen UI (WCAG 1.4.3 dan 1.4.11). Warna #RRGGBBAA dan kaca dikomposit di atas latar terburuk (hitam).
 */
import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

const themeBlock = css.slice(css.indexOf("@theme {"), css.indexOf("@layer base"));

const TOKENS: Record<string, string> = {};
for (const m of themeBlock.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6,8})\s*;/g)) TOKENS[m[1]!] = m[2]!;

type RGB = [number, number, number];

function hex(name: string): string {
  const v = TOKENS[name];
  if (!v) throw new Error(`token --color-${name} tidak ada di @theme`);
  return v;
}

function parse(h: string): { rgb: RGB; a: number } {
  const n = h.replace("#", "");
  const rgb = [0, 2, 4].map((i) => Number.parseInt(n.slice(i, i + 2), 16)) as RGB;
  return { rgb, a: n.length === 8 ? Number.parseInt(n.slice(6, 8), 16) / 255 : 1 };
}

/** Komposit warna (boleh beralfa) di atas latar padat. */
function over(top: RGB, alpha: number, bottom: RGB): RGB {
  return top.map((c, i) => c * alpha + bottom[i]! * (1 - alpha)) as RGB;
}

function solid(h: string, backdrop: RGB = [255, 255, 255]): RGB {
  const { rgb, a } = parse(h);
  return a === 1 ? rgb : over(rgb, a, backdrop);
}

function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function ratio(a: RGB, b: RGB): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (l1 + 0.05) / (l2 + 0.05);
}

const t = (fg: string, bg: string) => ratio(solid(hex(fg)), solid(hex(bg)));

const BLACK: RGB = [0, 0, 0];
const WHITE: RGB = [255, 255, 255];
/** Kaca bertint putih `tint` di atas latar terburuk (hitam). */
const glass = (tint: number) => over(WHITE, tint, BLACK);

const glassTint = Number(/\.glass\s*\{[^}]*--glass-tint:\s*([0-9.]+)/.exec(css)?.[1]);

describe("token warna terbaca dari @theme", () => {
  it("token inti ada", () => {
    for (const k of ["surface", "ink", "ink-muted", "ink-soft", "primary", "primary-strong", "primary-ink", "outline-strong", "scrim"]) {
      expect(TOKENS[k], k).toMatch(/^#/);
    }
  });
});

describe("teks 4,5:1 (rencana 2.1 sampai 2.3, 2.10)", () => {
  const TEXT_PAIRS: [fg: string, bg: string][] = [
    // 2.1 tingkat teks
    ["ink", "surface"],
    ["ink", "surface-raised"],
    ["ink", "surface-sunken"],
    ["ink", "primary-subtle"],
    ["ink-muted", "surface"],
    ["ink-muted", "surface-raised"],
    ["ink-soft", "surface"],
    ["ink-soft", "surface-sunken"],
    ["ink-soft", "primary-subtle"],
    ["surface", "mark-neutral"],
    ["surface", "ink"],
    // 2.2 biru
    ["on-primary", "primary-strong"],
    ["on-primary", "primary-hover"],
    ["on-primary", "primary-active"],
    ["primary-ink", "surface"],
    ["primary-ink", "surface-raised"],
    ["primary-ink", "surface-sunken"],
    ["primary-ink", "primary-subtle"],
    ["slate-50", "brand-700"], // shim: bg-brand-700 dengan teks putih (15 pemakaian)
    ["brand-700", "surface"],
    // 2.3 status
    ["success", "surface"],
    ["success", "surface-raised"],
    ["success", "success-tint"],
    ["ink", "success-fill"],
    ["warning-ink", "surface"],
    ["warning-ink", "surface-raised"],
    ["warning-strong", "warning-tint"],
    ["ink", "warning"],
    ["danger", "surface"],
    ["danger", "surface-raised"],
    ["danger-strong", "danger-tint"],
    ["on-primary", "danger"],
    ["on-primary", "danger-strong"],
    // 2.10 strip PWA dan pasangan komponen
    ["primary-ink", "primary-subtle"],
    ["warning-strong", "warning-tint"],
  ];
  it.each(TEXT_PAIRS)("%s di atas %s", (fg, bg) => {
    expect(t(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("elemen UI dan teks besar 3:1", () => {
  const UI_PAIRS: [fg: string, bg: string][] = [
    // aksen (cincin fokus, garis tab aktif, simpul akhir jalur serat, port milik layanan)
    ["primary", "surface"],
    ["primary", "surface-raised"],
    ["primary", "surface-sunken"],
    ["primary", "primary-subtle"],
    // tepi kontrol (WCAG 1.4.11)
    ["outline-strong", "surface"],
    ["outline-strong", "surface-raised"],
    ["outline-strong", "surface-sunken"],
    // tanda status di peta, titik, dan batang
    ["success", "surface"],
    ["danger", "surface"],
    ["ink-muted", "surface"],
    ["mark-neutral", "surface"],
    // seri grafik
    ["chart1", "surface"],
    ["chart2", "surface"],
    ["chart3", "surface"],
  ];
  it.each(UI_PAIRS)("%s di atas %s", (fg, bg) => {
    expect(t(fg, bg)).toBeGreaterThanOrEqual(3);
  });

  it("tanda warning di peta memakai garis tepi ink karena isian kuningnya sendiri di bawah 3:1", () => {
    expect(t("warning", "surface")).toBeLessThan(3);
    expect(t("ink", "warning")).toBeGreaterThanOrEqual(3);
  });
});

describe("larangan yang dijaga uji", () => {
  it("ink-muted hanya boleh di #FFFFFF dan #F8F9FA (gagal di sunken, tint biru, dan kaca)", () => {
    expect(t("ink-muted", "surface")).toBeGreaterThanOrEqual(4.5);
    expect(t("ink-muted", "surface-raised")).toBeGreaterThanOrEqual(4.5);
    expect(t("ink-muted", "surface-sunken")).toBeLessThan(4.5);
    expect(t("ink-muted", "primary-subtle")).toBeLessThan(4.5);
    expect(ratio(solid(hex("ink-muted")), glass(glassTint))).toBeLessThan(4.5);
  });

  it("primary (#0A84FF) bukan warna teks: di bawah 4,5 di semua permukaan", () => {
    for (const bg of ["surface", "surface-raised", "surface-sunken", "primary-subtle"]) expect(t("primary", bg)).toBeLessThan(4.5);
  });

  it("primary-strong sebagai teks gagal di surface-raised, jadi tautan memakai primary-ink", () => {
    expect(t("primary-strong", "surface-raised")).toBeLessThan(4.5);
  });

  it("tombol ghost: teks ink-muted di hover sunken gagal, jadi hover beralih ke ink", () => {
    expect(t("ink-muted", "surface-sunken")).toBeLessThan(4.5);
    expect(t("ink", "surface-sunken")).toBeGreaterThanOrEqual(4.5);
  });

  it("scrim tidak pernah membawa teks: putih di atas scrim yang menutupi halaman putih di bawah 4,5", () => {
    const scrimOverWhite = solid(hex("scrim"), WHITE);
    expect(ratio(WHITE, scrimOverWhite)).toBeLessThan(4.5);
  });

  it("outline biasa hanya dekoratif (di bawah 3:1)", () => {
    expect(t("outline", "surface")).toBeLessThan(3);
  });
});

describe("kaca (rencana 2.8)", () => {
  it("kelas .glass memakai tint teks minimal 80%", () => {
    expect(glassTint).toBeGreaterThanOrEqual(0.8);
  });

  it("teks di kaca hanya ink atau ink-soft: tepat dua token teks yang lolos di atas latar hitam", () => {
    const backdrop = glass(glassTint);
    const TEXT_TOKENS = ["ink", "ink-soft", "ink-muted", "primary-ink", "primary-strong", "success", "warning-ink", "danger", "danger-strong"];
    const passing = TEXT_TOKENS.filter((k) => ratio(solid(hex(k)), backdrop) >= 4.5);
    expect(passing.sort()).toEqual(["ink", "ink-soft"]);
  });

  it("aksen di atas kaca di bawah 3:1, jadi item terpilih di dalam kaca harus putih padat", () => {
    expect(ratio(solid(hex("primary")), glass(glassTint))).toBeLessThan(3);
    expect(t("primary", "surface")).toBeGreaterThanOrEqual(3);
  });

  it("ink 11,05 dan ink-soft 4,71 pada kaca 80% di atas hitam (angka di design-system.md)", () => {
    expect(ratio(solid(hex("ink")), glass(0.8))).toBeCloseTo(11.05, 1);
    expect(ratio(solid(hex("ink-soft")), glass(0.8))).toBeCloseTo(4.71, 1);
  });
});
