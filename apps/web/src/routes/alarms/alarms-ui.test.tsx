import { DEFAULT_ALARM_SETTINGS } from "@omvi/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlarmStateTag, AlarmTypeBadge, SeverityBadge } from "./common";
import { alarmSettingsProblem } from "./settings-card";

describe("tag tingkat alarm", () => {
  it("kritis padat (merah, teks putih), mayor tint merah, minor dan info tint kuning; label tetap tertulis", () => {
    const critical = renderToStaticMarkup(<SeverityBadge severity="critical" />);
    expect(critical).toContain("bg-danger-strong");
    expect(critical).toContain("text-on-primary");
    expect(critical).toContain(">Kritis<");

    const major = renderToStaticMarkup(<SeverityBadge severity="major" />);
    expect(major).toContain("bg-danger-tint");
    expect(major).not.toContain("bg-danger-strong");
    expect(major).toContain(">Mayor<");

    for (const s of ["minor", "info"] as const) expect(renderToStaticMarkup(<SeverityBadge severity={s} />)).toContain("bg-warning-tint");
  });

  it("setiap tag punya glyph aria-hidden (status tidak hanya warna)", () => {
    expect(renderToStaticMarkup(<SeverityBadge severity="major" />)).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("keadaan: aktif bahaya, sudah di-ack netral, pulih sukses", () => {
    expect(renderToStaticMarkup(<AlarmStateTag clearedAt={null} ackAt={null} />)).toContain(">Aktif<");
    const acked = renderToStaticMarkup(<AlarmStateTag clearedAt={null} ackAt="2026-12-18T01:00:00.000Z" />);
    expect(acked).toContain(">Sudah di-ack<");
    expect(acked).toContain("bg-surface-sunken");
    expect(renderToStaticMarkup(<AlarmStateTag clearedAt="2026-12-18T02:00:00.000Z" ackAt={null} />)).toContain("bg-success-tint");
  });

  it("jenis alarm teks biasa, bukan tag berwarna", () => {
    const html = renderToStaticMarkup(<AlarmTypeBadge type="los" />);
    expect(html).toContain("LOS (putus optik)");
    expect(html).not.toContain("bg-");
  });
});

describe("validasi blok Pengaturan › Alarm NOC", () => {
  it("bawaan valid; angka di luar batas skema API ditolak dengan alasan tertulis", () => {
    expect(alarmSettingsProblem(DEFAULT_ALARM_SETTINGS)).toBeNull();
    expect(alarmSettingsProblem({ ...DEFAULT_ALARM_SETTINGS, correlationPercent: 40 })).toBe("Ambang korelasi (%): isi bilangan bulat 50 sampai 100");
    expect(alarmSettingsProblem({ ...DEFAULT_ALARM_SETTINGS, debounceCycles: 1.5 })).toMatch(/^Siklus sebelum alarm muncul/);
    expect(alarmSettingsProblem({ ...DEFAULT_ALARM_SETTINGS, autoTicketDelayMinutes: 0 })).toBeNull();
  });
});
