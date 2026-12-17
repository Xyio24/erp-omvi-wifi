import { describe, expect, it } from "vitest";
import { saveMessage } from "./settings-messages";

describe("saveMessage", () => {
  it("pengaturan biasa: hanya judul", () => {
    expect(saveMessage("Perusahaan", { name: "Contoh" })).toBe("Perusahaan disimpan");
    expect(saveMessage("Perusahaan", null)).toBe("Perusahaan disimpan");
  });

  it("WhatsApp: melaporkan jumlah pesan basi yang dibatalkan", () => {
    expect(saveMessage("WhatsApp (WAHA)", { autoEnabled: true, staleCancelled: 12 })).toContain("12 pesan Ditahan yang sudah basi dibatalkan");
    expect(saveMessage("WhatsApp (WAHA)", { autoEnabled: true, staleCancelled: 0 })).toContain("Tidak ada pesan Ditahan yang basi");
  });
});
