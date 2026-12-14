import { describe, expect, it } from "vitest";
import { adminWhatsappLink, maskCustomerName, normalizeCustomerCode, phoneLast4, publicBill } from "../src";

describe("maskCustomerName", () => {
  it("menyamarkan kata pertama dan menyisakan inisial untuk kata berikutnya", () => {
    expect(maskCustomerName("Pelanggan Contoh")).toBe("Pe******n C.");
    expect(maskCustomerName("Budi Santoso Putra")).toBe("Bu*i S. P.");
  });
  it("tidak pernah mengembalikan nama utuh, termasuk nama pendek", () => {
    for (const name of ["Ani", "Bo", "X", "Siti Aminah"]) expect(maskCustomerName(name)).not.toBe(name);
    expect(maskCustomerName("Ani")).toBe("A*i");
    expect(maskCustomerName("Bo")).toBe("B*");
    expect(maskCustomerName("X")).toBe("X*");
  });
  it("nama kosong menjadi 'Pelanggan'; spasi ganda dirapikan; batas jumlah inisial", () => {
    expect(maskCustomerName("   ")).toBe("Pelanggan");
    expect(maskCustomerName(null)).toBe("Pelanggan");
    expect(maskCustomerName("  budi   santoso ")).toBe("bu*i S.");
    expect(maskCustomerName("A Bb Cc Dd Ee")).toBe("A* B. C. D.");
  });
});

describe("phoneLast4 & normalizeCustomerCode", () => {
  it("mengambil 4 digit terakhir dari nomor berformat apa pun", () => {
    expect(phoneLast4("0812-0000-1234")).toBe("1234");
    expect(phoneLast4("+62 812 0000 5678")).toBe("5678");
    expect(phoneLast4("123")).toBeNull();
    expect(phoneLast4(null)).toBeNull();
  });
  it("merapikan ID pelanggan", () => {
    expect(normalizeCustomerCode("  tstm-001 ")).toBe("TSTM-001");
  });
});

describe("publicBill", () => {
  const base = { packageName: "15 Mbps", packagePrice: 120_000, isFasum: false, status: "active", today: "2026-12-15" };
  it("layanan aktif sebelum jatuh tempo: tanpa tagihan", () => {
    expect(publicBill({ ...base, nextDueDate: "2027-01-10" })).toMatchObject({ amountDue: 0, state: "paid", daysLeft: 26, daysOverdue: 0 });
    expect(publicBill({ ...base, nextDueDate: "2026-12-17" })).toMatchObject({ amountDue: 0, state: "due_soon", daysLeft: 2 });
  });
  it("jatuh tempo hari ini atau lewat: tagihan satu periode + hari keterlambatan", () => {
    expect(publicBill({ ...base, nextDueDate: "2026-12-15" })).toMatchObject({ amountDue: 120_000, state: "overdue", daysOverdue: 0 });
    expect(publicBill({ ...base, nextDueDate: "2026-12-05" })).toMatchObject({ amountDue: 120_000, state: "overdue", daysOverdue: 10 });
  });
  it("layanan isolir selalu bertagihan, bahkan tanpa tanggal jatuh tempo", () => {
    expect(publicBill({ ...base, status: "isolated", nextDueDate: "2026-11-01" })).toMatchObject({ amountDue: 120_000, isolated: true, daysOverdue: 44 });
    expect(publicBill({ ...base, status: "isolated", nextDueDate: null })).toMatchObject({ amountDue: 120_000, state: "overdue" });
  });
  it("fasum tidak ditagih", () => {
    expect(publicBill({ ...base, isFasum: true, nextDueDate: null })).toMatchObject({ amountDue: 0, state: "fasum" });
  });
});

describe("adminWhatsappLink", () => {
  it("null bila nomor admin belum diatur", () => {
    expect(adminWhatsappLink("", "TSTM1", "OMVI")).toBeNull();
    expect(adminWhatsappLink(null, null, "OMVI")).toBeNull();
  });
  it("pesan memuat ID pelanggan bila diketahui, tanpa nama", () => {
    const url = new URL(adminWhatsappLink("6281200000001", "TSTM1", "OMVI NET")!);
    expect(url.origin + url.pathname).toBe("https://wa.me/6281200000001");
    expect(url.searchParams.get("text")).toContain("ID TSTM1");
    expect(new URL(adminWhatsappLink("6281200000001", null, "OMVI NET")!).searchParams.get("text")).not.toContain("ID ");
  });
});
