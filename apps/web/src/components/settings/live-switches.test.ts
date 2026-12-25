import { describe, expect, it } from "vitest";
import { liveSwitchState } from "./live-switches";

describe("saklar perangkat live", () => {
  it("tertutup: judul menyebut perangkat TIDAK diubah", () => {
    expect(liveSwitchState("router", false).title).toBe("Router TIDAK diubah");
    expect(liveSwitchState("olt", false).title).toBe("OLT TIDAK diubah");
    expect(liveSwitchState("acs", false).title).toBe("ONT lewat ACS TIDAK diubah");
    expect(liveSwitchState("router", false).sentence).toContain("simulasi");
  });

  it("terbuka: judul menyebut DIUBAH sungguhan dan hanya perangkat bermode live", () => {
    expect(liveSwitchState("router", true).title).toBe("Router dengan mode live DIUBAH sungguhan");
    expect(liveSwitchState("olt", true).sentence).toContain("Perangkat lain tetap simulasi");
    expect(liveSwitchState("acs", true).title).toBe("ONT DIUBAH sungguhan lewat ACS");
  });
});
