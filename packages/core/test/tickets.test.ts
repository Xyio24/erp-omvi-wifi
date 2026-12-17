import { describe, expect, it } from "vitest";
import {
  allowedTicketTransitions,
  assertTicketReopen,
  assertTicketTransition,
  canCreateWorkOrderFromTicket,
  canReopenTicket,
  canUseTickets,
  DEFAULT_SLA_HOURS,
  formatDuration,
  formatTicketCode,
  isSlaBreached,
  parseTicketCode,
  reopenDeadline,
  slaBadge,
  slaDueAt,
  slaRemainingMs,
  TICKET_STATUSES,
  ticketAvailableActions,
  ticketCounterKey,
  ticketPermissions,
  TicketTransitionError,
  ticketYymm,
  type TicketStatus,
} from "../src";

const H = 3_600_000;
const t0 = new Date("2026-12-15T03:00:00Z"); // 10:00 WIB

describe("nomor tiket", () => {
  it("YYMM memakai zona Asia/Jakarta (batas bulan)", () => {
    expect(ticketYymm(new Date("2026-12-15T03:00:00Z"))).toBe("2612");
    // 31 Des 17:30 UTC = 1 Jan 00:30 WIB
    expect(ticketYymm(new Date("2026-12-31T17:30:00Z"))).toBe("2701");
    expect(ticketYymm(new Date("2026-12-31T16:30:00Z"))).toBe("2612");
  });

  it("format, parse & kunci counter", () => {
    expect(formatTicketCode("2612", 1)).toBe("TKT-2612-0001");
    expect(formatTicketCode("2612", 12345)).toBe("TKT-2612-12345");
    expect(parseTicketCode("TKT-2612-0042")).toEqual({ yymm: "2612", seq: 42 });
    expect(parseTicketCode("WO-PSB-2612-0001")).toBeNull();
    expect(ticketCounterKey("2612")).toBe("ticket:2612");
    expect(() => formatTicketCode("26", 1)).toThrow();
    expect(() => formatTicketCode("2612", 0)).toThrow();
  });
});

describe("transisi status", () => {
  it("jalur normal yang sah", () => {
    const ok: [TicketStatus, TicketStatus][] = [
      ["open", "in_progress"],
      ["open", "waiting_customer"],
      ["in_progress", "waiting_customer"],
      ["waiting_customer", "in_progress"],
      ["in_progress", "open"],
      ["resolved", "closed"],
    ];
    for (const [a, b] of ok) expect(() => assertTicketTransition(a, b)).not.toThrow();
    for (const from of ["open", "in_progress", "waiting_customer"] as const) {
      expect(() => assertTicketTransition(from, "resolved", { note: "Sudah beres" })).not.toThrow();
      expect(() => assertTicketTransition(from, "cancelled", { note: "Ganda" })).not.toThrow();
    }
  });

  it("selesai & batal wajib catatan", () => {
    expect(() => assertTicketTransition("open", "resolved")).toThrow(/Catatan penyelesaian/);
    expect(() => assertTicketTransition("open", "resolved", { note: "  " })).toThrow(TicketTransitionError);
    expect(() => assertTicketTransition("open", "cancelled")).toThrow(/Alasan pembatalan/);
  });

  it("transisi tidak sah ditolak", () => {
    expect(() => assertTicketTransition("open", "closed")).toThrow(/tidak bisa diubah/);
    expect(() => assertTicketTransition("resolved", "in_progress")).toThrow(TicketTransitionError);
    expect(() => assertTicketTransition("closed", "open")).toThrow(TicketTransitionError);
    expect(() => assertTicketTransition("cancelled", "open")).toThrow(TicketTransitionError);
    expect(() => assertTicketTransition("open", "open")).toThrow(/sudah berstatus/);
    expect(allowedTicketTransitions("closed")).toEqual([]);
    expect(allowedTicketTransitions("cancelled")).toEqual([]);
  });

  it("buka lagi hanya dalam 7 hari sejak diselesaikan", () => {
    const resolvedAt = new Date("2026-12-10T03:00:00Z");
    const resolved = { status: "resolved" as const, resolvedAt };
    expect(reopenDeadline(resolvedAt).toISOString()).toBe("2026-12-17T03:00:00.000Z");
    expect(canReopenTicket(resolved, new Date("2026-12-17T03:00:00Z"))).toBe(true);
    expect(canReopenTicket(resolved, new Date("2026-12-17T03:00:01Z"))).toBe(false);
    expect(canReopenTicket({ status: "closed", resolvedAt }, new Date("2026-12-12T00:00:00Z"))).toBe(true);
    expect(canReopenTicket({ status: "open", resolvedAt: null }, t0)).toBe(false);
    expect(canReopenTicket({ status: "cancelled", resolvedAt }, t0)).toBe(false);
    expect(() => assertTicketReopen(resolved, new Date("2026-12-20T00:00:00Z"))).toThrow(/7 hari/);
    expect(() => assertTicketReopen({ status: "open", resolvedAt: null }, t0)).toThrow(/sudah selesai/);
  });

  it("setiap status punya daftar tujuan yang konsisten", () => {
    for (const s of TICKET_STATUSES) for (const to of allowedTicketTransitions(s)) expect(TICKET_STATUSES).toContain(to);
  });
});

