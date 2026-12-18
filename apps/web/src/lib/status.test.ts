import { describe, expect, it } from "vitest";
import { MAP_PAINT, PALETTE } from "./palette";
import {
  ALARM_SEVERITY,
  DEVICE_MODE,
  FAMILY_CLASSES,
  FAMILY_GLYPH,
  glyphOf,
  ISOLATION_RESULT,
  LEDGER_FLAG,
  LEAD_STATUS,
  NETWORK_RESULT,
  ONU_PHASE,
  OPTICAL_LEVEL,
  odpCapacityStatus,
  OUTBOX_STATUS,
  PAYMENT_STATUS,
  resolveStatus,
  SERVICE_STATUS,
  stockStatus,
  TICKET_STATUS,
  WO_STATUS,
  type StatusMeta,
} from "./status";
import { STATUS_META, subscriptionColor, subscriptionMark } from "./utils";

const MAPS: Record<string, Record<string, StatusMeta>> = {
  SERVICE_STATUS,
  ONU_PHASE,
  OPTICAL_LEVEL,
  ALARM_SEVERITY,
  WO_STATUS,
  TICKET_STATUS,
  LEAD_STATUS,
  PAYMENT_STATUS,
  OUTBOX_STATUS,
  ISOLATION_RESULT,
  NETWORK_RESULT,
  LEDGER_FLAG,
};

describe("keluarga status", () => {
  it("setiap keluarga punya glyph sendiri (warna tidak pernah berdiri sendiri)", () => {
    const glyphs = ["success", "warning", "danger", "neutral"].map((f) => FAMILY_GLYPH[f as keyof typeof FAMILY_GLYPH]);
    expect(new Set(glyphs).size).toBe(4);
  });

  it("biru dan ungu tidak pernah menjadi warna status", () => {
    for (const [family, cls] of Object.entries(FAMILY_CLASSES)) {
      if (family === "info") continue;
      const all = Object.values(cls).join(" ");
      // text-on-primary (putih di atas isian padat) boleh; warna biru primary-* tidak
      expect(all, family).not.toMatch(/(?<!on-)primary|brand|purple|violet|chart/);
    }
  });

  it.each(Object.entries(MAPS))("%s hanya memakai keluarga status, bukan info", (_name, map) => {
    for (const [key, meta] of Object.entries(map)) {
      expect(["success", "warning", "danger", "neutral"], key).toContain(meta.family);
      expect(meta.label.trim(), key).not.toBe("");
    }
  });
});

describe("pemetaan domain (rencana 2.3)", () => {
  it("isolir abu tua bergembok, bukan merah", () => {
    expect(SERVICE_STATUS.isolated).toMatchObject({ label: "Isolir", family: "neutral", glyph: "lock" });
    expect(glyphOf(SERVICE_STATUS.isolated!)).toBe("lock");
    expect(glyphOf(SERVICE_STATUS.active!)).toBe(FAMILY_GLYPH.success);
  });

  it("status tidak dikenal tetap tampil dengan label mentah dan keluarga netral", () => {
    expect(resolveStatus(SERVICE_STATUS, "status_baru")).toEqual({ label: "status_baru", family: "neutral" });
    expect(resolveStatus(SERVICE_STATUS, null)).toEqual({ label: "Tidak diketahui", family: "neutral" });
    expect(resolveStatus(SERVICE_STATUS, "toString").label).toBe("toString");
  });

  it("kapasitas ODP: lebih dari 2 kosong sukses, 1-2 peringatan, penuh bahaya, tanpa data netral", () => {
    expect(odpCapacityStatus(5).family).toBe("success");
    expect(odpCapacityStatus(2).family).toBe("warning");
    expect(odpCapacityStatus(0)).toEqual({ label: "Penuh", family: "danger" });
    expect(odpCapacityStatus(null).family).toBe("neutral");
  });

  it("stok: habis, menipis, aman", () => {
    expect(stockStatus(0, 5).label).toBe("Habis");
    expect(stockStatus(3, 5).label).toBe("Menipis");
    expect(stockStatus(9, 5).label).toBe("Aman");
    expect(stockStatus(1, null).label).toBe("Aman");
  });

  it("bahasa mode perangkat", () => {
    expect(DEVICE_MODE.dry_run.sentence()).toBe("Simulasi: perintah dicatat, perangkat tidak diubah");
    expect(DEVICE_MODE.live.sentence("OLT Contoh")).toBe("LIVE: OLT Contoh diubah sungguhan");
    expect(DEVICE_MODE.unknown.label).toBe("Mode tidak diketahui");
  });
});

describe("peta lama: status tidak hanya dibedakan oleh warna", () => {
  it("Fasum berbeda dari Aktif dan Ditangguhkan berbeda dari Berhenti lewat tanda non-warna", () => {
    expect(STATUS_META.fasum!.color).toBe(STATUS_META.active!.color);
    expect(STATUS_META.fasum!.mark).not.toBe(STATUS_META.active!.mark);
    expect(STATUS_META.suspended!.color).toBe(STATUS_META.terminated!.color);
    expect(STATUS_META.suspended!.mark).not.toBe(STATUS_META.terminated!.mark);
  });

  it("setiap pasangan status yang berwarna sama punya tanda yang berbeda", () => {
    const keys = ["active", "isolated", "pending_install", "suspended", "terminated", "fasum"] as const;
    for (const a of keys) {
      for (const b of keys) {
        if (a >= b || STATUS_META[a]!.color !== STATUS_META[b]!.color) continue;
        expect(STATUS_META[a]!.mark, `${a} lawan ${b}`).not.toBe(STATUS_META[b]!.mark);
      }
    }
    // Berhenti dan Tanpa layanan sengaja satu tampilan (titik abu kecil di peta baru).
    expect(STATUS_META.none!.mark).toBe(STATUS_META.terminated!.mark);
  });

  it("subscriptionMark: fasum menang kecuali sudah berhenti", () => {
    expect(subscriptionMark("active", true)).toBe("outline");
    expect(subscriptionMark("active", false)).toBe("solid");
    expect(subscriptionMark("suspended", false)).toBe("ring");
    expect(subscriptionMark("terminated", true)).toBe("solid");
    expect(subscriptionMark("entah", false)).toBe("solid");
  });
});

describe("STATUS_META tetap sebagai adaptor tipis", () => {
  it("label dari SERVICE_STATUS, warna dari cat peta", () => {
    expect(STATUS_META.active).toEqual({ label: "Aktif", color: MAP_PAINT.customerActive, mark: "solid" });
    expect(STATUS_META.isolated!.color).toBe(PALETTE.markNeutral);
    expect(STATUS_META.fasum!.label).toBe("Fasum");
  });

  it("subscriptionColor: fasum memakai warna aktif kecuali berhenti; status tak dikenal jatuh ke none", () => {
    expect(subscriptionColor("active", true)).toBe(MAP_PAINT.customerActive);
    expect(subscriptionColor("terminated", true)).toBe(MAP_PAINT.customerTerminated);
    expect(subscriptionColor("entah", false)).toBe(STATUS_META.none!.color);
  });
});
