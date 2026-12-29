/**
 * Blok Grup WhatsApp di Pengaturan > WhatsApp. Diuji lewat render server dengan data yang sudah ada di cache
 * query (tanpa DOM): isi tiap grup, status, dan apa yang tampil menurut hak ubah.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api";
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

/** Atribut disabled sungguhan; kelas CSS "disabled:..." tidak ikut terhitung. */
const DISABLED_INPUT = /<input[^>]*\sdisabled(?:=""|[\s>])/g;

function renderError(error: Error): string {
  // Tanpa retryOnMount, hasil optimis query menganggapnya akan diambil ulang dan kembali ke keadaan memuat
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  client.getQueryCache().build(client, { queryKey: ["wa-targets"] }).setState({ status: "error", error, fetchStatus: "idle" });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WaGroupsCards canManage />
    </QueryClientProvider>,
  );
}

/** Potongan markup satu blok grup (dari id-nya sampai id blok berikutnya). */
function block(html: string, key: "noc_group" | "technician_group"): string {
  const start = html.indexOf(`id="blok-wa_group_${key}"`);
  expect(start, `blok ${key} ada`).toBeGreaterThanOrEqual(0);
  const next = html.indexOf(`id="blok-wa_group_`, start + 10);
  return html.slice(start, next === -1 ? undefined : next);
}

const NOC = target({ chatId: "120363000000000001@g.us" });
const TEKNISI = target({ id: "22222222-2222-4222-8222-222222222222", key: "technician_group", name: "Grup Teknisi", chatId: null });

describe("blok Grup WhatsApp", () => {
  it("menampilkan satu blok per grup dengan chat ID dan status milik blok itu sendiri", () => {
    const html = render([NOC, TEKNISI], true);
    expect(html).toContain("Grup WhatsApp NOC");
    expect(html).toContain("Grup WhatsApp teknisi");
    expect(block(html, "noc_group")).toContain('value="120363000000000001@g.us"');
    expect(block(html, "noc_group")).toContain("Terisi");
    expect(block(html, "noc_group")).not.toContain("Belum diatur");
    expect(block(html, "technician_group")).toContain("Belum diatur");
    expect(block(html, "technician_group")).not.toContain("120363000000000001");
  });

  it("grup yang dinonaktifkan ditandai Nonaktif hanya di bloknya", () => {
    const html = render([{ ...NOC, active: false }, TEKNISI], true);
    expect(block(html, "noc_group")).toContain("Nonaktif");
    expect(block(html, "technician_group")).not.toContain("Nonaktif");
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

  it("tanpa hak ubah: semua isian terkunci, tanpa tombol Pilih, dengan keterangan siapa yang boleh", () => {
    const html = render([NOC, TEKNISI], false);
    expect(html.match(DISABLED_INPUT)).toHaveLength(4);
    expect(html).not.toContain("Pilih grup dari daftar WAHA");
    expect(html).toContain("Hanya Admin, NOC, Owner, dan Super Admin");
    expect(render([NOC, TEKNISI], true).match(DISABLED_INPUT)).toBeNull();
  });

  it("selama daftar dimuat tiap blok tetap tampil dengan id dan judulnya (tujuan gulir tautan Go-Live)", () => {
    const html = render(undefined, true);
    expect(block(html, "noc_group")).toContain("Memuat grup tujuan");
    expect(block(html, "technician_group")).toContain("Memuat grup tujuan");
    expect(block(html, "noc_group")).toContain("Grup WhatsApp NOC");
    expect(block(html, "technician_group")).toContain("Grup WhatsApp teknisi");
  });

  it("galat memuat menampilkan pesan galat di tiap blok, bukan blok kosong", () => {
    const html = renderError(new ApiError("server mati", 500));
    expect(html.match(/Grup tujuan gagal dimuat/g)).toHaveLength(2);
    expect(block(html, "noc_group")).toContain("Grup WhatsApp NOC");
  });

  it("403 dari server menyembunyikan kedua blok", () => {
    expect(renderError(new ApiError("tidak boleh", 403))).toBe("");
  });
});
