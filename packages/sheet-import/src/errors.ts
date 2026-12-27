/** Galat masukan impor: sumber tidak lengkap, ganda, atau bentuk tab berubah. Dibedakan dari galat database. */

/** missing = tab/berkas belum ada, ambiguous = berkas ganda, structure = kolom berubah, tab = tab hilang, range = periode compare salah. */
export type ImportInputKind = "missing" | "ambiguous" | "structure" | "tab" | "range";

export class ImportInputError extends Error {
  constructor(
    readonly kind: ImportInputKind,
    message: string,
    /** Kalimat untuk pengguna web (tanpa petunjuk CLI); bawaan sama dengan message. */
    readonly webMessage: string = message,
    /** Data pendukung: label export, tab yang dibutuhkan, atau daftar berkas ganda. */
    readonly info: { label?: string; tabs?: readonly string[]; files?: readonly string[] } = {},
  ) {
    super(message);
    this.name = "ImportInputError";
  }
}

/** Dilempar penulisan topologi bila ada lebih dari satu OLT dan tujuan belum dipilih. */
export class OltChoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OltChoiceError";
  }
}
