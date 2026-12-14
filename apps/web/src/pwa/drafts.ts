/** Aturan draf lokal (murni). */

/** Draf layak disimpan hanya bila berbeda dari keadaan awal (hindari draf kosong yang menahan logout). */
export function isDraftDirty(current: unknown, initial: unknown): boolean {
  return JSON.stringify(current) !== JSON.stringify(initial);
}

export type DraftSource = "local" | "server";

export interface DraftPick {
  source: DraftSource;
  /** Server berubah sejak draf dibuat (mis. WO dikembalikan/diubah admin): beri tahu teknisi. */
  serverChanged: boolean;
}

/** Pilih sumber isi form: draf lokal diutamakan (jangan buang ketikan teknisi), tandai bila server berubah. */
export function pickDraftSource(record: { baseUpdatedAt: string | null } | undefined, serverUpdatedAt: string): DraftPick {
  if (!record) return { source: "server", serverChanged: false };
  return { source: "local", serverChanged: record.baseUpdatedAt !== null && record.baseUpdatedAt !== serverUpdatedAt };
}

/** Kalimat ringkas isi data lokal untuk konfirmasi keluar akun. */
export function localDataSentence(drafts: number, outbox: number): string | null {
  const parts: string[] = [];
  if (drafts > 0) parts.push(`${drafts} draf hasil kerja`);
  if (outbox > 0) parts.push(`${outbox} kiriman yang belum terkirim`);
  return parts.length ? parts.join(" dan ") : null;
}
