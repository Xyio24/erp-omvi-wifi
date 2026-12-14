import { describe, expect, it } from "vitest";
import { groupTasks, taskGroupOf } from "./tasks";

const t = (code: string, scheduledDate: string | null, status = "assigned", priority = "normal") => ({ id: code, code, status, priority, scheduledDate });
const TODAY = "2026-12-15";

describe("Tugas Saya", () => {
  it("menentukan kelompok per tanggal & status", () => {
    expect(taskGroupOf({ status: "assigned", scheduledDate: "2026-12-14" }, TODAY)).toBe("overdue");
    expect(taskGroupOf({ status: "in_progress", scheduledDate: TODAY }, TODAY)).toBe("today");
    expect(taskGroupOf({ status: "assigned", scheduledDate: "2026-12-20" }, TODAY)).toBe("upcoming");
    expect(taskGroupOf({ status: "assigned", scheduledDate: null }, TODAY)).toBe("unscheduled");
    expect(taskGroupOf({ status: "submitted", scheduledDate: TODAY }, TODAY)).toBe("waiting");
  });

  it("mengurutkan kelompok dan isi: prioritas, tanggal, kode", () => {
    const groups = groupTasks(
      [t("C", TODAY), t("A", TODAY, "assigned", "urgent"), t("B", "2026-12-20"), t("D", null), t("E", TODAY, "submitted"), t("F", "2026-12-01")],
      TODAY,
    );
    expect(groups.map((g) => g.key)).toEqual(["overdue", "today", "upcoming", "unscheduled", "waiting"]);
    expect(groups.find((g) => g.key === "today")!.items.map((i) => i.code)).toEqual(["A", "C"]);
  });

  it("memakai status efektif (hasil diantrekan offline = menunggu validasi)", () => {
    const groups = groupTasks([t("A", TODAY, "in_progress")], TODAY, () => "submitted");
    expect(groups.map((g) => g.key)).toEqual(["waiting"]);
  });

  it("daftar kosong -> tanpa kelompok", () => {
    expect(groupTasks([], TODAY)).toEqual([]);
  });
});
