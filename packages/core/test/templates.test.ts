import { describe, expect, it } from "vitest";
import {
  DEFAULT_MESSAGE_TEMPLATES,
  TEMPLATE_VARIABLES,
  exampleTemplateValues,
  extractTemplateVariables,
  renderTemplate,
  unknownTemplateVariables,
} from "../src";

describe("mesin template", () => {
  it("mengganti variabel & melaporkan yang kosong", () => {
    const r = renderTemplate("Halo {{ nama }}, ID {{id_pelanggan}} {{x}}", { nama: "Budi", id_pelanggan: 111137 });
    expect(r.text).toBe("Halo Budi, ID 111137 {{x}}");
    expect(r.missing).toEqual(["x"]);
    expect(renderTemplate("A{{x}}B", {}, { onMissing: "empty" }).text).toBe("AB");
  });

  it("mendeteksi variabel tak dikenal (typo di editor)", () => {
    expect(unknownTemplateVariables("{{nama}} {{nmaa}}", ["nama"])).toEqual(["nmaa"]);
  });
});

describe("template default", () => {
  it("setiap template hanya memakai variabel yang terdaftar dan dideklarasikan", () => {
    const known = Object.keys(TEMPLATE_VARIABLES);
    for (const t of DEFAULT_MESSAGE_TEMPLATES) {
      const used = extractTemplateVariables(t.body);
      expect(unknownTemplateVariables(t.body, known), t.key).toEqual([]);
      expect([...used].sort(), t.key).toEqual([...t.variables].sort());
    }
  });

  it("kunci template unik", () => {
    const keys = DEFAULT_MESSAGE_TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("REMINDER_H0 (jatuh tempo hari ini) ada, terkirim otomatis/manual, dan tidak menyebut sisa hari", () => {
    const t = DEFAULT_MESSAGE_TEMPLATES.find((x) => x.key === "REMINDER_H0")!;
    expect(t.defaultMode).toBe("both");
    expect(t.audience).toBe("customer");
    const r = renderTemplate(t.body, exampleTemplateValues());
    expect(r.missing).toEqual([]);
    expect(r.text).toContain("jatuh tempo hari ini");
    expect(r.text).not.toContain("hari lagi");
  });

  it("konfirmasi bayar mereproduksi teks sheet Kasir", () => {
    const t = DEFAULT_MESSAGE_TEMPLATES.find((x) => x.key === "KONFIRMASI_BAYAR")!;
    const r = renderTemplate(t.body, exampleTemplateValues());
    expect(r.missing).toEqual([]);
    expect(r.text).toContain("*Konfirmasi Pembayaran Layanan Internet*\n\nPembayaran untuk layanan internet Anda telah kami terima pada tanggal 07 Des 2026");
    expect(r.text).toContain("Nominal : Rp 120.000\nPaket : 15 Mbps");
  });
});
