/**
 * Alur 9: alarm NOC. Sampel status ONU sintetis (LOS massal pada satu ODP) disisipkan oleh helper, lalu mesin alarm
 * NYATA (apps/worker/src/alarm-engine.ts) dijalankan dengan jam terkendali (src/scenarios/alarms.ts): tanpa menunggu
 * waktu sungguhan dan tanpa poller/SNMP/OLT. Hasil dilihat di halaman Alarm, tiket otomatis, dan status peta.
 */
import { expect, test } from "@playwright/test";
import { ALARM_CUSTOMER_COUNT, ALARM_ODP_INDEX } from "../src/fixtures";
import { apiAs, fixtures, helper, loginUI, query } from "../src/support";

test("LOS massal satu ODP: satu alarm ODP + anak ONU, tiket otomatis setelah jeda, peta, lalu pulih", async ({ page }) => {
  const fx = fixtures();
  const odp = fx.odps[ALARM_ODP_INDEX]!;
  const subscriptionIds = Array.from({ length: ALARM_CUSTOMER_COUNT }, (_, i) => fx.customers[`alarm${i + 1}`]!.subscriptionId);
  const scenario = (phase: "reset" | "raise" | "delay" | "clear", base?: number) => helper<{ base: number }>("alarm-scenario", { phase, subscriptionIds, base });

  scenario("reset");

  // --- 1. Siklus 0..3: setelah debounce muncul SATU alarm ODP dengan 5 anak (belum ada tiket) ---
  const { base } = scenario("raise");
  const open = await query<{ id: string; scope_type: string; scope_id: string; parent_alarm_id: string | null; ticket_id: string | null }>(
    "select id, scope_type, scope_id, parent_alarm_id, ticket_id from alarms where cleared_at is null",
  );
  const roots = open.filter((a) => a.parent_alarm_id === null);
  expect(roots).toHaveLength(1);
  expect(roots[0]!.scope_type).toBe("odp");
  expect(roots[0]!.scope_id).toBe(odp.id);
  expect(open.filter((a) => a.parent_alarm_id === roots[0]!.id)).toHaveLength(ALARM_CUSTOMER_COUNT);
  expect(roots[0]!.ticket_id).toBeNull();

  await loginUI(page, "noc", { path: "/noc/alarms" });
  await expect(page.getByRole("heading", { name: "Alarm NOC" })).toBeVisible();
  const title = `ODP ${odp.code} terputus (LOS massal)`;
  await expect(page.getByRole("button", { name: title })).toBeVisible();
  await expect(page.getByText(`${ALARM_CUSTOMER_COUNT} alarm di bawahnya`)).toBeVisible();
  await expect(page.getByText(`${ALARM_CUSTOMER_COUNT} pelanggan`)).toBeVisible();
  // Hanya alarm akar yang tampil di daftar; anak ONU muncul saat baris dibuka
  await page.getByRole("button", { name: "Buka alarm di bawahnya" }).click();
  for (let i = 1; i <= ALARM_CUSTOMER_COUNT; i++) await expect(page.getByRole("button", { name: new RegExp(fx.customers[`alarm${i}`]!.code) })).toBeVisible();

  // --- 2. Siklus 4..8: lewat jeda tiket otomatis (5 menit) -> tiket untuk alarm akar ---
  scenario("delay", base);
  const [root] = await query<{ ticket_id: string | null }>("select ticket_id from alarms where id = $1", [roots[0]!.id]);
  expect(root!.ticket_id).not.toBeNull();
  const [ticket] = await query<{ code: string; channel: string; status: string }>("select code, channel, status from tickets where id = $1", [root!.ticket_id]);
  expect(ticket!.channel).toBe("alarm");
  expect(["open", "in_progress"]).toContain(ticket!.status);
  // Tiket yang sama dipakai alarm anak (satu tiket per gangguan)
  const withTicket = await query("select 1 from alarms where cleared_at is null and ticket_id = $1", [root!.ticket_id]);
  expect(withTicket.length).toBeGreaterThanOrEqual(1 + ALARM_CUSTOMER_COUNT);
  expect(await query("select 1 from tickets where channel = 'alarm' and status in ('open','in_progress')")).toHaveLength(1);

  await page.reload();
  await expect(page.getByRole("link", { name: ticket!.code })).toBeVisible();

  // --- 3. Status peta: ODP bermasalah ditandai mayor, legenda Alarm NOC tampil ---
  const noc = await apiAs("noc");
  const map = await noc.get<{ odps: { scopeId: string; severity: string; isChild: boolean }[] }>("/api/alarms/map");
  expect(map.odps).toEqual([expect.objectContaining({ scopeId: odp.id, severity: "major", isChild: false })]);
  await page.goto("/map");
  await expect(page.getByText("Alarm NOC", { exact: true })).toBeVisible();
  await expect(page.getByText("mayor/kritis")).toBeVisible();

  // --- 4. Pulih: dua siklus ONU normal -> alarm ditutup ---
  scenario("clear", base);
  expect(await query("select 1 from alarms where cleared_at is null")).toHaveLength(0);
  const mapAfter = await noc.get<{ odps: unknown[] }>("/api/alarms/map");
  expect(mapAfter.odps).toHaveLength(0);
  await page.goto("/noc/alarms");
  await expect(page.getByText("Tidak ada alarm aktif")).toBeVisible();
  await page.getByRole("tab", { name: "Riwayat" }).click();
  await expect(page.getByRole("button", { name: title })).toBeVisible();
});