describe("SLA", () => {
  it("batas waktu = jam SLA per prioritas, 24/7 (lintas malam & akhir pekan)", () => {
    expect(DEFAULT_SLA_HOURS).toEqual({ urgent: 4, high: 8, normal: 24, low: 72 });
    expect(slaDueAt(t0, "urgent").getTime() - t0.getTime()).toBe(4 * H);
    expect(slaDueAt(t0, "normal").toISOString()).toBe("2026-12-16T03:00:00.000Z");
    // Jumat 22:00 WIB + 72 jam = Senin 22:00 WIB
    const fri = new Date("2026-12-18T15:00:00Z");
    expect(slaDueAt(fri, "low").toISOString()).toBe("2026-12-21T15:00:00.000Z");
    expect(slaDueAt(t0, "high", { urgent: 1, high: 2, normal: 3, low: 4 }).getTime() - t0.getTime()).toBe(2 * H);
  });

  it("terlambat: berjalan & lewat batas, atau selesai setelah batas", () => {
    const due = slaDueAt(t0, "urgent"); // t0 + 4 jam
    const active = { status: "open" as const, slaDueAt: due, resolvedAt: null };
    expect(isSlaBreached(active, new Date(t0.getTime() + 3 * H))).toBe(false);
    expect(isSlaBreached(active, due)).toBe(false); // tepat di batas belum terlambat
    expect(isSlaBreached(active, new Date(due.getTime() + 1))).toBe(true);
    expect(isSlaBreached({ ...active, status: "waiting_customer" }, new Date(due.getTime() + H))).toBe(true);
    const onTime = { status: "resolved" as const, slaDueAt: due, resolvedAt: new Date(t0.getTime() + 2 * H) };
    expect(isSlaBreached(onTime, new Date(due.getTime() + 99 * H))).toBe(false);
    expect(isSlaBreached({ ...onTime, resolvedAt: new Date(due.getTime() + 1) }, t0)).toBe(true);
    expect(isSlaBreached({ status: "cancelled", slaDueAt: due, resolvedAt: null }, new Date(due.getTime() + H))).toBe(false);
    expect(isSlaBreached({ status: "open", slaDueAt: null, resolvedAt: null }, new Date(due.getTime() + H))).toBe(false);
  });

  it("sisa waktu hanya untuk tiket berjalan", () => {
    const due = slaDueAt(t0, "normal");
    expect(slaRemainingMs({ status: "open", slaDueAt: due, resolvedAt: null }, new Date(t0.getTime() + 20 * H))).toBe(4 * H);
    expect(slaRemainingMs({ status: "open", slaDueAt: due, resolvedAt: null }, new Date(t0.getTime() + 26 * H))).toBe(-2 * H);
    expect(slaRemainingMs({ status: "resolved", slaDueAt: due, resolvedAt: t0 }, t0)).toBeNull();
  });

  it("format durasi & badge", () => {
    expect(formatDuration(45 * 60_000)).toBe("45 m");
    expect(formatDuration(2 * H + 15 * 60_000)).toBe("2 j 15 m");
    expect(formatDuration(3 * H)).toBe("3 j");
    expect(formatDuration(26 * H)).toBe("1 h 2 j");
    expect(formatDuration(-90 * 60_000)).toBe("1 j 30 m");

    const base = { status: "open" as const, priority: "normal" as const, resolvedAt: null, slaDueAt: slaDueAt(t0, "normal") };
    expect(slaBadge(base, DEFAULT_SLA_HOURS, new Date(t0.getTime() + 2 * H))).toEqual({ tone: "ok", label: "Sisa 22 j" });
    // sisa <= 25% jam SLA (6 jam) = peringatan
    expect(slaBadge(base, DEFAULT_SLA_HOURS, new Date(t0.getTime() + 19 * H)).tone).toBe("warn");
    expect(slaBadge(base, DEFAULT_SLA_HOURS, new Date(t0.getTime() + 25 * H))).toEqual({ tone: "breach", label: "Terlambat 1 j" });
    expect(slaBadge({ ...base, status: "resolved", resolvedAt: t0 }, DEFAULT_SLA_HOURS, t0)).toEqual({ tone: "none", label: "-" });
    expect(slaBadge({ ...base, status: "resolved", resolvedAt: new Date(t0.getTime() + 30 * H) }, DEFAULT_SLA_HOURS, t0).tone).toBe("breach");
  });
});

