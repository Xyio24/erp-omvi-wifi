/**
 * Dokumen perangkat dari NBI GenieACS: pohon objek bersarang; setiap parameter berupa objek ber-`_value`
 * (+ `_type`, `_timestamp`, `_writable`), metadata berawalan "_". Helper di sini hanya membaca pohon itu.
 */
export type RawDevice = Record<string, unknown>;

export type Scalar = string | number | boolean;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Simpul pohon di jalur bertitik ("InternetGatewayDevice.DeviceInfo.UpTime"), atau undefined. */
export function nodeAt(device: RawDevice, path: string): Record<string, unknown> | undefined {
  let cur: unknown = device;
  for (const seg of path.split(".")) {
    if (!isRecord(cur)) return undefined;
    cur = cur[seg];
  }
  return isRecord(cur) ? cur : undefined;
}

/** Nilai skalar parameter, atau null bila tidak ada/kosong. */
export function valueAt(device: RawDevice, path: string): Scalar | null {
  const v = nodeAt(device, path)?._value;
  if (typeof v === "string") return v.trim() === "" ? null : v;
  if (typeof v === "number" || typeof v === "boolean") return v;
  return null;
}

export function textAt(device: RawDevice, path: string): string | null {
  const v = valueAt(device, path);
  return v === null ? null : String(v).trim() || null;
}

export function numberAt(device: RawDevice, path: string): number | null {
  const v = valueAt(device, path);
  if (v === null || typeof v === "boolean") return v === true ? 1 : v === false ? 0 : null;
  const n = typeof v === "number" ? v : Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

/** TR-069 boolean: true/false, "1"/"0", "true"/"false", "enabled"/"disabled". */
export function boolAt(device: RawDevice, path: string): boolean | null {
  const v = valueAt(device, path);
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = v.trim().toLowerCase();
  if (["1", "true", "enabled", "up", "yes"].includes(s)) return true;
  if (["0", "false", "disabled", "down", "no"].includes(s)) return false;
  return null;
}

/** Nomor instans (kunci numerik) di bawah satu objek, terurut naik. */
export function instanceIndexes(device: RawDevice, path: string): number[] {
  const node = nodeAt(device, path);
  if (!node) return [];
  return Object.keys(node)
    .filter((k) => /^\d+$/.test(k))
    .map(Number)
    .sort((a, b) => a - b);
}

/** Waktu dari metadata NBI (ISO string atau epoch ms). */
export function parseDateField(v: unknown): Date | null {
  if (typeof v === "string" || typeof v === "number") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Ubah peta datar {"A.B.C": nilai} menjadi dokumen bersarang ber-_value (untuk fixture tes). */
export function nestParameters(flat: Record<string, Scalar>, meta: Record<string, unknown> = {}): RawDevice {
  const root: Record<string, unknown> = { ...meta };
  for (const [path, value] of Object.entries(flat)) {
    const segs = path.split(".");
    let cur = root;
    segs.forEach((seg, i) => {
      if (i === segs.length - 1) {
        const type = typeof value === "number" ? "xsd:int" : typeof value === "boolean" ? "xsd:boolean" : "xsd:string";
        cur[seg] = { _value: value, _type: type, _writable: true };
        return;
      }
      const next = cur[seg];
      if (isRecord(next)) cur = next;
      else {
        const created: Record<string, unknown> = { _object: true, _writable: false };
        cur[seg] = created;
        cur = created;
      }
    });
  }
  return root;
}
