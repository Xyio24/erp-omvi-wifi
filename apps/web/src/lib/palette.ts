/**
 * Cermin heksadesimal token warna di styles.css, untuk kanvas (ECharts, MapLibre) yang tidak bisa membaca
 * variabel CSS. Komponen React memakai kelas token (text-ink, bg-surface-raised, ...), bukan nilai di sini.
 * palette.test.ts memastikan setiap nilai sama persis dengan @theme di styles.css.
 * Alasan tiap nilai dan rasio kontrasnya: docs/design-system.md.
 */

/** Token warna (kunci camelCase = nama token CSS --color-<kebab-case>). */
export const PALETTE = {
  // Netral dan teks (netral tidak dihitung dalam batas palet R-29)
  surface: "#FFFFFF",
  surfaceRaised: "#F8F9FA",
  surfaceSunken: "#F3F4F6",
  surfacePressed: "#D1D5DB",
  outline: "#E5E7EB",
  outlineStrong: "#858D9C",
  ink: "#111827",
  inkMuted: "#6B7280",
  inkSoft: "#4B5563",
  markNeutral: "#374151",
  scrim: "#11182752",
  // Biru aksi dan aksen
  primary: "#0A84FF",
  primaryStrong: "#0071E3",
  primaryHover: "#0062C4",
  primaryActive: "#0057AE",
  primaryInk: "#0066CC",
  primarySubtle: "#EBF5FF",
  onPrimary: "#FFFFFF",
  selection: "#D6EBFF",
  // Status (sistem semantik terpisah; selalu dengan glyph dan label teks)
  success: "#1E7B34",
  successTint: "#F0FDF4",
  successFill: "#34C759",
  warning: "#F59E0B",
  warningInk: "#B45309",
  warningStrong: "#92400E",
  warningTint: "#FFFBEB",
  danger: "#DC2626",
  dangerStrong: "#B91C1C",
  dangerDeep: "#991B1B",
  dangerTint: "#FEF2F2",
  // Seri grafik (S1 biru aksi, S2 teal lama OMVI, S3 magenta khusus grafik redaman 3 garis)
  chart1: "#0071E3",
  chart2: "#0D9488",
  chart3: "#A21CAF",
  chartAxis: "#D1D5DB",
} as const;

export type PaletteKey = keyof typeof PALETTE;

/** Warna daratan basemap OSM bawaan: hanya acuan uji kontras cat peta, bukan token. */
export const OSM_LAND = "#F2EFE9";

/** Tingkat tint kaca (2.8): permukaan kaca berteks minimal 80% putih; tepi tanpa teks boleh 50%. */
export const GLASS_TINT = { text: 0.8, rim: 0.5 } as const;

/** Pita ambang di grafik (2.4). Label di atas pita memakai tinta dengan halo putih 3px. */
export const CHART_BANDS = {
  danger: "rgba(220,38,38,0.08)",
  warning: "rgba(245,158,11,0.14)",
} as const;

/** Seri grafik berurutan: maksimal 3 seri per grafik; S3 hanya untuk grafik redaman NOC. */
export const CHART_SERIES = [PALETTE.chart1, PALETTE.chart2, PALETTE.chart3] as const;

/**
 * Cat peta MapLibre (2.5), diterapkan oleh paket peta. Pelanggan berbentuk lingkaran, infrastruktur
 * persegi/belah ketupat; warna status tidak pernah berdiri sendiri (glyph gembok/strip ikut digambar).
 */
export const MAP_PAINT = {
  casing: PALETTE.surface,
  customerActive: PALETTE.success,
  customerPending: PALETTE.warning,
  customerPendingOutline: PALETTE.ink,
  customerIsolated: PALETTE.markNeutral,
  customerSuspended: PALETTE.inkMuted,
  customerTerminated: PALETTE.inkMuted,
  odpFree: PALETTE.success,
  odpLow: PALETTE.warning,
  odpFull: PALETTE.danger,
  odpUnknown: PALETTE.inkMuted,
  rk: PALETTE.ink,
  olt: PALETTE.ink,
  cable: PALETTE.markNeutral,
  cableUnknown: PALETTE.inkMuted,
  areaFill: "rgba(17,24,39,0.04)",
  areaOutline: PALETTE.inkMuted,
  selection: PALETTE.primary,
  coverageEdge: PALETTE.primaryStrong,
  coverageFill: "rgba(10,132,255,0.08)",
  label: PALETTE.ink,
} as const;
