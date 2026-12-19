import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PageHeader } from "./page-header";

describe("PageHeader", () => {
  it("h1 bisa menerima fokus lewat skrip (target returnFocus) tanpa masuk urutan Tab", () => {
    const html = renderToString(<PageHeader title="Detail work order" />);
    expect(html.match(/<h1[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*tabindex="-1"[^>]*>Detail work order<\/h1>/i);
  });
});
