/**
 * Proses anak pembaca .xlsx: dijalankan oleh parse-host.ts (fork) untuk SATU berkas lalu keluar. Berkas dari
 * pengguna dibaca di sini, bukan di proses API, supaya berkas yang rumit/jahat hanya bisa menghabiskan memori dan
 * waktu proses anak ini (heap dibatasi, dihentikan paksa setelah batas waktu) dan tidak menjatuhkan API.
 *
 * Proses ini sengaja TIDAK mengimpor env.ts, koneksi database, atau modul API lain: hanya pembaca berkas.
 * Protokol (IPC "advanced"): masuk { name, bytes }, keluar { ok: true, workbook, cells, sheetNames } atau
 * { ok: false, code, detail }.
 */
import { parseWorkbookBytes, SheetParseError } from "@omvi/sheet-import/parse";

interface Job {
  name: string;
  bytes: Uint8Array;
}

function reply(message: unknown): void {
  process.send?.(message, undefined, undefined, () => process.exit(0));
}

process.once("message", async (job: Job) => {
  try {
    const parsed = await parseWorkbookBytes(job.name, job.bytes);
    reply({ ok: true, workbook: parsed.workbook, cells: parsed.cells, sheetNames: parsed.sheetNames });
  } catch (e) {
    if (e instanceof SheetParseError) reply({ ok: false, code: e.code, detail: e.detail });
    else reply({ ok: false, code: "parse_aborted", detail: "galat tak terduga saat membaca berkas" });
  }
});
