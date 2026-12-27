import { attachmentKindLabel, distanceMeters, isAttachmentKindAllowed, RESTRICTED_ATTACHMENT_KINDS } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { extractCustomers, legacyState, type PlannedCustomer } from "../src/customers/extract";
import { Issues, type Issue } from "../src/issues";
import { activeRow, customerWorkbooks, ODP1, ODP2, ODP3, TODAY, woRow, type CustomerFixtureOptions } from "../src/testing/customer-fixtures";
import { row, sheetTime, TEST_REFERENCE } from "../src/testing/fixtures";

function extract(opts?: CustomerFixtureOptions, today = TODAY) {
  const issues = new Issues();
  const plan = extractCustomers(customerWorkbooks(opts), issues, { today, reference: TEST_REFERENCE });
  const byCode = (code: string) => plan.customers.find((c) => c.code === code) as PlannedCustomer;
  const issueAt = (at: string, severity?: Issue["severity"]) => issues.list.filter((i) => i.at === at && (!severity || i.severity === severity));
  return { plan, issues, byCode, issueAt };
}

describe("ekstraksi pelanggan dari export sheet", () => {
  it("pelanggan aktif & WO terbaca; ID lama dipakai apa adanya", () => {
    const { plan, issues } = extract();
    expect(issues.list.filter((i) => i.severity === "error")).toEqual([]);
    expect(plan.customers.map((c) => [c.code, c.origin, c.status])).toEqual([
      ["123111", "active", "active"],
      ["123112", "active", "isolated"],
      ["123121", "active", "active"],
      ["123131", "active", "active"],
      ["123132", "wo", "pending_install"],
    ]);
    expect(plan.counts).toEqual({ activeRows: 4, workOrders: 2, odpPortIds: 4, payments: 3, stockOnts: 3 });
    expect(plan.today).toBe(TODAY);
    expect(plan.sheetPackages.map((p) => [p.name, p.price])).toContainEqual(["100 Mbps", 250000]);
    expect(plan.modemOptions.map((m) => m.value)).toEqual(["ZTE F670L - 5G", "ZTE F609 - V3", "Fiberhome HG6145F"]);
  });

  it("data pelanggan: telepon 62..., koordinat, closing, foto, redaman, kabel", () => {
    const c = extract().byCode("123111");
    expect(c).toMatchObject({
      name: "Pelanggan Contoh 1",
      phone: "6281200000001",
      address: "Jl. Contoh No. 1, Desa Uji",
      location: { lat: -6.1751, lng: 106.8271 },
      closingByLabel: "Sales",
      packageName: "30 Mbps",
      sheetPrice: 150000,
      odpCode: ODP1,
      odpPort: 1,
      areaShortCode: "TSTM",
      ponCode: "1.2.3",
      onuIndex: 1,
      txDbm: 2.1,
      rxDbm: -19.5,
      cableUsedM: 80,
      installerName: "Teknisi Uji",
      psbDate: "2026-01-15",
      lastPaidOn: "2026-06-10",
    });
    expect(c.activatedAt?.toISOString()).toBe("2026-01-14T17:00:00.000Z");
    expect(c.measuredAt?.toISOString()).toBe("2026-01-14T17:00:00.000Z");
    expect(c.attachments).toEqual([
      { owner: "customer", kind: "house", url: "https://drive.example/123111-rumah" },
      { owner: "subscription", kind: "cable_route", url: "https://drive.example/123111-jalur" },
      { owner: "subscription", kind: "ont", url: "https://drive.example/123111-modem" },
      { owner: "subscription", kind: "speedtest", url: "https://drive.example/123111-speedtest" },
      { owner: "subscription", kind: "power_reading", url: "https://drive.example/123111-redaman" },
    ]);
    expect(c.onu).toEqual({
      sn: "ZTEG00000001",
      modelText: "ZTE F670L - 5G",
      stockModel: "ZTE F670L - 5G",
      assetCode: "F670L-001",
      receivedAt: "2026-01-02",
      issuedAt: "2026-01-15",
    });
  });

  it("foto pelanggan aktif & WO memakai jenis pemilik dan jenis lampiran yang dikenal aturan lampiran", () => {
    const { plan } = extract();
    const photos = plan.customers.flatMap((c) => c.attachments);
    expect(new Set(plan.customers.filter((c) => c.attachments.length).map((c) => c.origin))).toEqual(new Set(["active", "wo"]));
    for (const a of photos) {
      // Jenis tak dikenal tidak bisa dihapus admin dan labelnya tampil sebagai kunci Inggris mentah
      expect(isAttachmentKindAllowed(a.owner, a.kind), `${a.owner}/${a.kind}`).toBe(true);
      expect(attachmentKindLabel(a.kind)).not.toBe(a.kind);
    }
  });

  describe("status layanan mengikuti rumus sheet lama", () => {
    it("Expired setelah hari ini -> aktif, jatuh tempo = Expired", () => {
      expect(extract().byCode("123111")).toMatchObject({ status: "active", isFasum: false, nextDueDate: "2026-07-10", isolatedSince: null });
    });

    it("Expired = hari ini -> isolir sejak Expired", () => {
      expect(extract().byCode("123112")).toMatchObject({ status: "isolated", isFasum: false, nextDueDate: "2026-06-15", isolatedSince: "2026-06-15" });
    });

    it("Expired sebelum hari ini -> isolir; lewat 3 bulan -> kandidat cabut", () => {
      const { byCode, issueAt } = extract({ active: { "123111": { AD: sheetTime("2026-02-01T00:00:00") } } });
      expect(byCode("123111")).toMatchObject({ status: "isolated", nextDueDate: "2026-02-01", isolatedSince: "2026-02-01" });
      expect(issueAt("DB Pelanggan Active!AD8", "warning")[0]?.message).toMatch(/masa isolir 3 bulan/);
    });

    it('Expired "-" -> FASUM: aktif, tidak ditagih, tanpa jatuh tempo', () => {
      const { byCode, issueAt } = extract();
      expect(byCode("123121")).toMatchObject({ status: "active", isFasum: true, nextDueDate: null, isolatedSince: null, sheetPrice: null });
      expect(issueAt("DB Pelanggan Active!AD10")).toEqual([]);
    });

    it("Expired kosong -> FASUM dengan peringatan; status sheet yang berbeda dilaporkan", () => {
      const { byCode, issueAt } = extract();
      expect(byCode("123131")).toMatchObject({ status: "active", isFasum: true, nextDueDate: null });
      expect(issueAt("DB Pelanggan Active!AD11", "warning")[0]?.message).toMatch(/Expired kosong/);
      expect(issueAt("DB Pelanggan Active!AE11", "warning")[0]?.message).toMatch(/dianggap FASUM/);
    });

    it("status dihitung ulang terhadap tanggal hari ini (WIB)", () => {
      const later = extract(undefined, "2026-07-10");
      expect(later.byCode("123111")).toMatchObject({ status: "isolated", isolatedSince: "2026-07-10" });
      const earlier = extract(undefined, "2026-06-14");
      expect(earlier.byCode("123112")).toMatchObject({ status: "active", isolatedSince: null, nextDueDate: "2026-06-15" });
    });

    it("legacyState: serial angka, teks tanggal Indonesia, penanda FASUM", () => {
      expect(legacyState(46218, TODAY)).toEqual({ kind: "dated", expired: "2026-07-15", isolated: false });
      expect(legacyState("15/Juni/2026", TODAY)).toEqual({ kind: "dated", expired: "2026-06-15", isolated: true });
      expect(legacyState("FASUM", TODAY)).toEqual({ kind: "fasum", blank: false });
      expect(legacyState("  ", TODAY)).toEqual({ kind: "fasum", blank: true });
      expect(legacyState("besok", TODAY)).toMatchObject({ kind: "error" });
    });
  });

  it("WO menunggu pemasangan: tanpa jatuh tempo; SN, model & redaman teks terbaca", () => {
    const { byCode, issues } = extract();
    const wo = byCode("123132");
    expect(wo).toMatchObject({
      origin: "wo",
      status: "pending_install",
      isFasum: false,
      nextDueDate: null,
      activatedAt: null,
      psbDate: "2026-06-20",
      closingByLabel: "Admin",
      packageName: "7 Mbps",
      onuIndex: 5,
      txDbm: 2.05,
      rxDbm: -18.4,
      cableUsedM: 60,
    });
    expect(wo.onu).toMatchObject({ sn: "ZTEG00000005", modelText: "Fiberhome HG6145F", assetCode: null });
    // WO yang ID-nya sudah ada di DB Pelanggan Active, dan WO tanpa ID, dilewati
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "info", at: "WO.Pasng Baru!J9", ref: "123111" }));
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "WO.Pasng Baru!J10" }));
  });

  it("ONU: kode aset dari MASTER, model cadangan dari INPUT DATA ONT, SN tanpa stok", () => {
    const { byCode, issueAt } = extract();
    expect(byCode("123112").onu).toMatchObject({ sn: "ZTEG00000002", modelText: "ZTE F609 - V3", assetCode: null, stockModel: null });
    expect(issueAt("DB Pelanggan Active!L9", "info")[0]?.message).toMatch(/MIG-ZTEG00000002/);
    expect(byCode("123121").onu).toMatchObject({ sn: "ZTEG00000003", modelText: null, stockModel: "ZTE F609 - V3", assetCode: null });
    expect(byCode("123131").onu).toBeNull();
    expect(issueAt("DB Pelanggan Active!L11", "warning")[0]?.message).toMatch(/SN ONU kosong/);
  });

  it("tanpa export STOCK BARANG semua ONU memakai kode sementara", () => {
    const { byCode, issues } = extract({ withoutStock: true });
    expect(byCode("123111").onu).toMatchObject({ assetCode: null, stockModel: null });
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", message: expect.stringMatching(/STOCK BARANG tidak ditemukan/) }));
  });

  it("status stok ONT yang tidak cocok & Versi Modem berbeda dengan stok dilaporkan", () => {
    const { issueAt } = extract({ active: { "123111": { L: "ZTEG00000009", K: "ZTE F609 - V3" } } });
    expect(issueAt("MASTER DB ONT!E4", "warning")[0]?.message).toMatch(/seharusnya Keluar/);
    expect(issueAt("DB Pelanggan Active!K8", "warning")[0]?.message).toMatch(/berbeda dengan model di stok/);
  });

  it("koordinat: lintang tanpa minus diperbaiki, Plus Code memakai referensi, luar Indonesia dikosongkan", () => {
    const { byCode, issueAt } = extract({
      active: { "123111": { D: "RRFH+9F Gambir, Jakarta" }, "123112": { D: "48.8566,2.3522" } },
    });
    const flipped = byCode("123131");
    expect(flipped.location?.lat).toBeCloseTo(-6.1771, 6);
    expect(issueAt("DB Pelanggan Active!D11", "warning")[0]?.message).toMatch(/tanpa tanda minus/);
    expect(distanceMeters(byCode("123111").location!, { lat: -6.176512, lng: 106.828734 })).toBeLessThan(15);
    expect(issueAt("DB Pelanggan Active!D8", "info")).toHaveLength(1);
    expect(byCode("123112").location).toBeNull();
    expect(byCode("123112").locationRaw).toBe("48.8566,2.3522");
  });

  it("cek silang DB ODP: pelanggan tanpa port & port tanpa pelanggan", () => {
    const { issueAt } = extract();
    expect(issueAt("DB Pelanggan Active!J11", "warning")[0]?.message).toMatch(/Pelanggan tanpa port/);
    expect(issueAt("WO.Pasng Baru!O8", "warning")[0]?.message).toMatch(/Pelanggan tanpa port/);
    expect(issueAt("DB ODP!AF11", "warning")[0]?.message).toMatch(/Port tanpa pelanggan: ID 123133/);
  });

  it("cek silang DB ODP: port dicatat untuk ID lain, atau ID dicatat di port lain -> error", () => {
    const other = extract({ odpOverrides: { [ODP1]: { AE: 123119 } } });
    expect(other.issueAt("DB Pelanggan Active!J9", "error")[0]?.message).toMatch(/untuk ID 123119, bukan 123112/);

    const moved = extract({ odpOverrides: { [ODP1]: { AE: null }, [ODP2]: { AF: 123112 } } });
    expect(moved.issueAt("DB Pelanggan Active!J9", "error")[0]?.message).toMatch(/TSTM 1\.2\.3\.1\.2 port 3/);
  });

  it("nama & nomor telepon ganda -> peringatan", () => {
    const { issueAt, issues } = extract({ active: { "123121": { B: "pelanggan contoh 1" } } });
    expect(issueAt("DB Pelanggan Active!B10", "warning")[0]?.message).toMatch(/Nama pelanggan sama dengan ID 123111/);
    expect(issueAt("DB Pelanggan Active!E11", "warning")[0]?.message).toMatch(/Nomor telepon sama dengan ID 123111/);
    expect(issues.hasErrors).toBe(false);
  });

  it("tanggal mencurigakan: Expired tahun 2028, PSB di masa depan, bayar setelah Expired", () => {
    const { issueAt } = extract({
      active: {
        "123111": { AD: sheetTime("2028-07-10T00:00:00"), AC: sheetTime("2026-06-10T00:00:00") },
        "123112": { V: sheetTime("2026-09-01T00:00:00"), AC: sheetTime("2026-06-20T00:00:00") },
      },
    });
    expect(issueAt("DB Pelanggan Active!AD8", "warning")[0]?.message).toMatch(/lebih dari setahun ke depan/);
    expect(issueAt("DB Pelanggan Active!V9", "warning")[0]?.message).toMatch(/di masa depan/);
    expect(issueAt("DB Pelanggan Active!AD9", "warning")[0]?.message).toMatch(/lebih awal dari tanggal PSB/);
    expect(issueAt("DB Pelanggan Active!AC9").map((i) => i.message)).toEqual(
      expect.arrayContaining([expect.stringMatching(/di masa depan/), expect.stringMatching(/setelah Expired/)]),
    );
  });

  it("cek silang LOG Payment & Registrasi Customer PSB", () => {
    const { issueAt } = extract({ active: { "123111": { AC: sheetTime("2026-06-01T00:00:00") } } });
    expect(issueAt("LOG Payment!B11", "warning")[0]?.message).toMatch(/ID 999991 punya 1 pembayaran/);
    expect(issueAt("DB Pelanggan Active!AC8", "warning")[0]?.message).toMatch(/berbeda dengan pembayaran terakhir/);
    expect(issueAt("Registrasi Customer PSB!P10", "warning")[0]?.message).toMatch(/berbeda dengan PON/);
    expect(issueAt("Registrasi Customer PSB!O11", "warning")[0]?.message).toMatch(/ID 777771 tidak ada/);
    expect(issueAt("Registrasi Customer PSB!P9")).toEqual([]);
  });

  it("program cashback dari form pemasangan dicocokkan lewat nomor telepon", () => {
    const { byCode, issueAt } = extract();
    expect(byCode("123112").cashbackProgram).toBe("Cashback 3 bulan");
    expect(byCode("123121").cashbackProgram).toBeNull();
    expect(issueAt("F. Pem Baru!K2")).toEqual([]); // baris contoh tanpa Timestamp dilewati
    expect(issueAt("F. Pem Baru!K4", "info")).toHaveLength(1);
    expect(issueAt("F. Pem Baru!K5", "warning")[0]?.message).toMatch(/tidak bisa dicocokkan/);
    expect(issueAt("F. Pem Baru!K6")).toEqual([]);
  });

  describe("error yang menghentikan migrasi", () => {
    const errorsAt = (opts: CustomerFixtureOptions) => extract(opts).issues.list.filter((i) => i.severity === "error").map((i) => i.at);

    it("ID pelanggan kosong / bukan angka, nama atau paket kosong", () => {
      expect(errorsAt({ active: { "123111": { G: "ABC" } } })).toEqual(["DB Pelanggan Active!G8"]);
      expect(errorsAt({ active: { "123111": { B: null } } })).toEqual(["DB Pelanggan Active!B8"]);
      expect(errorsAt({ active: { "123111": { F: "-" } } })).toEqual(["DB Pelanggan Active!F8"]);
      expect(errorsAt({ extraActive: [row({ B: "Pelanggan Contoh 7", I: ODP3, J: 5 })] })).toEqual(["DB Pelanggan Active!G13"]);
    });

    it("kode ODP tidak dikenali atau nomor port di luar 1-8", () => {
      expect(errorsAt({ active: { "123111": { I: "TSTM 1.2.3.1" } } })).toEqual(["DB Pelanggan Active!I8"]);
      expect(errorsAt({ active: { "123111": { I: null } } })).toEqual(["DB Pelanggan Active!I8"]);
      expect(errorsAt({ active: { "123111": { J: 9 } } })).toEqual(["DB Pelanggan Active!J8"]);
    });

    it("tanggal Expired tidak terbaca", () => {
      expect(errorsAt({ active: { "123111": { AD: "segera" } } })).toEqual(["DB Pelanggan Active!AD8"]);
    });

    it("ID ganda, port ganda, nomor ONU ganda di PON yang sama, SN ganda", () => {
      expect(errorsAt({ extraActive: [activeRow(123111, ODP3, 3, 7, { L: "ZTEG00000007", M: 7 })] })).toContain("DB Pelanggan Active!G13");
      expect(errorsAt({ extraActive: [activeRow(123139, ODP1, 1, 7, { L: "ZTEG00000007", M: 7 })] })).toContain("DB Pelanggan Active!J13");
      expect(errorsAt({ extraActive: [activeRow(123133, ODP3, 3, 7, { L: "ZTEG00000007", M: 1 })] })).toEqual(["DB Pelanggan Active!M13"]);
      expect(errorsAt({ extraActive: [activeRow(123133, ODP3, 3, 7, { L: "ZTEG00000001", M: 7 })] })).toEqual(["DB Pelanggan Active!L13"]);
    });

    it("WO tanpa ID hanya peringatan; WO dengan port bentrok tetap error", () => {
      expect(errorsAt({ extraWo: [woRow(null, ODP3, 6, 8)] })).toEqual([]);
      expect(errorsAt({ extraWo: [woRow(123134, ODP3, 2, 8)] })).toEqual(["WO.Pasng Baru!O11"]);
    });

    it("struktur kolom berubah -> berhenti sebelum membaca data", () => {
      expect(() => extract({ brokenActiveHeader: true })).toThrow(/Struktur DB Pelanggan Active berubah: F7/);
    });
  });

  it("nilai tidak valid dikosongkan dengan peringatan, bukan error", () => {
    const { byCode, issueAt, issues } = extract({
      active: { "123111": { E: "12345", M: "abc", N: "-20..40", O: "rusak", L: "belum ada", U: -5 } },
    });
    const c = byCode("123111");
    expect(c).toMatchObject({ phone: null, onuIndex: null, txDbm: -20.4, rxDbm: null, onu: null, cableUsedM: null });
    for (const col of ["E8", "M8", "N8", "O8", "L8", "U8"]) expect(issueAt(`DB Pelanggan Active!${col}`).length).toBeGreaterThan(0);
    expect(issues.hasErrors).toBe(false);
  });

  it("baris kosong diabaikan; ODP2 & ODP3 tetap terbaca", () => {
    const { plan } = extract();
    expect(new Set(plan.customers.map((c) => c.odpCode))).toEqual(new Set([ODP1, ODP2, ODP3]));
  });

  describe("WO yang belum divalidasi dianggap aktif sejak tanggal PSB", () => {
    const woAt = (psb: string | null, cycleDays?: number) => {
      const issues = new Issues();
      const books = customerWorkbooks({ wo: { "123132": { L: psb ? sheetTime(`${psb}T00:00:00`) : null } } });
      const plan = extractCustomers(books, issues, { today: TODAY, reference: TEST_REFERENCE, ...(cycleDays ? { cycleDays } : {}) });
      return { wo: plan.customers.find((c) => c.code === "123132") as PlannedCustomer, issues };
    };

    it("PSB sudah lewat tetapi belum jatuh tempo -> aktif, jatuh tempo = PSB + 30 hari", () => {
      const { wo, issues } = woAt("2026-06-01");
      expect(wo).toMatchObject({
        origin: "wo",
        status: "active",
        isFasum: false,
        psbDate: "2026-06-01",
        nextDueDate: "2026-07-01",
        isolatedSince: null,
      });
      expect(wo.activatedAt?.toISOString()).toBe("2026-05-31T17:00:00.000Z"); // 2026-06-01 00:00 WIB
      expect(issues.list).toContainEqual(
        expect.objectContaining({ severity: "info", at: "WO.Pasng Baru!L8", ref: "123132", message: expect.stringMatching(/AKTIF sejak PSB 2026-06-01; jatuh tempo 2026-07-01/) }),
      );
    });

    it("jatuh tempo sudah lewat atau tepat hari ini -> aturan isolir biasa", () => {
      expect(woAt("2026-04-01").wo).toMatchObject({ status: "isolated", nextDueDate: "2026-05-01", isolatedSince: "2026-05-01" });
      // PSB 2026-05-16 + 30 hari = 2026-06-15 = hari ini -> isolir (sama seperti Expired = hari ini)
      expect(woAt("2026-05-16").wo).toMatchObject({ status: "isolated", isolatedSince: "2026-06-15" });
      expect(woAt("2026-05-17").wo).toMatchObject({ status: "active", nextDueDate: "2026-06-16" });
    });

    it("siklus tagihan mengikuti pengaturan", () => {
      // PSB 2026-06-10 + 14 hari = 2026-06-24 (dengan 30 hari: 2026-07-10)
      expect(woAt("2026-06-10", 14).wo).toMatchObject({ status: "active", nextDueDate: "2026-06-24" });
      expect(woAt("2026-06-10").wo).toMatchObject({ status: "active", nextDueDate: "2026-07-10" });
    });

    it("tanpa tanggal PSB atau PSB di masa depan tetap menunggu pemasangan", () => {
      const none = woAt(null);
      expect(none.wo).toMatchObject({ status: "pending_install", nextDueDate: null, activatedAt: null });
      expect(none.issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "WO.Pasng Baru!L8" }));
      const future = woAt("2026-06-20");
      expect(future.wo).toMatchObject({ status: "pending_install", nextDueDate: null, activatedAt: null, psbDate: "2026-06-20" });
      expect(future.issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "WO.Pasng Baru!L8", message: expect.stringMatching(/masa depan/) }));
    });
  });

  describe("pilihan Versi Modem (tab Bank Name)", () => {
    const withOptions = (...options: string[]) => {
      const books = customerWorkbooks();
      const bank = books.das.sheets.get("Bank Name")!;
      for (const o of options) bank.push(row({ C: o }));
      const issues = new Issues();
      const plan = extractCustomers(books, issues, { today: TODAY, reference: TEST_REFERENCE });
      return { plan, issues };
    };

    it("pilihan yang tampak seperti serial number diperingatkan (salah isi data)", () => {
      const { issues } = withOptions("ZTEGD1DA11A0", "ZTE F672Y", "HG8145V5");
      const warned = issues.list.filter((i) => i.severity === "warning" && i.at.startsWith("Bank Name!"));
      expect(warned).toEqual([expect.objectContaining({ at: "Bank Name!C7", message: expect.stringMatching(/serial number/) })]);
    });

    it("model yang dikenal tidak diperingatkan", () => {
      const { issues } = withOptions();
      expect(issues.list.filter((i) => i.at.startsWith("Bank Name!"))).toEqual([]);
    });
  });

  describe("foto KTP dari form pemasangan (F. Pem Baru)", () => {
    it("dimigrasi sebagai lampiran pelanggan jenis KTP yang dikenal aturan lampiran", () => {
      const { byCode, issueAt } = extract();
      const ktp = (code: string) => byCode(code).attachments.filter((a) => a.kind === "ktp");
      expect(ktp("123112")).toEqual([{ owner: "customer", kind: "ktp", url: "https://drive.google.com/open?id=ktp-contoh-2" }]);
      // Jawaban cashback "Tidak" tidak menghalangi foto KTP diambil
      expect(ktp("123121")).toEqual([{ owner: "customer", kind: "ktp", url: "https://drive.google.com/open?id=ktp-contoh-3" }]);
      expect(isAttachmentKindAllowed("customer", "ktp")).toBe(true);
      expect(RESTRICTED_ATTACHMENT_KINDS.ktp).toBeDefined();
      expect(issueAt("F. Pem Baru!H4", "info")).toHaveLength(1);
      expect(issueAt("F. Pem Baru!H2")).toEqual([]); // baris contoh tanpa Timestamp dilewati
    });

    it("KTP tanpa pelanggan yang cocok atau bukan tautan diperingatkan, tidak dimigrasi", () => {
      const { byCode, plan, issueAt } = extract();
      expect(issueAt("F. Pem Baru!H5", "warning")[0]?.message).toMatch(/Foto KTP tidak bisa dicocokkan/);
      expect(issueAt("F. Pem Baru!H7", "warning")[0]?.message).toMatch(/bukan tautan/);
      expect(byCode("123111").attachments.some((a) => a.kind === "ktp")).toBe(false);
      expect(plan.customers.flatMap((c) => c.attachments).filter((a) => a.kind === "ktp")).toHaveLength(2);
    });
  });
});
