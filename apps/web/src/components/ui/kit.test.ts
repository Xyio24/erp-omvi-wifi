import { describe, expect, it } from "vitest";
import { formatPageTitle } from "../../lib/page-title";
import { confirmButtonLabel, DEFAULT_CONFIRM_LABEL, initialFocusTarget, type DialogItem } from "./confirm-dialog";
import { paginationRange } from "./data-display";
import { fiberPathHtml, portStripText } from "./fiber-path";

describe("judul halaman", () => {
  it("<judul> · OMVI ERP, atau nama aplikasi saja bila kosong", () => {
    expect(formatPageTitle("Pelanggan")).toBe("Pelanggan · OMVI ERP");
    expect(formatPageTitle("  ")).toBe("OMVI ERP");
    expect(formatPageTitle(null)).toBe("OMVI ERP");
  });
});

describe("konfirmasi", () => {
  const confirm = (opts: Extract<DialogItem, { kind: "confirm" }>["opts"]): DialogItem => ({ id: 1, kind: "confirm", opts, resolve: () => {} });

  it("konfirmasi destruktif memberi fokus awal ke Batal, biasa ke tombol setuju, prompt ke isian", () => {
    expect(initialFocusTarget(confirm({ title: "Hapus ODP Contoh?", destructive: true }))).toBe("cancel");
    expect(initialFocusTarget(confirm({ title: "Simpan?" }))).toBe("confirm");
    expect(initialFocusTarget({ id: 2, kind: "prompt", opts: { title: "Alasan", label: "Alasan" }, resolve: () => {} })).toBe("input");
  });

  it("mode LIVE menambah akhiran pada label tombol", () => {
    expect(confirmButtonLabel({})).toBe(DEFAULT_CONFIRM_LABEL);
    expect(confirmButtonLabel({ confirmLabel: "Isolir" })).toBe("Isolir");
    expect(confirmButtonLabel({ confirmLabel: "Isolir", mode: { live: true, device: "Router Contoh" } })).toBe("Isolir (LIVE)");
    expect(confirmButtonLabel({ confirmLabel: "Isolir", mode: { live: false, device: "OLT Contoh" } })).toBe("Isolir");
  });
});

describe("pagination", () => {
  it("rentang baris dalam bahasa Indonesia", () => {
    expect(paginationRange(1, 50, 312)).toBe("1-50 dari 312");
    expect(paginationRange(7, 50, 312)).toBe("301-312 dari 312");
    expect(paginationRange(1, 50, 0)).toBe("0 dari 0");
    expect(paginationRange(3, 1000, 2500)).toBe("2.001-2.500 dari 2.500");
  });
});

describe("jalur serat", () => {
  it("teks strip port selalu menyertai warna sel", () => {
    expect(portStripText({ used: [1, 2, 5], own: 5 })).toBe("Port 5 dari 8, 5 kosong");
    expect(portStripText({ used: [1, 2, 3] })).toBe("3 dari 8 terpakai, 5 kosong");
    expect(portStripText({ used: [1, 1, 9] })).toBe("1 dari 8 terpakai, 7 kosong");
  });

  it("HTML popup meng-escape label dan nilai, hop terakhir membawa gestur aksen", () => {
    const html = fiberPathHtml([
      { label: "OLT", value: "OLT-TSTM" },
      { label: "ODP", value: `<img src=x onerror="alert(1)">` },
    ]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain('aria-label="Jalur serat"');
    expect(html.match(/border-b-2 border-primary/g)).toHaveLength(1);
    expect(html.lastIndexOf("border-primary")).toBeGreaterThan(html.indexOf("OLT-TSTM"));
  });

  it("nada bahaya untuk alarm memakai teks merah tanpa garis aksen", () => {
    const html = fiberPathHtml([{ label: "ODP", value: "ODP-ABC-01" }], { tone: "danger" });
    expect(html).toContain("text-danger");
    expect(html).not.toContain("border-primary");
  });
});
