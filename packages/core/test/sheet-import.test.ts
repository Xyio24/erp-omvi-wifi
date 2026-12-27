import { describe, expect, it } from "vitest";
import { READINESS_IMPORTS } from "../src/go-live";
import {
  buildConfirmPhrase,
  confirmTier,
  isSheetImportStep,
  normalizePhrase,
  requiresFreshSession,
  requiresOwnerApply,
  SHEET_IMPORT_ADVISORY_LOCK,
  SHEET_IMPORT_CATALOG,
  SHEET_IMPORT_ERRORS,
  SHEET_IMPORT_HIDDEN_SETTING_KEYS,
  SHEET_IMPORT_LOCK_SETTING_KEY,
  SHEET_IMPORT_READINESS_STEPS,
  SHEET_IMPORT_STEPS,
  SHEET_IMPORT_WRITE_STEPS,
  sheetImportMessage,
} from "../src/sheet-import";

describe("katalog impor data", () => {
  it("langkah tulis sama dengan daftar kesiapan Go-Live (tanpa compare), urutannya sama", () => {
    expect([...SHEET_IMPORT_WRITE_STEPS]).toEqual([...READINESS_IMPORTS]);
    expect([...SHEET_IMPORT_READINESS_STEPS]).toEqual([...READINESS_IMPORTS]);
    expect(SHEET_IMPORT_STEPS.at(-1)).toBe("compare");
    expect(SHEET_IMPORT_WRITE_STEPS).not.toContain("compare");
  });

  it("setiap langkah punya definisi, awalan laporan unik, dan sumber", () => {
    const prefixes = new Set<string>();
    for (const step of SHEET_IMPORT_STEPS) {
      const def = SHEET_IMPORT_CATALOG[step];
      expect(def.id).toBe(step);
      expect(def.sources.length).toBeGreaterThan(0);
      prefixes.add(def.reportPrefix);
    }
    expect(prefixes.size).toBe(SHEET_IMPORT_STEPS.length);
  });

  it("langkah keuangan hanya bisa disimpan owner, compare tidak menulis", () => {
    for (const step of ["payments", "cash", "stock"] as const) {
      expect(SHEET_IMPORT_CATALOG[step].weight).toBe("keuangan");
      expect(requiresOwnerApply(step, false)).toBe(true);
    }
    for (const step of ["topology", "customers", "leads", "work-orders"] as const) expect(requiresOwnerApply(step, false)).toBe(false);
    expect(SHEET_IMPORT_CATALOG.compare.weight).toBe("baca-saja");
    expect(SHEET_IMPORT_CATALOG.compare.maxPlannedRows).toBeNull();
  });

  it("mode timpa: hanya topologi dan lead yang ditawarkan di web, selalu owner dan sesi segar", () => {
    const overwritable = SHEET_IMPORT_STEPS.filter((s) => SHEET_IMPORT_CATALOG[s].canOverwrite);
    expect(overwritable).toEqual(["topology", "leads"]);
    // Pelanggan tidak boleh ditimpa lewat web (data PPPoE dan kredensial)
    expect(SHEET_IMPORT_CATALOG.customers.canOverwrite).toBe(false);
    for (const step of SHEET_IMPORT_STEPS) {
      expect(requiresOwnerApply(step, true)).toBe(true);
      expect(requiresFreshSession(step, true)).toBe(true);
      expect(confirmTier(step, true)).toBe("timpa");
    }
  });

  it("tingkat konfirmasi: standar tanpa sesi segar, keuangan dengan sesi segar", () => {
    expect(confirmTier("topology", false)).toBe("standar");
    expect(requiresFreshSession("topology", false)).toBe(false);
    expect(confirmTier("payments", false)).toBe("keuangan");
    expect(requiresFreshSession("payments", false)).toBe(true);
  });

  it("isSheetImportStep menolak nilai asing", () => {
    expect(isSheetImportStep("cash")).toBe(true);
    expect(isSheetImportStep("drop table")).toBe(false);
    expect(isSheetImportStep(undefined)).toBe(false);
    expect(isSheetImportStep(3)).toBe(false);
  });
});

