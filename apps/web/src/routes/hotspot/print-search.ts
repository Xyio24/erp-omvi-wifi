/** Parameter query halaman cetak voucher (dipisah dari print.tsx agar router tidak menarik QR/cetak ke bundel utama). */
export interface HotspotPrintSearch {
  batchId?: string;
  from?: number;
  to?: number;
  ids?: string;
  print?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Server menolak cetak tanpa batch atau daftar voucher (400); halaman tidak boleh mengirim permintaan itu. */
export function hasPrintTarget(s: HotspotPrintSearch): boolean {
  return Boolean(s.batchId || s.ids);
}

export function parseHotspotPrintSearch(s: Record<string, unknown>): HotspotPrintSearch {
  const num = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : typeof v === "string" && /^\d+$/.test(v) && Number(v) >= 1 ? Number(v) : undefined);
  const ids = typeof s.ids === "string" ? s.ids.split(",").filter((x) => UUID_RE.test(x)).slice(0, 500).join(",") : "";
  return {
    ...(typeof s.batchId === "string" && UUID_RE.test(s.batchId) ? { batchId: s.batchId } : {}),
    ...(num(s.from) ? { from: num(s.from)! } : {}),
    ...(num(s.to) ? { to: num(s.to)! } : {}),
    ...(ids ? { ids } : {}),
    ...(s.print === true || s.print === "1" || s.print === 1 ? { print: true } : {}),
  };
}
