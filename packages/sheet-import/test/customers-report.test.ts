import { describe, expect, it } from "vitest";
import type { CustomerApplyResult } from "../src/customers/apply";
import { extractCustomers } from "../src/customers/extract";
import { consoleSummary, markdownReport } from "../src/customers/report";
import { emptyChanges } from "../src/db-helpers";
import { Issues } from "../src/issues";
import { customerWorkbooks, TODAY } from "../src/testing/customer-fixtures";
import { TEST_REFERENCE } from "../src/testing/fixtures";

function setup() {
  const issues = new Issues();
  const plan = extractCustomers(customerWorkbooks(), issues, { today: TODAY, reference: TEST_REFERENCE });
  const result: CustomerApplyResult = {
    dryRun: true,
    blocked: false,
    customers: { ...emptyChanges(), created: plan.customers.map((c) => c.code) },
    subscriptions: { ...emptyChanges(), created: plan.customers.map((c) => c.code) },
    onus: { ...emptyChanges(), created: ["ZTEG00000001", "ZTEG00000002", "ZTEG00000003"] },
    statuses: { active: 1, isolated: 1, fasum: 2, pending_install: 1 },
    temporaryAssetCodes: 2,
    pppoePasswords: 0,
    photos: 27,
    powerReadings: 10,
    relabeledReadings: 0,
  };
  return { issues, plan, result };
}

describe("laporan migrasi pelanggan", () => {
  it("ringkasan konsol: rencana, status & hasil simulasi", () => {
    const { issues, plan, result } = setup();
    const text = consoleSummary(plan, issues, result);
    expect(text).toContain("Rencana: 5 pelanggan (1 aktif, 1 isolir, 2 FASUM, 1 menunggu pemasangan), 4 ONU, 27 link foto");
    expect(text).toContain(`Status dihitung per tanggal ${TODAY} (WIB)`);
    expect(text).toContain("Simulasi (dry-run, tidak disimpan)");
    expect(text).toContain("3 baru (2 kode aset sementara MIG-<SN>)");
    expect(text).toContain("password tidak diisi");
  });

  it("hasil yang dibatalkan karena error database disebut jelas", () => {
    const { issues, plan, result } = setup();
    const text = consoleSummary(plan, issues, { ...result, blocked: true });
    expect(text).toContain("DIBATALKAN");
    expect(markdownReport(plan, issues, { ...result, blocked: true }, { files: ["a.xlsx"], generatedAt: new Date(), pppoePassword: false })).toContain(
      "Mode: dibatalkan",
    );
  });

  it("laporan markdown: masalah per sel & tabel layanan tanpa nama/telepon/alamat", () => {
    const { issues, plan, result } = setup();
    const md = markdownReport(plan, issues, result, { files: ["database-uji.xlsx"], generatedAt: new Date("2026-06-15T01:00:00Z"), pppoePassword: true });
    expect(md).toContain("# Laporan migrasi pelanggan");
    expect(md).toContain("## Masalah data");
    expect(md).toMatch(/\| DB Pelanggan Active!AD11 \| 123131 \| Expired kosong/);
    expect(md).toContain("| 123112 | DB Pelanggan Active baris 9 | 100 Mbps | isolir | - | 2026-06-15 | 2026-06-15 |");
    expect(md).toContain("| MIG-ZTEG00000002* |");
    expect(md).toContain("diisi dari LEGACY_PPPOE_PASSWORD (disimpan terenkripsi)");
    expect(md).not.toContain("Pelanggan Contoh");
    expect(md).not.toContain("62812000000");
    expect(md).not.toContain("Jl. Contoh");
  });

  it("tanpa hasil (error di sheet): mode hanya pemeriksaan", () => {
    const { issues, plan } = setup();
    expect(markdownReport(plan, issues, null, { files: [], generatedAt: new Date(), pppoePassword: false })).toContain("Mode: hanya pemeriksaan data");
  });
});
