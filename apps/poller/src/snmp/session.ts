/**
 * Klien SNMP v2c minimal di atas net-snmp (JavaScript murni, UDP): GET dan bulk walk (GETBULK).
 * Hanya membaca; poller tidak pernah mengirim SET. Community tidak pernah ikut di pesan error.
 */
import snmp from "net-snmp";

/** Nilai varbind yang sudah dinormalisasi: angka, teks (OctetString), bigint (Counter64), atau null. */
export type SnmpValue = number | string | bigint | null;

export interface SnmpVarbind {
  oid: string;
  value: SnmpValue;
}

export interface SnmpClient {
  /** Semua varbind di bawah `oid` (GETBULK berulang sampai keluar dari subtree). */
  walk(oid: string): Promise<SnmpVarbind[]>;
  /** GET beberapa OID sekaligus; OID yang tidak ada bernilai null. */
  get(oids: string[]): Promise<SnmpVarbind[]>;
  close(): void;
}

export interface SnmpSessionOptions {
  host: string;
  port: number;
  community: string;
  /** Batas waktu satu permintaan (ms). */
  timeoutMs: number;
  /** Jumlah pengulangan permintaan yang tidak dibalas. */
  retries?: number;
  /** Jumlah baris per GETBULK. */
  maxRepetitions?: number;
}

export type SnmpClientFactory = (options: SnmpSessionOptions) => SnmpClient;

export class SnmpRequestError extends Error {
  override readonly name = "SnmpRequestError";
}

/** Counter64 dari net-snmp berupa Buffer big-endian. */
function bufferToBigInt(buf: Buffer): bigint {
  let n = 0n;
  for (const byte of buf) n = (n << 8n) | BigInt(byte);
  return n;
}

function normalizeValue(type: number, value: unknown): SnmpValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "bigint") return value;
  if (Buffer.isBuffer(value)) {
    if (type === snmp.ObjectType.Counter64) return bufferToBigInt(value);
    return value.toString("utf8");
  }
  if (typeof value === "string") return value;
  return null;
}

function describe(error: unknown, where: string): SnmpRequestError {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.name === "RequestTimedOutError") {
    return new SnmpRequestError(`SNMP ${where}: tidak ada balasan (timeout)`);
  }
  return new SnmpRequestError(`SNMP ${where}: ${message}`);
}

export const createNetSnmpClient: SnmpClientFactory = (options) => {
  const session = snmp.createSession(options.host, options.community, {
    port: options.port,
    version: snmp.Version2c,
    timeout: options.timeoutMs,
    retries: options.retries ?? 1,
    transport: options.host.includes(":") ? "udp6" : "udp4",
  });
  // Error soket (mis. host tidak bisa dijangkau) tidak boleh menjadi "unhandled error" yang mematikan proses
  session.on("error", () => {});
  const where = `${options.host}:${options.port}`;
  const maxRepetitions = options.maxRepetitions ?? 25;
  let closed = false;

  return {
    walk(oid) {
      return new Promise((resolve, reject) => {
        const out: SnmpVarbind[] = [];
        session.subtree(
          oid,
          maxRepetitions,
          (varbinds) => {
            for (const vb of varbinds) {
              if (snmp.isVarbindError(vb)) continue;
              out.push({ oid: vb.oid, value: normalizeValue(vb.type, vb.value) });
            }
            return false;
          },
          (error) => (error ? reject(describe(error, where)) : resolve(out)),
        );
      });
    },
    get(oids) {
      return new Promise((resolve, reject) => {
        session.get(oids, (error, varbinds) => {
          if (error) {
            reject(describe(error, where));
            return;
          }
          resolve(
            (varbinds ?? []).map((vb, i) => ({
              oid: vb.oid ?? oids[i] ?? "",
              value: snmp.isVarbindError(vb) ? null : normalizeValue(vb.type, vb.value),
            })),
          );
        });
      });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        session.close();
      } catch {
        // soket sudah tertutup
      }
    },
  };
};