describe("frasa konfirmasi", () => {
  it("langkah keuangan: frasa memuat jumlah dari server", () => {
    expect(buildConfirmPhrase("payments", 12, false)).toBe("SIMPAN 12 PEMBAYARAN");
    expect(buildConfirmPhrase("cash", 3, false)).toBe("SIMPAN 3 TRANSAKSI KAS");
    expect(buildConfirmPhrase("stock", 40, false)).toBe("SIMPAN 40 DATA STOK");
  });

  it("langkah standar tanpa frasa; timpa punya frasa sendiri", () => {
    expect(buildConfirmPhrase("topology", 5, false)).toBeNull();
    expect(buildConfirmPhrase("customers", 5, false)).toBeNull();
    expect(buildConfirmPhrase("topology", 5, true)).toBe("TIMPA 5 DATA TOPOLOGI");
    expect(buildConfirmPhrase("leads", 7, true)).toBe("TIMPA 7 LEAD");
  });

  it("normalisasi: spasi dan huruf kecil tidak membedakan", () => {
    expect(normalizePhrase("  simpan   12 pembayaran ")).toBe("SIMPAN 12 PEMBAYARAN");
    expect(normalizePhrase("Simpan\t12\npembayaran")).toBe("SIMPAN 12 PEMBAYARAN");
  });
});

describe("kunci dan galat", () => {
  it("kunci pengaturan impor tersembunyi dari daftar pengaturan", () => {
    expect(SHEET_IMPORT_LOCK_SETTING_KEY).toBe("sheet_import_lock");
    expect(SHEET_IMPORT_HIDDEN_SETTING_KEYS).toContain(SHEET_IMPORT_LOCK_SETTING_KEY);
    // Berdampingan dengan kunci advisory mesin alarm (7_204_001), tidak sama
    expect(SHEET_IMPORT_ADVISORY_LOCK).toBe(7_204_002);
  });

  it("setiap kode galat punya status dan kalimat biasa tanpa em dash", () => {
    for (const [code, def] of Object.entries(SHEET_IMPORT_ERRORS)) {
      expect(def.message.length, code).toBeGreaterThan(10);
      expect(def.message, code).not.toContain("\u2014");
      expect([400, 403, 404, 409, 413, 415, 422, 423, 429, 500]).toContain(def.status);
    }
  });

  it("pesan galat tidak membocorkan petunjuk CLI dan mengisi tanda {..}", () => {
    for (const [code, def] of Object.entries(SHEET_IMPORT_ERRORS)) {
      expect(def.message, code).not.toMatch(/--[a-z]|migrate:sheets|LEGACY_|OMVI_ENCRYPTION|VITE_|corepack|pnpm/);
    }
    expect(sheetImportMessage("too_many_rows", { n: 1500, max: 1000 })).toBe("Data terlalu besar untuk dijalankan lewat web (1500 baris, batas 1000). Minta pelaksana teknis menjalankan CLI.");
    expect(sheetImportMessage("source_incomplete", { tabs: "DB RK, DB ODP" })).toContain("DB RK, DB ODP");
    expect(sheetImportMessage("internal", { requestId: "abc" })).toContain("abc");
    // Tanda tanpa nilai dibiarkan terlihat supaya kelupaan mudah ketahuan
    expect(sheetImportMessage("too_many_rows", { n: 1 })).toContain("{max}");
  });

  it("status sesuai arti: kunci tertutup 423, terlalu banyak percobaan 429, owner saja 403", () => {
    expect(SHEET_IMPORT_ERRORS.lock_closed.status).toBe(423);
    expect(SHEET_IMPORT_ERRORS.rate_limited.status).toBe(429);
    expect(SHEET_IMPORT_ERRORS.owner_only.status).toBe(403);
    expect(SHEET_IMPORT_ERRORS.reauth_required.status).toBe(403);
    expect(SHEET_IMPORT_ERRORS.file_too_large.status).toBe(413);
    expect(SHEET_IMPORT_ERRORS.plan_changed.status).toBe(409);
  });
});
