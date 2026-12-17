/**
 * Uji tampilan work order gelombang 7b: jalur serat dari data WO, tag status/prioritas/jenis, mode router di
 * panel validasi sebagai ModeChip (bukan lencana LIVE/Dry-run), judul kelompok kalimat biasa, dan foto
 * dengan width/height.
 */
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WoDetail, WoValidationEffects, WoValidationResult } from "../../lib/types";
import { woFiberHops, WoPriorityBadge, WoStatusBadge, woStatusMeta, WoTypeBadge } from "./shared";
import { EffectsList, ValidationMessageBlock, ValidationResultDialog } from "./validation-panel";

const topo = (t: Partial<WoDetail["topology"]>): WoDetail["topology"] => ({
  areaId: null,
  areaName: null,
  areaShortCode: null,
  rkId: null,
  rkCode: null,
  odpId: null,
  odpCode: null,
  ...t,
});

const sub = (odpCode: string | null, portNo: number | null): WoDetail["subscription"] => ({
  id: "s1",
  status: "active",
  pppoeUsername: "pelanggan.contoh",
  packageName: "Paket Uji",
  odpCode,
  portNo,
});

const effects = (over: Partial<WoValidationEffects> = {}): WoValidationEffects =>
  ({
    installDate: null,
    customer: { id: "c1", code: "TSTM0001", name: "Pelanggan Contoh" },
    activation: { psbDate: "2026-12-01", nextDueDate: "2027-01-01", isFasum: false, packageName: "Paket Uji" },
    payment: null,
    paymentNote: null,
    onu: [],
    topology: [],
    powerReadings: 0,
    photos: 0,
    stock: null,
    fees: [],
    network: null,
    review: [],
    notes: [],
    ...over,
  }) as WoValidationEffects;

describe("woFiberHops", () => {
  it("RK, ODP, dan port layanan menjadi rantai hop berurutan", () => {
    expect(woFiberHops({ topology: topo({ rkCode: "TSTM 1.3.7.1", odpCode: "TSTM 1.3.7.1.3" }), subscription: sub("TSTM 1.3.7.1.3", 5) })).toEqual([
      { label: "RK 1:8", value: "TSTM 1.3.7.1" },
      { label: "ODP 1:8", value: "TSTM 1.3.7.1.3" },
      { label: "Port", value: "5" },
    ]);
  });

  it("ODP diambil dari layanan bila topologi WO kosong; port tanpa ODP tidak ditampilkan", () => {
    expect(woFiberHops({ topology: topo({}), subscription: sub("ABC 1.1.1.1.2", 3) })).toEqual([
      { label: "ODP 1:8", value: "ABC 1.1.1.1.2" },
      { label: "Port", value: "3" },
    ]);
    expect(woFiberHops({ topology: topo({}), subscription: sub(null, 3) })).toBeNull();
  });

  it("tanpa data topologi tidak ada jalur (tidak ada angka karangan)", () => {
    expect(woFiberHops({ topology: topo({}), subscription: null })).toBeNull();
  });
});

describe("tag work order", () => {
  it("status memakai keluarga dari lib/status dan label dari core", () => {
    expect(woStatusMeta("submitted")).toEqual({ label: "Menunggu validasi", family: "warning" });
    const html = renderToString(<WoStatusBadge status="validated" />);
    expect(html).toContain("Tervalidasi");
    expect(html).toContain("bg-success-tint");
  });

  it("prioritas normal disembunyikan kecuali always; jenis tampil sebagai teks biasa, bukan tag", () => {
    expect(renderToString(<WoPriorityBadge priority="normal" />)).toBe("");
    expect(renderToString(<WoPriorityBadge priority="normal" always />)).toContain("Prioritas normal");
    expect(renderToString(<WoPriorityBadge priority="urgent" />)).toContain("bg-danger-tint");
    const type = renderToString(<WoTypeBadge type="psb" />);
    expect(type).not.toContain("rounded-chip");
    expect(type).toContain("text-ink-soft");
  });
});

describe("panel validasi", () => {
  it("mode router tampil sebagai ModeChip Simulasi atau LIVE, bukan lencana Dry-run", () => {
    const dry = renderToString(<EffectsList effects={effects({ network: { action: "sync_secret", mode: "dry_run", description: "Secret PPPoE dibuat" } })} />);
    expect(dry).toContain("Simulasi: Router");
    expect(dry).toContain("perangkat tidak diubah");
    expect(dry).not.toContain("Dry-run");
    const live = renderToString(<EffectsList effects={effects({ network: { action: "sync_secret", mode: "live", description: "Secret PPPoE dibuat" } })} />);
    expect(live).toContain("LIVE: Router");
    expect(live).toContain("bg-danger-strong");
  });

  it("judul kelompok efek kalimat biasa (tanpa uppercase) sebagai h3, teks E2E tetap", () => {
    const html = renderToString(
      <EffectsList
        effects={effects({
          payment: { amount: 150000, normalAmount: 150000, overridden: false, method: "cash", accountName: "Kas Tunai", periodStart: "2026-12-01", periodEnd: "2026-12-31", code: null },
        })}
      />,
    );
    expect(html).not.toContain("uppercase");
    expect(html).toContain("<h3");
    expect(html).toContain("Aktivasi layanan");
    expect(html).toContain("Pembayaran pertama");
  });

  it("pesan manual: Salin teks dan Buka WhatsApp sebagai tautan keluar", () => {
    const html = renderToString(<ValidationMessageBlock title="Pesan aktivasi untuk pelanggan" message={{ ok: true, mode: "manual", text: "Halo", waMeLink: "https://wa.me/6281200000701?text=Halo" }} />);
    expect(html).toContain("Pesan aktivasi untuk pelanggan");
    expect(html).toContain("Salin teks");
    expect(html).toContain('href="https://wa.me/6281200000701?text=Halo"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("kalimat setelah simpan diganti ModeChip per aksi router", () => {
    const result: WoValidationResult = {
      workOrderId: "w1",
      effects: effects(),
      afterCommit: { network: [{ action: "sync_secret", subscriptionId: "s1", mode: "dry_run", queued: true }], activationMessage: null, hooks: [] },
    };
    const html = renderToString(<ValidationResultDialog result={result} onClose={() => {}} />);
    expect(html).toContain("Aksi router diantrekan");
    expect(html).toContain("Simulasi: Router");
    expect(html).not.toContain("dry-run: hanya dicatat");
  });
});
