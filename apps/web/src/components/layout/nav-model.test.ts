import { describe, expect, it } from "vitest";
import type { StaffRole } from "../../lib/types";
import { NAV_ICONS } from "../ui/icons";
import { activeNavTo, ALL_NAV_ITEMS, initials, NAV, navTitleFor, visibleNav } from "./nav-model";

const labels = (roles: StaffRole[]) => visibleNav(roles).flatMap((g) => g.items.map((i) => i.label));

describe("menu utama", () => {
  it("urutan dan isi menu tetap (spec 01 memakai label yang sama)", () => {
    expect(ALL_NAV_ITEMS.map((i) => i.label)).toEqual([
      "Dashboard",
      "Pelanggan",
      "Lead & Sales",
      "Work Order",
      "Menunggu Validasi",
      "Tiket",
      "Inbox WhatsApp",
      "Tugas Saya",
      "Aplikasi Teknisi (HP)",
      "Kasir",
      "Penagihan",
      "Keuangan",
      "Inventaris",
      "Laporan",
      "Topologi FTTH",
      "Peta Jaringan",
      "NOC",
      "Alarm",
      "Provisioning ONU",
      "Perangkat ACS",
      "Router MikroTik",
      "Voucher Hotspot",
      "Rekonsiliasi MikroTik",
      "Pesan WhatsApp",
      "Template Pesan",
      "Pegawai & Akses",
      "Pengaturan",
      "Status Server",
      "Kesiapan Go-Live",
      "Impor Data",
      "Bantuan",
    ]);
  });

  it("Impor Data hanya terlihat oleh owner dan super admin (permintaan owner; sama dengan requireRole() di API)", () => {
    expect(labels(["owner"])).toContain("Impor Data");
    expect(labels(["super_admin"])).toContain("Impor Data");
    expect(labels(["owner", "admin"])).toContain("Impor Data");
    for (const role of ["admin", "kasir", "noc", "sales", "teknisi"] as const) expect(labels([role]), role).not.toContain("Impor Data");
    expect(labels([])).not.toContain("Impor Data");
    // Letaknya di grup Sistem, setelah Kesiapan Go-Live dan sebelum Bantuan (Bantuan tetap paling bawah)
    const sistem = NAV.find((g) => g.section === "Sistem")!.items.map((i) => i.label);
    expect(sistem.indexOf("Impor Data")).toBe(sistem.indexOf("Kesiapan Go-Live") + 1);
    expect(sistem.at(-1)).toBe("Bantuan");
    expect(NAV_ICONS["/impor-data"].why).toMatch(/\.$/);
  });

  it("setiap tujuan menu punya ikon dengan alasan (R-04)", () => {
    for (const item of ALL_NAV_ITEMS) expect(NAV_ICONS[item.to].why.length).toBeGreaterThan(5);
  });

  it("predikat peran sama dengan keputusan owner #130/#153 (spec 01)", () => {
    expect(labels(["kasir"])).toEqual([
      "Dashboard",
      "Pelanggan",
      "Tiket",
      "Inbox WhatsApp",
      "Kasir",
      "Penagihan",
      "Keuangan",
      "Laporan",
      "Topologi FTTH",
      "Peta Jaringan",
      "Voucher Hotspot",
      "Pesan WhatsApp",
      "Bantuan",
    ]);
    expect(labels(["sales"])).toEqual(["Dashboard", "Pelanggan", "Lead & Sales", "Work Order", "Topologi FTTH", "Peta Jaringan", "Bantuan"]);
    expect(labels(["teknisi"])).toEqual([
      "Dashboard",
      "Pelanggan",
      "Work Order",
      "Tiket",
      "Tugas Saya",
      "Aplikasi Teknisi (HP)",
      "Inventaris",
      "Topologi FTTH",
      "Peta Jaringan",
      "Bantuan",
    ]);
    for (const hidden of ["Template Pesan", "Pegawai & Akses", "Pengaturan"]) {
      for (const role of ["kasir", "sales", "teknisi"] as const) expect(labels([role])).not.toContain(hidden);
    }
    const owner = labels(["owner"]);
    expect(owner).not.toContain("Tugas Saya");
    expect(owner).toHaveLength(ALL_NAV_ITEMS.length - 2);
  });

  it("grup tanpa item terlihat dibuang", () => {
    const groups = visibleNav([], [{ section: "Kosong", items: [{ to: "/kasir", label: "Kasir", visible: () => false }] }, NAV[0]!]);
    expect(groups.map((g) => g.section)).toEqual(["Utama"]);
  });
});

describe("item menu aktif (awalan terpanjang)", () => {
  const items = ALL_NAV_ITEMS;
  it("Menunggu Validasi tidak ikut menyalakan Work Order", () => {
    expect(activeNavTo("/work-orders/validation", items)).toBe("/work-orders/validation");
    expect(activeNavTo("/work-orders", items)).toBe("/work-orders");
    expect(activeNavTo("/work-orders/1b2c", items)).toBe("/work-orders");
    expect(activeNavTo("/work-orders/new", items)).toBe("/work-orders");
  });
  it("Dashboard hanya cocok persis; NOC tidak menyala di Alarm", () => {
    expect(activeNavTo("/", items)).toBe("/");
    expect(activeNavTo("/customers/abc", items)).toBe("/customers");
    expect(activeNavTo("/noc/alarms", items)).toBe("/noc/alarms");
    expect(activeNavTo("/noc", items)).toBe("/noc");
    expect(activeNavTo("/kasir/riwayat", items)).toBe("/kasir");
    expect(activeNavTo("/kasirku", items)).toBeNull();
    expect(activeNavTo("/tidak-ada", items)).toBeNull();
  });
  it("hanya item yang terlihat yang bisa aktif", () => {
    expect(activeNavTo("/work-orders/validation", items.filter((i) => i.to !== "/work-orders/validation"))).toBe("/work-orders");
  });
  it("judul cadangan tab peramban dari menu", () => {
    expect(navTitleFor("/customers/abc")).toBe("Pelanggan");
    expect(navTitleFor("/")).toBe("Dashboard");
    expect(navTitleFor("/tidak-ada")).toBeNull();
  });
});

describe("inisial akun", () => {
  it("dua huruf dari dua kata pertama", () => {
    expect(initials("Admin Contoh")).toBe("AC");
    expect(initials("kasir")).toBe("K");
    expect(initials("  ")).toBe("?");
    expect(initials("Pelanggan Contoh Satu")).toBe("PC");
  });
});
