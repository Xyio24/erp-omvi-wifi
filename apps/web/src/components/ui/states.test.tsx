import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_TITLE, ForbiddenState } from "./states";

describe("ForbiddenState", () => {
  it("di dalam halaman: judul berupa paragraf, tidak menambah h1 kedua", () => {
    const html = renderToString(<ForbiddenState message="Pesan" />);
    expect(html).toContain(FORBIDDEN_TITLE);
    expect(html).not.toContain("<h1");
  });

  it("sebagai isi satu halaman penuh: judulnya h1 halaman (R-39)", () => {
    const html = renderToString(<ForbiddenState page message="Menu Work Order hanya untuk admin." />);
    expect(html.match(/<h1[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>.*Anda tidak punya akses ke halaman ini.*<\/h1>/);
  });
});
