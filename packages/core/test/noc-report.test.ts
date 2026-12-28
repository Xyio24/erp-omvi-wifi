import { describe, expect, it } from "vitest";
import { DEFAULT_MESSAGE_TEMPLATES } from "../src/message-templates";
import { buildNocReportVariables, compareUptime, dataNotes, nocReportDedupeKey, NOC_REPORT_TEMPLATE_KEY, type NocReportFacts } from "../src/noc-report";
import { extractTemplateVariables, renderTemplate } from "../src/template";

const END = new Date("2026-12-28T09:00:00Z"); // 16.00 WIB

const facts = (patch: Partial<NocReportFacts> = {}): NocReportFacts => ({
  periodEnd: END,
  monitored: 480,
  uptimePct: 99.24,
  prevUptimePct: 98.9,
  now: { online: 470, offline: 8, noData: 2 },
  unstable: { count: 0, top: [] },
  longOffline: { count: 0, top: [] },
  alarms: { opened: { critical: 0, major: 0, minor: 0, info: 0 }, cleared: 0, openNow: 0, top: [] },
  optical: { measured: 450, warn: 0, crit: 0 },
  tickets: { opened: 0, stillOpen: 0 },
  data: { lastSampleAt: new Date(END.getTime() - 60_000), unreachableAlarms: 0 },
  ...patch,
});

describe("compareUptime", () => {
  it("naik, turun, sama, dan tanpa pembanding", () => {
    expect(compareUptime(99.2, 98.9)).toBe("naik 0,3 poin dari kemarin");
    expect(compareUptime(97.5, 99)).toBe("turun 1,5 poin dari kemarin");
    expect(compareUptime(99, 99.01)).toBe("sama dengan kemarin");
    expect(compareUptime(99, null)).toBe("belum ada pembanding");
    expect(compareUptime(null, 99)).toBe("belum ada pembanding");
  });
});

describe("buildNocReportVariables", () => {
  it("hari tenang: semua nilai terisi dan ringkas", () => {
    const v = buildNocReportVariables(facts());
    expect(v.lap_skor).toBe("99,2%");
    expect(v.lap_jam).toBe("16.00");
    expect(v.lap_tanggal).toContain("2026");
    expect(v.lap_gangguan).toBe("Tidak ada alarm baru\nSudah pulih: 0 | Masih terbuka: 0");
    expect(v.lap_tidak_stabil).toBe("Tidak ada.");
    expect(v.lap_redaman).toBe("semua 450 ONU terukur normal");
    expect(v.lap_tiket).toBe("0 dibuka, 0 masih terbuka");
    expect(v.lap_catatan).toBe("Data poller segar.");
  });

  it("hari bermasalah: alarm, pelanggan tidak stabil (hanya ID), redaman, tiket", () => {
    const v = buildNocReportVariables(
      facts({
        alarms: {
          opened: { critical: 1, major: 2, minor: 0, info: 0 },
          cleared: 2,
          openNow: 1,
          top: [{ title: "ODP-12 tidak terjangkau", affected: 14, durationMs: 190 * 60_000, open: true }],
        },
        unstable: { count: 3, top: [{ code: "111137", transitions: 14 }] },
        longOffline: { count: 1, top: [{ code: "111200", offlineHours: 17.6 }] },
        optical: { measured: 450, warn: 6, crit: 2 },
        tickets: { opened: 3, stillOpen: 1 },
      }),
    );
    expect(v.lap_gangguan).toContain("Alarm baru: 1 kritis, 2 mayor");
    expect(v.lap_gangguan).toContain("Sudah pulih: 2 | Masih terbuka: 1");
    expect(v.lap_gangguan).toContain("• ODP-12 tidak terjangkau: 14 pelanggan, 3 j 10 m, masih terbuka");
    expect(v.lap_tidak_stabil).toContain("Sering putus-nyambung: 3 pelanggan");
    expect(v.lap_tidak_stabil).toContain("111137 (14x)");
    expect(v.lap_tidak_stabil).toContain("Offline hampir sepanjang hari: 1 pelanggan");
    expect(v.lap_tidak_stabil).toContain("111200 (18 j)");
    expect(v.lap_redaman).toBe("2 kritis, 6 peringatan dari 450 ONU terukur");
    expect(v.lap_tiket).toBe("3 dibuka, 1 masih terbuka");
  });

  it("tanpa data sama sekali: skor 'belum ada data' dan catatan jelas, tidak ada nilai kosong", () => {
    const v = buildNocReportVariables(facts({ uptimePct: null, prevUptimePct: null, monitored: 0, data: { lastSampleAt: null, unreachableAlarms: 0 }, optical: { measured: 0, warn: 0, crit: 0 } }));
    expect(v.lap_skor).toBe("belum ada data");
    expect(v.lap_redaman).toBe("belum ada data redaman");
    expect(v.lap_catatan).toContain("Belum ada data dari poller");
    for (const [k, val] of Object.entries(v)) expect(val, k).not.toBe("");
  });

  it("tidak memuat nama atau nomor pelanggan", () => {
    const all = Object.values(buildNocReportVariables(facts({ unstable: { count: 1, top: [{ code: "111137", transitions: 8 }] } }))).join("\n");
    expect(all).not.toMatch(/\b08\d{8,}|\b628\d{8,}/);
  });
});

describe("dataNotes", () => {
  it("kosong bila data segar", () => {
    expect(dataNotes(facts())).toBe("");
  });
  it("memberi peringatan bila data poller basi", () => {
    const n = dataNotes(facts({ data: { lastSampleAt: new Date(END.getTime() - 50 * 60_000), unreachableAlarms: 0 } }));
    expect(n).toContain("⚠️");
    expect(n).toContain("15.10 WIB");
    expect(n).toContain("50 m lalu");
  });
  it("menyebut alarm perangkat tidak terjangkau", () => {
    expect(dataNotes(facts({ data: { lastSampleAt: new Date(END.getTime() - 60_000), unreachableAlarms: 2 } }))).toContain("2 alarm perangkat");
  });
});

describe("template LAPORAN_HARIAN_NOC", () => {
  const def = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.key === NOC_REPORT_TEMPLATE_KEY)!;

  it("ada, untuk grup NOC, dan variabelnya persis yang dipakai badan template", () => {
    expect(def.audience).toBe("noc_group");
    expect([...def.variables].sort()).toEqual(extractTemplateVariables(def.body).sort());
  });

  it("variabel dari buildNocReportVariables melengkapi template tanpa sisa", () => {
    const { text, missing } = renderTemplate(def.body, buildNocReportVariables(facts()), { onMissing: "keep" });
    expect(missing).toEqual([]);
    expect(text).toContain("Online 99,2% (naik 0,3 poin dari kemarin)");
    expect(text).not.toContain("{{");
  });
});

describe("nocReportDedupeKey", () => {
  it("satu kunci per tanggal untuk jadwal, kunci sendiri untuk tiap kirim manual", () => {
    expect(nocReportDedupeKey("schedule", "2026-12-28")).toBe("noc-report:2026-12-28");
    expect(nocReportDedupeKey("schedule", "2026-12-28", "x")).toBe("noc-report:2026-12-28");
    expect(nocReportDedupeKey("manual", "2026-12-28", "2026-12-28T09:01:02.000Z")).toBe("noc-report-manual:2026-12-28T09:01:02.000Z");
  });
});
