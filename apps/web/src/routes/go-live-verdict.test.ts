import { describe, expect, it } from "vitest";
import { goLiveVerdict, READINESS_STATUS } from "./go-live-verdict";

const checks = [
  { label: "Data perusahaan", status: "ok" as const, required: true },
  { label: "Password PPPoE bersama", status: "pending" as const, required: true },
  { label: "Nomor admin", status: "warning" as const, required: true },
  { label: "Portal pelanggan", status: "pending" as const, required: false },
];

describe("putusan Kesiapan Go-Live", () => {
  it("belum siap: menyebut pemeriksaan wajib pertama yang belum", () => {
    const v = goLiveVerdict({ required: 3, warning: 1, blockers: 1, ready: false }, checks);
    expect(v.meta).toEqual({ label: "Belum siap go-live", family: "warning" });
    expect(v.sentence).toBe('1 dari 3 pemeriksaan wajib belum siap. Mulai dari "Password PPPoE bersama".');
  });

  it("siap dengan peringatan", () => {
    const v = goLiveVerdict({ required: 3, warning: 1, blockers: 0, ready: true }, checks.filter((c) => c.status !== "pending"));
    expect(v.meta.label).toBe("Siap dengan catatan");
    expect(v.sentence).toContain('Baca dulu "Nomor admin"');
  });

  it("siap penuh", () => {
    const v = goLiveVerdict({ required: 1, warning: 0, blockers: 0, ready: true }, [checks[0]!]);
    expect(v.meta).toEqual({ label: "Siap go-live", family: "success" });
  });

  it("status pemeriksaan memakai label inti", () => {
    expect(READINESS_STATUS.ok.label).toBe("Siap");
    expect(READINESS_STATUS.pending.family).toBe("neutral");
  });
});
