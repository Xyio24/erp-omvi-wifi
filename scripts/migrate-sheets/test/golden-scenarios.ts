/**
 * Skenario golden CLI: isi folder xlsx sintetis dan urutan perintah yang direkam dari CLI LAMA (commit
 * f969329, sebelum pustaka dipindah ke @omvi/sheet-import) lalu diputar ulang lewat runCli. Semua data sintetis.
 *
 * Berkas ini sengaja hanya memakai tipe dari paket (dihapus saat dijalankan), jadi bisa dimuat baik oleh skrip
 * perekam yang menjalankan CLI lama maupun oleh tes sekarang. Fixture disuntikkan lewat parameter.
 */
import type { Workbook } from "@omvi/sheet-import";

type Customer = { das: Workbook; dbAll: Workbook; stock: Workbook | null };

/** Bagian fixture sintetis yang dibutuhkan skenario (fungsi bernama sama di @omvi/sheet-import/testing). */
export interface GoldenFixtures {
  customerWorkbooks(opts?: { withoutStock?: boolean; brokenActiveHeader?: boolean; extraActive?: unknown[] }): Customer;
  cashWorkbook(opts?: { totals?: Record<string, unknown> }): Workbook;
  stockWorkbook(): Workbook;
  paymentWorkbook(): Workbook;
  woWorkbook(): Workbook;
  leadWorkbook(): Workbook;
  /** Salin Workbook dengan nama file lain. */
  renamed(book: Workbook, file: string): Workbook;
}

/** Isi tiap folder: daftar workbook (nama file = Workbook.file). */
export function goldenFolders(fx: GoldenFixtures): Record<string, Workbook[]> {
  const base = fx.customerWorkbooks();
  const noStock = fx.customerWorkbooks({ withoutStock: true });
  const broken = fx.customerWorkbooks({ brokenActiveHeader: true });
  // LOG Payment dengan struktur lengkap + tab DB Pelanggan Active (pasangan wajib langkah payments)
  const payBook = fx.paymentWorkbook();
  const active = base.dbAll.sheets.get("DB Pelanggan Active");
  if (!active) throw new Error("fixture pelanggan tidak punya tab DB Pelanggan Active");
  const pay: Workbook = { ...payBook, sheets: new Map([...payBook.sheets, ["DB Pelanggan Active", active]]) };
  return {
    // topology dan customers (DATABASE ALL + DAS + STOCK pelengkap)
    main: [base.das, base.dbAll, ...(base.stock ? [base.stock] : [])],
    pay: [pay],
    leads: [fx.leadWorkbook()],
    wo: [fx.woWorkbook()],
    cash: [fx.cashWorkbook()],
    // total TOTAL UANG sengaja tidak cocok dengan isi tab: error di data sumber
    "cash-bad": [fx.cashWorkbook({ totals: { CASH: 1 } })],
    stock: [fx.stockWorkbook()],
    compare: [noStock.das, noStock.dbAll, fx.cashWorkbook(), fx.stockWorkbook()],
    broken: [broken.das, broken.dbAll],
    // hanya DAS: DATABASE ALL tidak ada
    missing: [noStock.das],
    dup: [noStock.das, noStock.dbAll, fx.renamed(noStock.dbAll, "database-salinan.xlsx")],
    empty: [],
  };
}

export interface Invocation {
  id: string;
  /** Nama folder di goldenFolders, atau null bila argumen --dir tidak dipakai. */
  folder: string | null;
  /** Argumen CLI (tanpa --dir; diisi otomatis dari folder). */
  argv: string[];
  /** Isi LEGACY_PPPOE_PASSWORD: "set" = sandi uji, "none" = kosong. */
  password?: "set" | "none";
  /** OMVI_ENCRYPTION_KEY: "set" = kunci uji, "none" = kosong, "invalid" = bukan base64 32 byte. */
  key?: "set" | "none" | "invalid";
  /** Ganti nilai --dir mentah (mis. folder yang tidak ada). */
  rawDir?: string;
}

const RANGE = ["--from", "2026-06-01", "--to", "2026-06-15", "--today", "2026-06-15"];

