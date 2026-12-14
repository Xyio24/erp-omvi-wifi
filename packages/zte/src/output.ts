/**
 * Pembersihan output terminal CLI ZTE dan deteksi error. Murni (tanpa I/O) supaya bisa dipakai
 * oleh sesi telnet/SSH maupun parser.
 */

const ANSI_CSI = /^\x1b\[([0-9;?]*)[ -/]*([@-~])/;
const MORE_MARKER = "--More--";

/**
 * Emulasi terminal sederhana: CRLF, carriage return (menimpa baris), backspace, escape ANSI
 * (termasuk "erase line"), karakter kontrol lain dibuang, spasi di akhir baris dipangkas.
 * Sisa penanda "--More--" (bila OLT tidak menghapusnya) juga dibuang.
 */
export function cleanTerminalOutput(raw: string): string {
  const lines: string[] = [];
  let line: string[] = [];
  let col = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\n") {
      lines.push(line.join(""));
      line = [];
      col = 0;
    } else if (ch === "\r") {
      col = 0;
    } else if (ch === "\b") {
      if (col > 0) col--;
    } else if (ch === "\x1b") {
      const m = ANSI_CSI.exec(raw.slice(i, i + 32));
      if (m) {
        if (m[2] === "K") {
          const mode = m[1] || "0";
          if (mode === "0") line.length = Math.min(line.length, col);
          else if (mode === "2") line = [];
        }
        i += m[0].length - 1;
      } else {
        i += 1; // ESC + satu karakter (mis. ESC 7 / ESC 8)
      }
    } else {
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) continue;
      while (line.length < col) line.push(" ");
      line[col] = ch;
      col++;
    }
  }
  lines.push(line.join(""));

  return lines.map((l) => l.replace(/^\s*--More--\s*/, "").trimEnd()).join("\n");
}

/** Buang escape ANSI saja (untuk deteksi --More-- di ujung buffer mentah). */
export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** Buffer mentah sedang berhenti di penanda halaman "--More--". */
export function endsWithMorePrompt(raw: string): boolean {
  return stripAnsi(raw).trimEnd().endsWith(MORE_MARKER);
}

/** Potong penanda "--More--" terakhir (beserta sisa escape sesudahnya) dari buffer mentah. */
export function removeTrailingMorePrompt(raw: string): string {
  const idx = raw.lastIndexOf(MORE_MARKER);
  return idx === -1 ? raw : raw.slice(0, idx);
}

/** Pola baris error OLT ZTE. Baris pertama yang cocok menghentikan eksekusi. */
export const DEFAULT_ERROR_PATTERNS: readonly RegExp[] = [
  /^%\s*Error\b/i,
  /^%\s*Code\b/i,
  /Invalid input/i,
  /^%\s*(Unknown|Incomplete|Ambiguous)\s+command/i,
];

/**
 * Pesan yang memakai format error tapi sebenarnya bukan kegagalan, mis. "show gpon onu uncfg"
 * saat tidak ada ONU baru: "%Code 32310-GPONSRV : No related information to show."
 */
export const DEFAULT_BENIGN_PATTERNS: readonly RegExp[] = [/No related information to show/i];

export interface CliErrorMatch {
  /** Baris error dari OLT (di-trim). */
  line: string;
  /** Nomor baris di output (mulai 1). */
  lineNo: number;
}

export interface ErrorDetectOptions {
  errorPatterns?: readonly RegExp[];
  benignPatterns?: readonly RegExp[];
}

export function detectCliError(output: string, opts: ErrorDetectOptions = {}): CliErrorMatch | null {
  const errors = opts.errorPatterns ?? DEFAULT_ERROR_PATTERNS;
  const benign = opts.benignPatterns ?? DEFAULT_BENIGN_PATTERNS;
  const lines = output.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === "" || benign.some((re) => re.test(line))) continue;
    if (errors.some((re) => re.test(line))) return { line, lineNo: i + 1 };
  }
  return null;
}

/** Output "tidak ada data" ZTE (dianggap hasil kosong, bukan error). */
export function isNoInformation(output: string): boolean {
  return DEFAULT_BENIGN_PATTERNS.some((re) => re.test(output));
}
