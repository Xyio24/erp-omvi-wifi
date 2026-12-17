import { describe, expect, it } from "vitest";
import { stateChangeWindows } from "../src/services/noc-state-changes";

describe("stateChangeWindows", () => {
  it("naik bertahap dan selalu berakhir di jam yang diminta", () => {
    expect(stateChangeWindows(1)).toEqual([10, 60]);
    expect(stateChangeWindows(3)).toEqual([10, 60, 180]);
    expect(stateChangeWindows(24)).toEqual([10, 60, 360, 1440]);
    expect(stateChangeWindows(72)).toEqual([10, 60, 360, 1440, 4320]);
    expect(stateChangeWindows(48)).toEqual([10, 60, 360, 1440, 2880]);
  });
});
