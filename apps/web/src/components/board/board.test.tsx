import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Board } from "./board";
import { PriorityTag, priorityMeta } from "./priority-tag";
import { mapQuery } from "./query-helpers";
import { Timeline } from "./timeline";
import { useListView, ViewToggle, type ListView } from "./view-toggle";

const lanes = [
  { key: "new", meta: { label: "Baru", family: "neutral" as const }, total: 5, items: [{ id: "a", name: "Pelanggan Contoh A" }, { id: "b", name: "Pelanggan Contoh B" }] },
  { key: "converted", meta: { label: "Terkonversi", family: "success" as const }, total: 0, items: [] },
];

function board(empty?: string, data = lanes) {
  return renderToString(
    <Board label="Papan lead" lanes={data} itemKey={(i) => i.id} renderItem={(i) => <a href={`/leads/${i.id}`}>{i.name}</a>} onShowMore={() => {}} empty={empty ? <p>{empty}</p> : undefined} />,
  );
}

describe("Board", () => {
  it("region berlabel yang bisa difokus, satu h2 per lajur berisi status dan jumlah", () => {
    const html = board();
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Papan lead"');
    expect(html).toContain('tabindex="0"');
    expect(html.match(/<h2 /g)).toHaveLength(2);
    expect(html).toContain("Baru");
    expect(html).toContain("Terkonversi");
  });

  it("wadah gulir menjadi acuan posisi, supaya teks sr-only di judul lajur tidak melebarkan dokumen (R-03)", () => {
    const region = board().match(/<div role="region"[^>]*class="([^"]*)"/)?.[1] ?? "";
    expect(region.split(" ")).toContain("relative");
    expect(region.split(" ")).toContain("overflow-x-auto");
  });

  it("kartu sebagai tautan di dalam daftar, lajur kosong menulis Kosong", () => {
    const html = board();
    expect(html).toContain('href="/leads/a"');
    expect(html).toContain("Pelanggan Contoh B");
    expect(html).toContain("Kosong");
  });

  it("kartu yang tidak muat diarahkan ke daftar dengan jumlah yang benar (tanpa em dash)", () => {
    const html = board();
    expect(html).toContain("Lihat <!-- -->3<!-- --> lainnya di daftar");
    expect(html).not.toContain(String.fromCharCode(0x2014));
  });

  it("semua lajur kosong: tampilkan keadaan kosong pemanggil", () => {
    const html = board("Belum ada lead", [{ ...lanes[1]! }]);
    expect(html).toContain("Belum ada lead");
    expect(html).not.toContain('role="region"');
  });
});

function ViewProbe({ view }: { view: ListView | undefined }) {
  return <span>{useListView(view)}</span>;
}

describe("Tampilan papan/daftar", () => {
  it("tombol dengan aria-pressed di grup Tampilan, bukan tablist", () => {
    const html = renderToString(<ViewToggle value="table" onChange={() => {}} />);
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Tampilan"');
    expect(html).not.toContain('role="tab"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
    expect(html).toContain("Daftar");
  });

  it("pilihan di URL dipakai apa adanya; tanpa pilihan, layar lebar (dan render server) memakai papan", () => {
    expect(renderToString(<ViewProbe view="table" />)).toContain("table");
    expect(renderToString(<ViewProbe view="board" />)).toContain("board");
    expect(renderToString(<ViewProbe view={undefined} />)).toContain("board");
  });
});

describe("PriorityTag", () => {
  it("prioritas normal disembunyikan kecuali always", () => {
    expect(renderToString(<PriorityTag priority="normal" label="Normal" />)).toBe("");
    expect(renderToString(<PriorityTag priority="normal" label="Normal" always />)).toContain("Prioritas normal");
  });

  it("mendesak = bahaya, tinggi = peringatan, rendah = netral", () => {
    expect(priorityMeta("urgent", "Mendesak").family).toBe("danger");
    expect(priorityMeta("high", "Tinggi").family).toBe("warning");
    expect(priorityMeta("low", "Rendah").family).toBe("neutral");
    expect(renderToString(<PriorityTag priority="urgent" label="Mendesak" />)).toContain("Prioritas mendesak");
  });
});

describe("Timeline", () => {
  it("daftar berurutan berlabel; titik dan garis hanya hiasan", () => {
    const html = renderToString(
      <Timeline
        label="Riwayat tiket"
        entries={[
          { key: 1, title: "Tiket dibuat", meta: "18 Des 2026 10.00 · sistem" },
          { key: 2, title: "Komentar", tags: <span>Internal</span>, body: "Catatan uji", meta: "18 Des 2026 11.00 · Admin Contoh" },
        ]}
      />,
    );
    expect(html).toContain('<ol aria-label="Riwayat tiket"');
    expect(html.match(/<li /g)).toHaveLength(2);
    expect(html).toContain("Catatan uji");
    expect(html).toContain('aria-hidden="true"');
  });
});

describe("mapQuery", () => {
  it("memetakan data dan mempertahankan keadaan memuat/galat", () => {
    const refetch = () => undefined;
    const loaded = mapQuery({ data: { technicians: [{ id: "t1" }] }, error: null, isPending: false, isError: false, refetch }, (d) => d.technicians);
    expect(loaded.data).toEqual([{ id: "t1" }]);
    expect(loaded.refetch).toBe(refetch);
    const failed = mapQuery<{ technicians: { id: string }[] }, { id: string }[]>({ data: undefined, error: new Error("x"), isPending: false, isError: true, refetch }, (d) => d.technicians);
    expect(failed.data).toBeUndefined();
    expect(failed.isError).toBe(true);
  });
});
