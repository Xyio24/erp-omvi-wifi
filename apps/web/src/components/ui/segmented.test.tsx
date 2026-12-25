import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SegmentedControl } from "./segmented";

describe("SegmentedControl", () => {
  it("tombol ber-aria-pressed; segmen berlabel satu angka tetap 44x44 di layar sentuh (R-03)", () => {
    const html = renderToString(
      <SegmentedControl
        label="Pilihan cepat jumlah periode"
        value="1"
        onChange={() => {}}
        options={["1", "2", "3", "6"].map((v) => ({ value: v, label: v }))}
      />,
    );
    expect(html).toContain('aria-label="Pilihan cepat jumlah periode"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    const buttons = [...html.matchAll(/<button[^>]*class="([^"]*)"/g)].map((m) => m[1]!.split(" "));
    expect(buttons).toHaveLength(4);
    for (const cls of buttons) {
      expect(cls).toContain("pointer-coarse:h-11");
      expect(cls).toContain("pointer-coarse:min-w-11");
    }
  });
});
