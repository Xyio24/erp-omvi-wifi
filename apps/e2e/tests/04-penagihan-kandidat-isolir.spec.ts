/**
 * Alur 4: penagihan. Job harian isolir dijalankan sekarang oleh worker; di mode manual (bawaan) job hanya
 * mendaftar kandidat. Isolir massal lewat tombol "Isolir terpilih" memakai alur manual (dry-run, tanpa router).
 */
import { expect, test } from "@playwright/test";
import { eventually, fixtures, loginUI, query } from "../src/support";

test("job harian mendaftar kandidat (mode manual), isolir massal lewat alur manual dry-run", async ({ page }) => {
  const fx = fixtures();
  const [t1, t2, t3] = [fx.customers.tunggak1!, fx.customers.tunggak2!, fx.customers.tunggak3!];

  // Bisa diulang: ketiganya aktif lagi, lewat jatuh tempo, tanpa penundaan isolir
  for (const [c, days] of [[t1, 5], [t2, 4], [t3, 3]] as const) {
    await query("update subscriptions set status = 'active', isolated_since = null, next_due_date = current_date - $2::int, isolation_deferred_until = null where id = $1", [c.subscriptionId, days]);
  }
  const runsBefore = Number((await query<{ n: string }>("select count(*) as n from job_runs where name = 'isolation' and trigger = 'manual'"))[0]!.n);

  await loginUI(page, "admin", { path: "/penagihan" });
  await expect(page.getByRole("heading", { name: "Penagihan" })).toBeVisible();
  // Mode isolir bawaan: manual
  await expect(page.getByText("Isolir hanya lewat tombol di ERP")).toBeVisible();

  // Jalankan job isolir sekarang (lewat antrean worker)
  await page.getByRole("button", { name: "Jalankan sekarang" }).click();
  const runDialog = page.getByRole("dialog", { name: "Jalankan job sekarang" });
  await runDialog.getByLabel("Job").selectOption({ label: "Isolir jatuh tempo" });
  await runDialog.getByRole("button", { name: "Jalankan" }).click();

  const run = await eventually(async () => {
    const rows = await query<{ status: string; counts: Record<string, number> }>("select status, counts from job_runs where name = 'isolation' and trigger = 'manual' order by started_at desc");
    return rows.length > runsBefore && rows[0]!.status !== "running" ? rows[0] : null;
  }, "job isolasi selesai");
  expect(run.status).toBe("success");
  expect(run.counts.candidates).toBeGreaterThanOrEqual(3);
  expect(run.counts.isolated).toBe(0); // mode manual: tidak ada yang diisolir otomatis

  // Layanan tetap aktif setelah job
  for (const c of [t1, t2, t3]) {
    const [s] = await query<{ status: string }>("select status from subscriptions where id = $1", [c.subscriptionId]);
    expect(s!.status).toBe("active");
  }

  // Riwayat job menampilkan hasilnya
  await expect(page.getByText(/Manual/).first()).toBeVisible();

  // Daftar kandidat memuat ketiganya; pilih dua lalu isolir lewat alur manual
  await page.getByRole("tab", { name: /Kandidat isolir/ }).click();
  for (const c of [t1, t2, t3]) await expect(page.getByRole("link", { name: c.name }).or(page.getByText(c.name)).first()).toBeVisible();
  await page.getByLabel(`Pilih ${t1.name}`).check();
  await page.getByLabel(`Pilih ${t2.name}`).check();
  await page.getByRole("button", { name: "Isolir terpilih (2)" }).click();
  const confirm = page.getByRole("dialog", { name: "Isolir 2 layanan?" });
  await confirm.getByRole("button", { name: "Isolir sekarang" }).click();
  // Dialog menutup sendiri bila semua berhasil; hasilnya dipastikan dari data
  await expect(confirm).toBeHidden();

  const status = async (id: string) => (await query<{ status: string }>("select status from subscriptions where id = $1", [id]))[0]!.status;
  await eventually(async () => (await status(t1.subscriptionId)) === "isolated" && (await status(t2.subscriptionId)) === "isolated", "dua layanan terisolir");
  expect(await status(t1.subscriptionId)).toBe("isolated");
  expect(await status(t2.subscriptionId)).toBe("isolated");
  expect(await status(t3.subscriptionId)).toBe("active");

  // Aksi isolir diproses worker sebagai dry-run
  for (const c of [t1, t2]) {
    const ev = await eventually(async () => (await query<{ result: string }>("select result from isolation_events where subscription_id = $1 and action = 'isolate' order by executed_at desc", [c.subscriptionId]))[0], `isolation_events ${c.code}`);
    expect(ev.result).toBe("dry_run");
  }
});