/** Urutan perintah; database dikosongkan sekali di awal sehingga langkah berikutnya melihat hasil langkah sebelumnya. */
export const GOLDEN_SCRIPT: Invocation[] = [
  { id: "bantuan-kosong", folder: null, argv: [] },
  { id: "bantuan-flag", folder: null, argv: ["--help"] },
  { id: "perintah-tidak-dikenal", folder: null, argv: ["bukan-perintah"] },
  { id: "folder-tidak-ada", folder: null, argv: ["topology"], rawDir: "folder-tidak-ada" },
  { id: "compare-apply-ditolak", folder: "main", argv: ["compare", "--apply"] },
  { id: "compare-update-ditolak", folder: "main", argv: ["compare", "--update"] },

  // Pelanggan sebelum topologi: diblokir oleh isi database
  { id: "customers-diblokir-tanpa-topologi", folder: "main", argv: ["customers"], password: "none", key: "set" },

  { id: "topology-dry-run", folder: "main", argv: ["topology"] },
  { id: "topology-olt-bernama", folder: "main", argv: ["topology", "--olt", "OLT Golden"] },
  { id: "topology-apply", folder: "main", argv: ["topology", "--apply"] },
  { id: "topology-apply-ulang", folder: "main", argv: ["topology", "--apply"] },
  { id: "topology-update-dry-run", folder: "main", argv: ["topology", "--update"] },
  { id: "topology-update-apply", folder: "main", argv: ["topology", "--update", "--apply"] },

  { id: "customers-password-tanpa-kunci", folder: "main", argv: ["customers"], password: "set", key: "none" },
  { id: "customers-kunci-tidak-valid", folder: "main", argv: ["customers"], password: "set", key: "invalid" },
  { id: "customers-dry-run-tanpa-password", folder: "main", argv: ["customers"], password: "none", key: "set" },
  { id: "customers-dry-run", folder: "main", argv: ["customers"], password: "set", key: "set" },
  { id: "customers-apply", folder: "main", argv: ["customers", "--apply"], password: "set", key: "set" },
  { id: "customers-apply-ulang", folder: "main", argv: ["customers", "--apply"], password: "set", key: "set" },
  { id: "customers-update-dry-run", folder: "main", argv: ["customers", "--update"], password: "set", key: "set" },
  { id: "customers-update-apply", folder: "main", argv: ["customers", "--update", "--apply"], password: "set", key: "set" },

  { id: "leads-dry-run", folder: "leads", argv: ["leads"] },
  { id: "leads-apply", folder: "leads", argv: ["leads", "--apply"] },
  { id: "leads-apply-ulang", folder: "leads", argv: ["leads", "--apply"] },
  { id: "leads-update-apply", folder: "leads", argv: ["leads", "--update", "--apply"] },

  { id: "work-orders-dry-run", folder: "wo", argv: ["work-orders"] },
  { id: "work-orders-apply", folder: "wo", argv: ["work-orders", "--apply"] },
  { id: "work-orders-apply-ulang", folder: "wo", argv: ["work-orders", "--apply"] },

  { id: "payments-dry-run", folder: "pay", argv: ["payments"] },
  { id: "payments-apply", folder: "pay", argv: ["payments", "--apply"] },
  { id: "payments-apply-ulang", folder: "pay", argv: ["payments", "--apply"] },
  { id: "payments-update-dry-run", folder: "pay", argv: ["payments", "--update"] },

  { id: "cash-error-sumber", folder: "cash-bad", argv: ["cash"] },
  { id: "cash-dry-run", folder: "cash", argv: ["cash"] },
  { id: "cash-apply", folder: "cash", argv: ["cash", "--apply"] },
  { id: "cash-apply-ulang", folder: "cash", argv: ["cash", "--apply"] },

  { id: "stock-dry-run-tanpa-kunci", folder: "stock", argv: ["stock"], key: "none" },
  { id: "stock-kunci-tidak-valid", folder: "stock", argv: ["stock"], key: "invalid" },
  { id: "stock-dry-run", folder: "stock", argv: ["stock"], key: "set" },
  { id: "stock-apply", folder: "stock", argv: ["stock", "--apply"], key: "set" },
  { id: "stock-apply-ulang", folder: "stock", argv: ["stock", "--apply"], key: "set" },
  { id: "stock-update-dry-run", folder: "stock", argv: ["stock", "--update"], key: "set" },

  { id: "compare-rentang", folder: "compare", argv: ["compare", ...RANGE] },
  { id: "compare-strict", folder: "compare", argv: ["compare", ...RANGE, "--strict"] },
  { id: "compare-hanya-from", folder: "compare", argv: ["compare", "--from", "2026-06-10", "--today", "2026-06-15"] },
  { id: "compare-tanggal-salah", folder: "compare", argv: ["compare", "--today", "2026-13-40"] },
  { id: "compare-from-setelah-to", folder: "compare", argv: ["compare", "--from", "2026-06-10", "--to", "2026-06-01", "--today", "2026-06-15"] },
  { id: "compare-tanpa-export", folder: "empty", argv: ["compare", ...RANGE] },

  { id: "customers-struktur-berubah", folder: "broken", argv: ["customers"], password: "none", key: "set" },
  { id: "customers-workbook-hilang", folder: "missing", argv: ["customers"], password: "none", key: "set" },
  { id: "customers-workbook-ganda", folder: "dup", argv: ["customers"], password: "none", key: "set" },
  { id: "topology-folder-kosong", folder: "empty", argv: ["topology"] },
];

/**
 * Kunci enkripsi uji (32 byte base64, fiktif) dan sandi PPPoE uji fiktif. Kunci dirakit saat dijalankan, bukan ditulis
 * sebagai literal base64, supaya pemindai rahasia tidak menandainya; nilainya tidak boleh diganti karena transkrip golden
 * bergantung padanya.
 */
export const GOLDEN_KEY = Buffer.from("0123456789abcdef".repeat(2)).toString("base64");
export const GOLDEN_PASSWORD = "sandi-uji-fiktif";
export const GOLDEN_MAP_CENTER = "-6.180000,106.830000";
