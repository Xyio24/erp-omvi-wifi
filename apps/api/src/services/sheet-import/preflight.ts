/**
 * Prasyarat yang diperiksa SERVER sebelum menyimpan, di luar isi spreadsheet. Saat ini: Password PPPoE bersama harus
 * sudah diisi sebelum pelanggan disimpan (tanpa itu layanan baru tidak punya password). Simulasi tetap boleh jalan.
 */
import { sheetImportMessage, type Blocker, type SheetImportStep } from "@omvi/core";
import type { DbOrTx } from "@omvi/db";
import { pppoeStateOf } from "./secrets";

export async function stepBlockers(step: SheetImportStep, tx: DbOrTx): Promise<Blocker[]> {
  if (step === "customers" && (await pppoeStateOf(tx)) === "empty-shared") {
    return [{ code: "pppoe_password_required", message: sheetImportMessage("pppoe_password_required"), link: "/settings" }];
  }
  return [];
}
