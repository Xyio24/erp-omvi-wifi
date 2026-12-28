import { describe, expect, it } from "vitest";
import { blockDomId, DANGER_ZONE_ID, sectionDomId, SETTINGS_SECTIONS, settingsAnchorFor } from "./anchors";

describe("bagian Pengaturan (Q3b)", () => {
  it("tepat 8 bagian dengan urutan yang disetujui owner", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.title)).toEqual([
      "Perusahaan & merek",
      "Tagihan & isolir",
      "Paket layanan",
      "Jaringan & pengaman",
      "WhatsApp",
      "Pembayaran",
      "Inventaris",
      "Portal",
    ]);
  });

  it("id DOM aman dipakai sebagai jangkar", () => {
    expect(sectionDomId("perusahaan")).toBe("bagian-perusahaan");
    expect(blockDomId("payment_instructions")).toBe("blok-payment_instructions");
    expect(blockDomId("liveCharts.total")).toBe("blok-liveCharts-total");
  });
});

describe("tautan Kesiapan Go-Live ke blok Pengaturan", () => {
  it("label dari @omvi/core menunjuk ke blok yang ada", () => {
    expect(settingsAnchorFor("Pengaturan > Perusahaan")).toBe("blok-company");
    expect(settingsAnchorFor("Pengaturan > Cara pembayaran (halaman publik)")).toBe("blok-payment_instructions");
    expect(settingsAnchorFor("Pengaturan > Fee & cashback")).toBe("blok-commissions");
    expect(settingsAnchorFor("Pengaturan > MikroTik (aksi jaringan)")).toBe(DANGER_ZONE_ID);
    expect(settingsAnchorFor("Pengaturan > Isolir")).toBe("blok-isolation");
    expect(settingsAnchorFor("Pengaturan > Password PPPoE")).toBe("blok-pppoe");
    expect(settingsAnchorFor("Pengaturan > Poller NOC")).toBe("blok-noc");
    expect(settingsAnchorFor("Pengaturan > WhatsApp (WAHA)")).toBe("blok-whatsapp");
    expect(settingsAnchorFor("Pengaturan > Grup WhatsApp NOC")).toBe("blok-wa_group_noc_group");
    expect(settingsAnchorFor("Pengaturan > Grup WhatsApp teknisi")).toBe("blok-wa_group_technician_group");
    expect(settingsAnchorFor("Pengaturan > Portal pelanggan")).toBe("bagian-portal");
  });

  it("label lain tidak diberi jangkar", () => {
    expect(settingsAnchorFor("Router MikroTik")).toBeUndefined();
    expect(settingsAnchorFor("Pengaturan > Sesuatu yang baru")).toBeUndefined();
  });
});
