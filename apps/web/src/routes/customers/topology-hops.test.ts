import { describe, expect, it } from "vitest";
import { ISOLATION_RESULT, NETWORK_RESULT } from "../../lib/status";
import type { IsolationEventRow } from "../../lib/types";
import { statusChangeTouchesRouter } from "./dialogs";
import { canCorrectDueDate } from "./due-date-correction";
import { canCreatePortalLink } from "./portal-login-link";
import { dueNote } from "./shared";
import { stickyScrollPadding, TOP_BAR_PX } from "./sticky-padding";
import { fiberHops, fiberPathText, routerLabel, routerMode } from "./topology-hops";

const TOPO = { ponCode: "PON 1/1/1", rkCode: "TSTM 1.3.7.1", odpCode: "TSTM 1.3.7.1.3", portNo: 5 };

describe("fiberHops", () => {
  it("PON, RK 1:8, ODP 1:8, port bila lengkap", () => {
    expect(fiberHops(TOPO)).toEqual([
      { label: "PON", value: "PON 1/1/1" },
      { label: "RK 1:8", value: "TSTM 1.3.7.1" },
      { label: "ODP 1:8", value: "TSTM 1.3.7.1.3" },
      { label: "Port", value: "5" },
    ]);
  });

  it("hanya hop yang datanya ada; port tanpa ODP tidak ditampilkan", () => {
    expect(fiberHops({ ponCode: null, rkCode: null, odpCode: null, portNo: 3 })).toEqual([]);
    expect(fiberHops({ ponCode: null, rkCode: "ABC 1", odpCode: "ABC 1.2", portNo: null }).map((h) => h.label)).toEqual(["RK 1:8", "ODP 1:8"]);
  });

  it("teks ringkas untuk pembaca layar", () => {
    expect(fiberPathText(TOPO)).toBe("PON PON 1/1/1, RK TSTM 1.3.7.1, ODP TSTM 1.3.7.1.3, port 5");
    expect(fiberPathText({ ponCode: null, rkCode: null, odpCode: null, portNo: null })).toBe("");
  });
});

describe("routerMode", () => {
  it("tanpa data atau tanpa router = tidak diketahui (tidak mengaku simulasi)", () => {
    for (const data of [undefined, null, { olts: [], routers: [], anyLive: false }]) {
      const m = routerMode(data);
      expect(m.mode).toBe("unknown");
      expect(m.live).toBe(false);
      expect(m.device).toBeNull();
    }
  });

  it("semua router simulasi = dry_run", () => {
    const one = routerMode({ olts: [], routers: [{ id: "r1", name: "Utama", liveMode: false }], anyLive: false });
    expect(one).toMatchObject({ mode: "dry_run", live: false, device: "Router Utama" });
    const two = routerMode({
      olts: [],
      routers: [
        { id: "r1", name: "Utama", liveMode: false },
        { id: "r2", name: "Cadangan", liveMode: false },
      ],
      anyLive: false,
    });
    expect(two).toMatchObject({ mode: "dry_run", device: "Semua router" });
  });

  it("satu router LIVE saja sudah membuat aksi dianggap LIVE (konservatif)", () => {
    const m = routerMode({
      olts: [{ id: "o1", name: "OLT A", effectiveMode: "dry_run" }],
      routers: [
        { id: "r1", name: "Router Utama", liveMode: true },
        { id: "r2", name: "Cadangan", liveMode: false },
      ],
      anyLive: true,
    });
    expect(m).toMatchObject({ mode: "live", live: true, device: "Router Utama" });
    expect(m.sentence).toMatch(/sungguhan/);
  });

  it("label router tidak berulang", () => {
    expect(routerLabel("Router Utama")).toBe("Router Utama");
    expect(routerLabel("router-1")).toBe("router-1");
    expect(routerLabel("Utama")).toBe("Router Utama");
  });
});

describe("hasil aksi router (status.ts)", () => {
  it("setiap hasil riwayat isolir punya label; audit network.* memakai peta yang sama", () => {
    const results: IsolationEventRow["result"][] = ["ok", "failed", "skipped", "dry_run"];
    for (const r of results) expect(ISOLATION_RESULT[r]?.label).toBeTruthy();
    expect(ISOLATION_RESULT.failed!.family).toBe("danger");
    expect(ISOLATION_RESULT.dry_run!.label).toBe("Simulasi");
    expect(NETWORK_RESULT).toBe(ISOLATION_RESULT);
  });
});

describe("aturan aksi profil", () => {
  it("perubahan status yang mengirim perintah ke router", () => {
    expect(statusChangeTouchesRouter("active", "")).toBe(false);
    expect(statusChangeTouchesRouter("active", "active")).toBe(false);
    expect(statusChangeTouchesRouter("active", "isolated")).toBe(true);
    expect(statusChangeTouchesRouter("isolated", "active")).toBe(true);
    expect(statusChangeTouchesRouter("suspended", "terminated")).toBe(true);
    expect(statusChangeTouchesRouter("pending_install", "active")).toBe(true);
    expect(statusChangeTouchesRouter("pending_install", "terminated")).toBe(false);
  });

  it("koreksi jatuh tempo hanya owner/super admin, layanan berbayar aktif atau isolir", () => {
    expect(canCorrectDueDate(true, { isFasum: false, status: "active" })).toBe(true);
    expect(canCorrectDueDate(true, { isFasum: false, status: "isolated" })).toBe(true);
    expect(canCorrectDueDate(false, { isFasum: false, status: "active" })).toBe(false);
    expect(canCorrectDueDate(true, { isFasum: true, status: "active" })).toBe(false);
    expect(canCorrectDueDate(true, { isFasum: false, status: "suspended" })).toBe(false);
  });

  it("link login portal: owner, super admin, admin, kasir", () => {
    expect(canCreatePortalLink(["kasir"])).toBe(true);
    expect(canCreatePortalLink(["admin", "noc"])).toBe(true);
    expect(canCreatePortalLink(["noc", "teknisi", "sales"])).toBe(false);
    expect(canCreatePortalLink([])).toBe(false);
  });

  it("keterangan jatuh tempo selalu ada di samping warna", () => {
    expect(dueNote("overdue", "2026-12-18", "2026-12-15")).toBe("lewat 3 hari");
    expect(dueNote("overdue", "2026-12-18", "2026-12-18")).toBe("hari ini");
    expect(dueNote("soon", "2026-12-18", "2026-12-20")).toBe("H-2");
    expect(dueNote("ok", "2026-12-18", "2027-01-18")).toBeNull();
    expect(dueNote("overdue", "2026-12-18", null)).toBeNull();
  });
});

describe("stickyScrollPadding", () => {
  it("bilah atas halaman ditambah bilah kaca 56px, bilah bawah hanya tingginya sendiri, plus jarak 8px", () => {
    expect(stickyScrollPadding(70, "top")).toBe(TOP_BAR_PX + 78);
    expect(stickyScrollPadding(68.4, "bottom")).toBe(76);
    expect(stickyScrollPadding(-5, "bottom")).toBe(8);
  });
});
