/**
 * Cat peta (rencana 2.5): bentuk penanda dibangun saat berjalan dari geometri di bawah, lalu digambar ke kanvas
 * (ImageData untuk map.addImage, tanpa URL sehingga CSP tidak tersentuh) dan ke SVG untuk legenda. Satu sumber
 * geometri dipakai keduanya, jadi legenda selalu sama dengan peta.
 *
 * Tata bentuk: pelanggan = lingkaran, infrastruktur = persegi (ODP, OLT) atau belah ketupat (RK). Status tidak
 * pernah warna saja: isolir membawa gembok putih, ODP penuh membawa strip putih + tepi tinta, menunggu pasang
 * berupa cincin bertepi tinta. Warna hanya dari lib/palette.ts (MAP_PAINT / PALETTE).
 *
 * Modul ini murni (tanpa MapLibre dan tanpa DOM) supaya diuji di map-paint.test.ts.
 */
import { MAP_PAINT, PALETTE } from "../../lib/palette";

/** Satu bagian gambar: path SVG (dipakai juga oleh Path2D kanvas) dengan isi dan/atau garis tepi. */
export interface MarkerPart {
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface MarkerSpec {
  /** Kotak gambar dalam px CSS (persegi). Titik tengah = box / 2. */
  box: number;
  parts: MarkerPart[];
  /** Nama untuk legenda dan pembaca layar. */
  label: string;
}

export type MarkerKey =
  | "cust-active"
  | "cust-fasum"
  | "cust-pending"
  | "cust-isolated"
  | "cust-suspended"
  | "cust-inactive"
  | "odp-free"
  | "odp-low"
  | "odp-full"
  | "odp-unknown"
  | "rk"
  | "olt"
  | "alarm-danger"
  | "alarm-warning";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Lingkaran sebagai path (dua busur). */
export function circlePath(cx: number, cy: number, r: number): string {
  return `M${r2(cx - r)} ${r2(cy)}a${r2(r)} ${r2(r)} 0 1 0 ${r2(2 * r)} 0a${r2(r)} ${r2(r)} 0 1 0 ${r2(-2 * r)} 0Z`;
}

/** Persegi bersudut bulat berpusat di (cx, cy). */
export function roundedSquarePath(cx: number, cy: number, half: number, radius: number): string {
  const x0 = cx - half;
  const y0 = cy - half;
  const s = half * 2;
  const r = Math.min(radius, half);
  return (
    `M${r2(x0 + r)} ${r2(y0)}h${r2(s - 2 * r)}a${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(r)}v${r2(s - 2 * r)}` +
    `a${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(r)}h${r2(-(s - 2 * r))}a${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(-r)}` +
    `v${r2(-(s - 2 * r))}a${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(-r)}Z`
  );
}

function diamondPath(cx: number, cy: number, half: number): string {
  return `M${r2(cx)} ${r2(cy - half)}L${r2(cx + half)} ${r2(cy)}L${r2(cx)} ${r2(cy + half)}L${r2(cx - half)} ${r2(cy)}Z`;
}

function trianglePath(cx: number, cy: number, half: number): string {
  // Segitiga sama sisi kira-kira, titik atas di tengah
  return `M${r2(cx)} ${r2(cy - half)}L${r2(cx + half)} ${r2(cy + half * 0.8)}L${r2(cx - half)} ${r2(cy + half * 0.8)}Z`;
}

/** Gembok putih (badan + busur) berpusat di (cx, cy), tinggi kira-kira 2 * half. */
function lockParts(cx: number, cy: number, half: number, color: string): MarkerPart[] {
  const bodyW = half * 1.5;
  const bodyH = half * 1.05;
  const bodyX = cx - bodyW / 2;
  const bodyY = cy - half * 0.15;
  const shackleR = bodyW * 0.3;
  const shackleY = bodyY;
  return [
    { d: roundedSquareRect(bodyX, bodyY, bodyW, bodyH, half * 0.2), fill: color },
    {
      d: `M${r2(cx - shackleR)} ${r2(shackleY)}V${r2(shackleY - shackleR * 0.5)}a${r2(shackleR)} ${r2(shackleR)} 0 0 1 ${r2(2 * shackleR)} 0V${r2(shackleY)}`,
      stroke: color,
      strokeWidth: r2(half * 0.32),
    },
  ];
}

function roundedSquareRect(x: number, y: number, w: number, h: number, r: number): string {
  return `M${r2(x + r)} ${r2(y)}h${r2(w - 2 * r)}a${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(r)}v${r2(h - 2 * r)}a${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(r)}h${r2(-(w - 2 * r))}a${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(-r)}v${r2(-(h - 2 * r))}a${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(-r)}Z`;
}

const C = 10; // pusat kotak pelanggan 20x20
const casing = MAP_PAINT.casing;

/**
 * Spesifikasi setiap penanda. Ukuran: pelanggan berjari-jari 7px (isolir minimal 7px supaya gembok terbaca di
 * setiap zoom), ODP 14px, RK 18px, OLT 20px. Tepi putih 1,5px memisahkan penanda dari daratan OSM dan dari
 * penanda lain.
 */
export const MARKERS: Record<MarkerKey, MarkerSpec> = {
  "cust-active": {
    box: 20,
    label: "Aktif",
    parts: [{ d: circlePath(C, C, 8.5), fill: casing }, { d: circlePath(C, C, 7), fill: MAP_PAINT.customerActive }],
  },
  "cust-fasum": {
    box: 20,
    label: "Fasum",
    parts: [
      { d: circlePath(C, C, 8.5), fill: casing },
      { d: circlePath(C, C, 7), fill: MAP_PAINT.customerActive },
      { d: circlePath(C, C, 2.5), fill: casing },
    ],
  },
  "cust-pending": {
    box: 20,
    label: "Menunggu pasang",
    // Cincin kuning dengan tepi tinta 1px di dua sisi: kuning saja hanya 1,87:1 di daratan OSM
    parts: [
      { d: circlePath(C, C, 8.5), fill: casing },
      { d: circlePath(C, C, 7.5), fill: MAP_PAINT.customerPendingOutline },
      { d: circlePath(C, C, 6.5), fill: MAP_PAINT.customerPending },
      { d: circlePath(C, C, 3.5), fill: MAP_PAINT.customerPendingOutline },
      { d: circlePath(C, C, 2.5), fill: casing },
    ],
  },
  "cust-isolated": {
    box: 20,
    label: "Isolir",
    parts: [
      { d: circlePath(C, C, 9), fill: casing },
      { d: circlePath(C, C, 7.5), fill: MAP_PAINT.customerIsolated },
      ...lockParts(C, C + 0.5, 4, casing),
    ],
  },
  "cust-suspended": {
    box: 20,
    label: "Ditangguhkan",
    parts: [
      { d: circlePath(C, C, 8.5), fill: casing },
      { d: circlePath(C, C, 7), fill: MAP_PAINT.customerSuspended },
      { d: circlePath(C, C, 4.5), fill: casing },
    ],
  },
  "cust-inactive": {
    box: 20,
    label: "Berhenti / tanpa layanan",
    parts: [{ d: circlePath(C, C, 4.5), fill: casing }, { d: circlePath(C, C, 3.5), fill: MAP_PAINT.customerTerminated }],
  },
  "odp-free": {
    box: 20,
    label: "Lebih dari 2 port kosong",
    parts: [{ d: roundedSquarePath(C, C, 8.5, 4), fill: casing }, { d: roundedSquarePath(C, C, 7, 3), fill: MAP_PAINT.odpFree }],
  },
  "odp-low": {
    box: 20,
    label: "1 sampai 2 port kosong",
    parts: [
      { d: roundedSquarePath(C, C, 8.5, 4), fill: casing },
      { d: roundedSquarePath(C, C, 7, 3), fill: MAP_PAINT.label },
      { d: roundedSquarePath(C, C, 5.75, 2), fill: MAP_PAINT.odpLow },
    ],
  },
  "odp-full": {
    box: 20,
    label: "Penuh",
    parts: [
      { d: roundedSquarePath(C, C, 8.5, 4), fill: casing },
      { d: roundedSquarePath(C, C, 7, 3), fill: MAP_PAINT.label },
      { d: roundedSquarePath(C, C, 5.75, 2), fill: MAP_PAINT.odpFull },
      // Strip putih: "penuh" terbaca tanpa warna di setiap zoom
      { d: roundedSquareRect(C - 3.75, C - 1.1, 7.5, 2.2, 0.6), fill: casing },
    ],
  },
  "odp-unknown": {
    box: 20,
    label: "Data port belum ada",
    parts: [{ d: roundedSquarePath(C, C, 8.5, 4), fill: casing }, { d: roundedSquarePath(C, C, 7, 3), fill: MAP_PAINT.odpUnknown }],
  },
  rk: {
    box: 24,
    label: "RK",
    parts: [{ d: diamondPath(12, 12, 11.5), fill: casing }, { d: diamondPath(12, 12, 9), fill: MAP_PAINT.rk }],
  },
  olt: {
    box: 26,
    label: "OLT",
    parts: [{ d: roundedSquarePath(13, 13, 12.5, 3.5), fill: casing }, { d: roundedSquarePath(13, 13, 10, 2), fill: MAP_PAINT.olt }],
  },
  "alarm-danger": {
    box: 14,
    label: "Alarm mayor/kritis",
    parts: [{ d: roundedSquarePath(7, 7, 6.5, 1.5), fill: casing }, { d: roundedSquarePath(7, 7, 4.5, 1), fill: PALETTE.danger }],
  },
  "alarm-warning": {
    box: 16,
    label: "Alarm minor/info",
    parts: [
      { d: trianglePath(8, 8.6, 7.6), fill: casing },
      { d: trianglePath(8, 8.6, 5.6), fill: PALETTE.ink },
      { d: trianglePath(8, 8.8, 4.1), fill: PALETTE.warning },
    ],
  },
};

export const MARKER_KEYS = Object.keys(MARKERS) as MarkerKey[];

// ---------------------------------------------------------------------------
// Ekspresi MapLibre (data-driven): pilih penanda dari properti fitur
// ---------------------------------------------------------------------------

type Expr = unknown[];

const isFasumActive: Expr = ["all", ["==", ["get", "isFasum"], true], ["==", ["get", "status"], "active"]];

/** Penanda pelanggan per status layanan (Fasum aktif = lingkaran hijau bertitik putih). */
export const CUSTOMER_ICON: Expr = [
  "case",
  isFasumActive,
  "cust-fasum",
  ["match", ["get", "status"], "active", "cust-active", "pending_install", "cust-pending", "isolated", "cust-isolated", "suspended", "cust-suspended", "cust-inactive"],
];

/** Pelanggan berhenti / tanpa layanan: titik kecil, disembunyikan di bawah zoom 14 (layer terpisah). */
export const INACTIVE_CUSTOMER: Expr = ["match", ["get", "status"], ["terminated", "none"], true, false];

/** Ukuran penanda pelanggan per zoom. Isolir tetap ukuran penuh supaya gembok terbaca di setiap zoom. */
export const CUSTOMER_ICON_SIZE: Expr = [
  "interpolate",
  ["linear"],
  ["zoom"],
  12,
  ["case", ["==", ["get", "status"], "isolated"], 1, 0.6],
  16,
  1,
];

/** Penanda ODP per kapasitas (sisa port). */
export const ODP_ICON: Expr = [
  "case",
  ["!", ["has", "freeCount"]],
  "odp-unknown",
  ["<=", ["get", "freeCount"], 0],
  "odp-full",
  ["<=", ["get", "freeCount"], 2],
  "odp-low",
  "odp-free",
];

/** Label jumlah port kosong ODP (gambar teks), mulai zoom 15. */
export const ODP_LABEL_ICON: Expr = ["concat", "odp-free-", ["to-string", ["min", 8, ["max", 0, ["coalesce", ["get", "freeCount"], 0]]]]];

/** Lencana alarm: persegi merah untuk mayor/kritis, segitiga kuning bertepi tinta untuk minor/info. */
export const ALARM_ICON: Expr = ["match", ["get", "alarmSeverity"], ["critical", "major"], "alarm-danger", "alarm-warning"];

/** Jumlah label angka ODP (0 sampai 8 port kosong). */
export const ODP_LABEL_COUNT = 9;

export const OLT_LABEL = "olt-label";

/** Satu penanda sebagai markup SVG (untuk legenda). Nilai warna dari palette.ts, bukan dari halaman. */
export function markerSvg(key: MarkerKey): string {
  const spec = MARKERS[key];
  const parts = spec.parts
    .map((p) => {
      const fill = p.fill ?? "none";
      const stroke = p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.strokeWidth ?? 1}" stroke-linecap="round"` : "";
      return `<path d="${p.d}" fill="${fill}"${stroke}/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${spec.box} ${spec.box}" width="${spec.box}" height="${spec.box}" aria-hidden="true" focusable="false">${parts}</svg>`;
}
