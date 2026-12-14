import { describe, expect, it } from "vitest";
import { escapeHtml } from "./theme";

describe("escapeHtml", () => {
  it("menetralkan tag dan atribut berbahaya di nama paket/area", () => {
    const out = escapeHtml(`<img src=x onerror="alert('x')">&`);
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain('"');
    expect(out).toBe("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;");
  });
  it("teks biasa tidak berubah", () => {
    expect(escapeHtml("Paket 20 Mbps")).toBe("Paket 20 Mbps");
  });
});