describe("hak akses tiket", () => {
  it("per role", () => {
    for (const r of ["owner", "super_admin", "admin", "noc", "kasir"]) {
      const p = ticketPermissions([r]);
      expect(p).toMatchObject({ viewAll: true, manage: true });
    }
    const tek = ticketPermissions(["teknisi"]);
    expect(tek).toEqual({ viewAll: false, viewAssigned: true, manage: false });
    expect(canUseTickets(tek)).toBe(true);
    const sales = ticketPermissions(["sales"]);
    expect(canUseTickets(sales)).toBe(false);
    expect(canUseTickets(ticketPermissions([]))).toBe(false);
  });

  it("buat WO gangguan dari tiket: semua penangani termasuk kasir (keputusan owner #90), bukan teknisi/sales", () => {
    for (const r of ["owner", "super_admin", "admin", "noc", "kasir"]) expect(canCreateWorkOrderFromTicket([r]), r).toBe(true);
    for (const r of ["teknisi", "sales"]) expect(canCreateWorkOrderFromTicket([r]), r).toBe(false);
    expect(canCreateWorkOrderFromTicket([])).toBe(false);
  });

  it("aksi tersedia mengikuti status & hak", () => {
    const manage = ticketPermissions(["admin"]);
    const ctx = { status: "open" as const, resolvedAt: null, hasSubscription: true, hasActiveWorkOrder: false };
    expect(ticketAvailableActions(manage, ctx)).toMatchObject({ update: true, assign: true, comment: true, reopen: false, createWorkOrder: true });
    expect(ticketAvailableActions(manage, { ...ctx, hasActiveWorkOrder: true }).createWorkOrder).toBe(false);
    expect(ticketAvailableActions(manage, { ...ctx, hasSubscription: false }).createWorkOrder).toBe(false);
    const done = ticketAvailableActions(manage, { ...ctx, status: "resolved", resolvedAt: new Date() });
    expect(done).toMatchObject({ update: false, assign: false, comment: true, reopen: true, createWorkOrder: false });
    expect(done.transitions).toEqual(["closed"]);
    expect(ticketAvailableActions(manage, { ...ctx, status: "cancelled" }).comment).toBe(false);
    const tek = ticketAvailableActions(ticketPermissions(["teknisi"]), ctx);
    expect(tek).toEqual({ update: false, assign: false, comment: false, transitions: [], reopen: false, createWorkOrder: false });
  });
});
