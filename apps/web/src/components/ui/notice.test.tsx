import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FAMILY_CLASSES } from "../../lib/status";
import { CommandBlock, DeviceNotice, TAP_LINK, type NoticeTone } from "./index";

describe("catatan dan blok perintah (kit)", () => {
  it("setiap nada catatan memakai tint keluarga status dan glyph aria-hidden, tidak warna saja", () => {
    for (const tone of ["warning", "danger", "info", "neutral", "success"] as NoticeTone[]) {
      const html = renderToStaticMarkup(<DeviceNotice tone={tone}>Catatan contoh</DeviceNotice>);
      expect(html, tone).toContain(FAMILY_CLASSES[tone].tag);
      expect(html, tone).toMatch(/<svg[^>]*aria-hidden="true"/);
      expect(html, tone).toContain("Catatan contoh");
    }
  });

  it("ikon pengganti dan role diteruskan", () => {
    const html = renderToStaticMarkup(
      <DeviceNotice tone="danger" role="alert" icon={<span data-ikon="ya" />}>
        Gagal
      </DeviceNotice>,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-ikon="ya"');
    expect(html).not.toMatch(/<svg/);
  });

  it("blok perintah bisa difokus, berlabel, dan memuat perintah per baris", () => {
    const html = renderToStaticMarkup(<CommandBlock label="Perintah OLT" commands={["show gpon onu state", "exit"]} />);
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Perintah OLT"');
    expect(html).toContain("show gpon onu state\nexit");
  });

  it("tautan teks kecil mencapai 44px di layar sentuh", () => {
    expect(TAP_LINK).toContain("pointer-coarse:min-h-11");
  });
});
