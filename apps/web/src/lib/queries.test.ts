import { describe, expect, it } from "vitest";
import { leadHistoryQuery, leadQuery, refetchUnless } from "./queries";
import { onuDeviceQuery, onuDevicesQuery, purchaseRequestQuery, purchaseRequestsQuery } from "./inventory";

describe("penyegaran setelah hapus (skipRefetch)", () => {
  it("tanpa skip: semua query di bawah prefix ikut disegarkan", () => {
    const keep = refetchUnless();
    expect(keep({ queryKey: onuDeviceQuery("a").queryKey })).toBe(true);
  });

  it("detail ONT yang dihapus dilewati, daftar dan detail lain tetap disegarkan", () => {
    const keep = refetchUnless([onuDeviceQuery("a").queryKey]);
    expect(keep({ queryKey: onuDeviceQuery("a").queryKey })).toBe(false);
    expect(keep({ queryKey: onuDeviceQuery("b").queryKey })).toBe(true);
    expect(keep({ queryKey: onuDevicesQuery({ page: 1 }).queryKey })).toBe(true);
  });

  it("detail RAB yang dihapus dilewati, daftar RAB tetap disegarkan", () => {
    const keep = refetchUnless([purchaseRequestQuery("r1").queryKey]);
    expect(keep({ queryKey: purchaseRequestQuery("r1").queryKey })).toBe(false);
    expect(keep({ queryKey: purchaseRequestsQuery({}).queryKey })).toBe(true);
  });

  it("prefix detail lead juga melewati riwayatnya (tanpa 404 dua kali)", () => {
    const keep = refetchUnless([leadQuery("l1").queryKey]);
    expect(keep({ queryKey: leadQuery("l1").queryKey })).toBe(false);
    expect(keep({ queryKey: leadHistoryQuery("l1").queryKey })).toBe(false);
    expect(keep({ queryKey: ["leads", "board"] })).toBe(true);
  });
});
