/**
 * Blok Grup WhatsApp di Pengaturan > WhatsApp. Diuji lewat render server dengan data yang sudah ada di cache
 * query (tanpa DOM): isi tiap grup, status, dan apa yang tampil menurut hak ubah.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WaTarget } from "../../lib/types";
import { WaGroupsCards } from "./wa-groups-card";

const target = (patch: Partial<WaTarget>): WaTarget => ({
  id: "11111111-1111-4111-8111-111111111111",
  key: "noc_group",
  name: "Grup NOC",
  chatId: null,
  active: true,
  isBuiltIn: true,
  ...patch,
});

function render(targets: WaTarget[] | undefined, canManage: boolean): string {
  const client = new QueryClient();
  if (targets) client.setQueryData(["wa-targets"], targets);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WaGroupsCards canManage={canManage} />
    </QueryClientProvider>,
  );
}

const NOC = target({ chatId: "120363000000000001@g.us" });
const TEKNISI = target({ id: "22222222-2222-4222-8222-222222222222", key: "technician_group", name: "Grup Teknisi", chatId: null });

describe("blok Grup WhatsApp", () => {
  it("menampilkan satu blok per grup dengan chat ID tersimpan dan statusnya", () => {
    const html = render([NOC, TEKNISI], true);
    expect(html).toContain("Grup WhatsApp NOC");
    expect(html).toContain("Grup WhatsApp teknisi");
    expect(html).toContain('value="120363000000000001@g.us"');
    expect(html).toContain("Terisi");
    expect(html).toContain("Belum diatur");
    expect(html).toContain('id="blok-wa_group_noc_group"');
    expect(html).toContain('id="blok-wa_group_technician_group"');
  });

  it("grup yang dinonaktifkan ditandai Nonaktif", () => {
    expect(render([{ ...NOC, active: false }, TEKNISI], true)).toContain("Nonaktif");
  });

  it("baris yang belum ada di database tetap tampil sebagai belum diatur", () => {
    const html = render([], true);
    expect(html.match(/Belum diatur/g)).toHaveLength(2);
  });

  it("bersih saat dibuka: tanpa bilah 'belum disimpan' dan tanpa daftar grup WAHA", () => {
    const html = render([NOC, TEKNISI], true);
    expect(html).not.toContain("Perubahan belum disimpan");
    expect(html).not.toContain("Mengambil grup dari WAHA");
  });

  it("yang berhak mengubah mendapat tombol Pilih bernama jelas per grup", () => {
    const html = render([NOC, TEKNISI], true);
    expect(html).toContain("Pilih grup dari daftar WAHA untuk Grup WhatsApp NOC");
    expect(html).toContain("Pilih grup dari daftar WAHA untuk Grup WhatsApp teknisi");
  });

  it("tanpa hak ubah: isian terkunci, tanpa tombol Pilih, dengan keterangan siapa yang boleh", () => {
    const html = render([NOC, TEKNISI], false);
    expect(html).toContain("disabled");
    expect(html).not.toContain("Pilih grup dari daftar WAHA");
    expect(html).toContain("Hanya Admin, NOC, Owner, dan Super Admin");
  });

  it("selama daftar dimuat menampilkan keadaan memuat, bukan blok kosong", () => {
    const html = render(undefined, true);
    expect(html).toContain("Memuat grup tujuan");
    expect(html).not.toContain("Grup WhatsApp NOC");
  });
});
