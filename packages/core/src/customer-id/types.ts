/** Konteks lokasi saat PSB, dipakai strategi ID yang berbasis lokasi. */
export interface CustomerIdContext {
  /** Kode ODP, contoh "DENG 1.1.1.1.3". */
  odpCode: string;
  /** Port ODP 1..8 tempat pelanggan dipasang. */
  odpPort: number;
  /** Nomor urut global berikutnya, untuk strategi berbasis urutan (opsional). */
  nextSequence?: number;
}

export interface CustomerIdStrategy {
  /** Kunci yang disimpan di settings, misalnya "legacy-odp-port". */
  readonly key: string;
  readonly label: string;
  readonly description: string;
  generate(ctx: CustomerIdContext): string;
  /** Peringatan non-fatal (misalnya potensi ambigu), ditampilkan ke admin. */
  warnings?(ctx: CustomerIdContext): string[];
}

export type IssueCustomerIdResult =
  | { ok: true; id: string; strategy: string; warnings: string[] }
  | { ok: false; reason: "COLLISION"; id: string; strategy: string; message: string };
