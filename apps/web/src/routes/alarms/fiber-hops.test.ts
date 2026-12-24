import { describe, expect, it } from "vitest";
import { alarmFiberHops } from "./fiber-hops";

describe("hop jalur serat alarm", () => {
  it("induk lalu alarm ini, dengan label topologi", () => {
    const hops = alarmFiberHops({ scopeType: "odp", scopeLabel: "ODP-A1" }, { scopeType: "pon", scopeLabel: "1/1/1" });
    expect(hops).toEqual([
      { label: "PON", value: "1/1/1" },
      { label: "ODP 1:8", value: "ODP-A1" },
    ]);
  });

  it("tanpa induk hanya satu hop", () => {
    expect(alarmFiberHops({ scopeType: "rk", scopeLabel: "RK-1" })).toEqual([{ label: "RK 1:8", value: "RK-1" }]);
  });

  it("tidak mengarang hop: lingkup tanpa label atau system dilewati", () => {
    expect(alarmFiberHops({ scopeType: "system", scopeLabel: null })).toEqual([]);
    expect(alarmFiberHops({ scopeType: "odp", scopeLabel: null }, { scopeType: "pon", scopeLabel: "1/1/1" })).toEqual([{ label: "PON", value: "1/1/1" }]);
  });
});
