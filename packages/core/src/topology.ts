/**
 * Kode topologi FTTH OMVI NET (porting dari rumus "Dashbord Distribusi" L12/L13/Q11).
 *
 *   PON port OLT (1 port = 1 area)  -> kode area "1.1.1"   (= interface gpon-olt_1/1/1)
 *     -> splitter 1:2 di area         -> RK 1 atau RK 2
 *       -> RK, splitter 1:8           -> "DENG 1.1.1.1"
 *         -> ODP, splitter 1:8        -> "DENG 1.1.1.1.3"  (ODP di port 3 RK)
 *           -> pelanggan di port ODP 1..8
 */

export const AREA_SPLIT_RATIO = 2; // splitter 1:2 -> maksimal 2 RK per area
export const RK_PORT_COUNT = 8; // splitter 1:8 di RK
export const ODP_PORT_COUNT = 8; // splitter 1:8 di ODP
export const MAX_CUSTOMERS_PER_PON = AREA_SPLIT_RATIO * RK_PORT_COUNT * ODP_PORT_COUNT; // 128

export interface PonAddress {
  shelf: number;
  slot: number;
  port: number;
}

const PON_CODE = /^(\d+)\.(\d+)\.(\d+)$/;
const AREA_SHORT = /^[A-Z][A-Z0-9]{1,9}$/;

export function parsePonCode(code: string): PonAddress {
  const m = PON_CODE.exec(code.trim());
  if (!m) throw new Error(`Kode PON tidak valid (contoh: 1.1.1): ${code}`);
  return { shelf: Number(m[1]), slot: Number(m[2]), port: Number(m[3]) };
}

export function formatPonCode(a: PonAddress): string {
  return `${a.shelf}.${a.slot}.${a.port}`;
}

/** "1.1.1" -> "1/1/1" (sama dengan rumus No Port OLT di Registrasi Customer PSB). */
export function ponCodeToCli(code: string): string {
  const a = parsePonCode(code);
  return `${a.shelf}/${a.slot}/${a.port}`;
}

/** Nama interface ZTE C300/C320. */
export function oltInterfaceName(ponCode: string): string {
  return `gpon-olt_${ponCodeToCli(ponCode)}`;
}

export function onuInterfaceName(ponCode: string, onuIndex: number): string {
  assertInt(onuIndex, 1, 128, "Nomor ONU");
  return `gpon-onu_${ponCodeToCli(ponCode)}:${onuIndex}`;
}

export function normalizeAreaShortCode(short: string): string {
  const s = short.trim().toUpperCase();
  if (!AREA_SHORT.test(s)) throw new Error(`Singkatan area harus 2-10 huruf/angka diawali huruf: ${short}`);
  return s;
}

/** Kode port area: "DENG 1.1.1". */
export function buildAreaPortCode(areaShort: string, ponCode: string): string {
  return `${normalizeAreaShortCode(areaShort)} ${formatPonCode(parsePonCode(ponCode))}`;
}

/** Kode RK: "DENG 1.1.1.1". rkNo = output splitter 1:2 (1 atau 2). */
export function buildRkCode(areaShort: string, ponCode: string, rkNo: number): string {
  assertInt(rkNo, 1, AREA_SPLIT_RATIO, "Nomor RK");
  return `${buildAreaPortCode(areaShort, ponCode)}.${rkNo}`;
}

/** Kode ODP: kode RK + "." + port RK (1..8). */
export function buildOdpCode(rkCode: string, rkPort: number): string {
  assertInt(rkPort, 1, RK_PORT_COUNT, "Port RK");
  const parsed = parseTopologyCode(rkCode);
  if (parsed.level !== "rk") throw new Error(`Bukan kode RK: ${rkCode}`);
  return `${rkCode}.${rkPort}`;
}

export type ParsedTopologyCode =
  | { level: "area"; areaShort: string; ponCode: string }
  | { level: "rk"; areaShort: string; ponCode: string; rkNo: number }
  | { level: "odp"; areaShort: string; ponCode: string; rkNo: number; rkPort: number };

export function parseTopologyCode(code: string): ParsedTopologyCode {
  const m = /^([A-Za-z][A-Za-z0-9]*)\s+(\d+(?:\.\d+)*)$/.exec(code.trim());
  if (!m) throw new Error(`Kode topologi tidak dikenali: ${code}`);
  const areaShort = m[1]!.toUpperCase();
  const parts = m[2]!.split(".").map(Number);
  const ponCode = parts.slice(0, 3).join(".");
  if (parts.length === 3) return { level: "area", areaShort, ponCode };
  if (parts.length === 4) return { level: "rk", areaShort, ponCode, rkNo: parts[3]! };
  if (parts.length === 5) return { level: "odp", areaShort, ponCode, rkNo: parts[3]!, rkPort: parts[4]! };
  throw new Error(`Kode topologi tidak dikenali: ${code}`);
}

/** Port yang masih kosong dari daftar port terpakai (1..total). */
export function freePorts(usedPorts: Iterable<number>, total: number): number[] {
  const used = new Set(usedPorts);
  const free: number[] = [];
  for (let p = 1; p <= total; p++) if (!used.has(p)) free.push(p);
  return free;
}

function assertInt(n: number, min: number, max: number, label: string): void {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} harus bilangan bulat ${min}-${max}, didapat: ${n}`);
  }
}
