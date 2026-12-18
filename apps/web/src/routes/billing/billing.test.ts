import { describe, expect, it } from "vitest";
import { isolatedMeta, JOB_RUN_STATUS, overdueMeta } from "./status";

describe("penagihan: status memakai keluarga semantik", () => {
  it("job berjalan netral dengan jam (biru bukan status), selesai sukses, gagal bahaya", () => {
    expect(JOB_RUN_STATUS.running).toEqual({ label: "Berjalan", family: "neutral", glyph: "clock" });
    expect(JOB_RUN_STATUS.success.family).toBe("success");
    expect(JOB_RUN_STATUS.failed.family).toBe("danger");
  });

  it("lewat jatuh tempo: di bawah 7 hari peringatan, 7 hari atau lebih bahaya", () => {
    expect(overdueMeta(1)).toEqual({ label: "1 hari", family: "warning" });
    expect(overdueMeta(6).family).toBe("warning");
    expect(overdueMeta(7)).toEqual({ label: "7 hari", family: "danger" });
  });

  it("lama isolir: di bawah 6 bulan peringatan, 6 bulan atau lebih bahaya", () => {
    expect(isolatedMeta(4)).toEqual({ label: "4 bulan", family: "warning" });
    expect(isolatedMeta(6).family).toBe("danger");
  });
});
