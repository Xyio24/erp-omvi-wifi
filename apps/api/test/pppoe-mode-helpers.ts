/**
 * Pembantu tes: mode password PPPoE. Bawaan produksi adalah "shared" (keputusan #40a); tes yang menguji
 * perilaku password unik per layanan (buat ulang, rotasi, password acak) memilih mode "unique" secara eksplisit.
 * Pengaturan dipulihkan otomatis setelah tiap berkas tes (test/isolate-settings.ts).
 */
import { settings } from "@omvi/db/schema";
import { db } from "../src/db";

export async function setPppoeMode(mode: "shared" | "unique") {
  await db
    .insert(settings)
    .values({ key: "pppoe", value: { mode } })
    .onConflictDoUpdate({ target: settings.key, set: { value: { mode } } });
}
