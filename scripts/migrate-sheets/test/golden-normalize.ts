/**
 * Normalisasi keluaran CLI untuk perbandingan golden: buang bagian yang berubah tiap jalan (folder kerja,
 * stempel waktu di nama berkas laporan, cap waktu "Dibuat", pemisah path Windows). Isi lainnya dibandingkan apa adanya.
 */

export interface Transcript {
  id: string;
  argv: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
  /** Awalan nama berkas laporan yang dicetak CLI, dan isinya (dinormalkan); null bila tidak ada laporan. */
  report: { prefix: string; content: string } | null;
}

const REPORT_LINE = /^Laporan lengkap: (.+)$/m;

/** Folder kerja (baseDir) boleh ditulis dengan pemisah mana pun; diganti penanda tetap. */
function stripBase(text: string, baseDir: string): string {
  const variants = new Set([baseDir, baseDir.replace(/\\/g, "/"), baseDir.replace(/\//g, "\\")]);
  let out = text;
  for (const v of variants) out = out.split(v).join("<BASE>");
  return out.replace(/<BASE>[\\/]/g, "<BASE>/");
}

/** Path laporan yang dicetak -> penanda `<LAPORAN awalan>`; kembalikan juga path aslinya. */
export function extractReportPath(stdout: string): string | null {
  return REPORT_LINE.exec(stdout)?.[1]?.trim() ?? null;
}

export function normalizeText(text: string, baseDir: string): string {
  return stripBase(text, baseDir)
    .replace(/(Laporan lengkap: ).+/g, (_m, head: string) => `${head}<LAPORAN>`)
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<CAP-WAKTU>");
}

/** Awalan laporan dari path: ".../migrasi-topologi-20261227-153012.md" -> "migrasi-topologi". */
export function reportPrefix(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return name.replace(/-\d{8}-\d{6}\.md$/, "");
}

export function normalizeReport(content: string, baseDir: string): string {
  return normalizeText(content, baseDir);
}
