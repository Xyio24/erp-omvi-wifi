/**
 * Setup tiap berkas tes: tabel settings dipulihkan seperti sebelum berkas jalan, supaya pengaturan yang diubah
 * satu berkas (mis. isolation.mode, whatsapp, payment_gateway) tidak bocor ke berkas lain lewat database uji bersama.
 */
import { createDb, restoreSettings, snapshotSettings, type SettingsSnapshot } from "@omvi/db";
import { afterAll, beforeAll } from "vitest";

let snapshot: SettingsSnapshot | null = null;

beforeAll(async () => {
  const { db, pool } = createDb({ max: 1, applicationName: "omvi-test-settings-guard" });
  try {
    snapshot = await snapshotSettings(db);
  } finally {
    await pool.end();
  }
});

afterAll(async () => {
  if (!snapshot) return;
  const { db, pool } = createDb({ max: 1, applicationName: "omvi-test-settings-guard" });
  try {
    await restoreSettings(db, snapshot);
  } finally {
    await pool.end();
  }
});
