/**
 * Deklarasi tipe minimal untuk "net-snmp" (paket tidak membawa tipe sendiri). Hanya bagian yang
 * dipakai poller (sesi v2c: get & subtree) dan tes (agent SNMP lokal).
 */
declare module "net-snmp" {
  import type { EventEmitter } from "node:events";

  export interface Varbind {
    oid: string;
    type: number;
    value: unknown;
  }

  export interface SessionOptions {
    port?: number;
    retries?: number;
    timeout?: number;
    backoff?: number;
    transport?: "udp4" | "udp6";
    version?: number;
    idBitsSize?: 16 | 32;
  }

  export interface Session extends EventEmitter {
    get(oids: string[], callback: (error: Error | null, varbinds?: Varbind[]) => void): void;
    subtree(
      oid: string,
      maxRepetitions: number,
      feedCallback: (varbinds: Varbind[]) => boolean | void,
      doneCallback: (error: Error | null) => void,
    ): void;
    close(): void;
  }

  export interface MibProviderColumn {
    number: number;
    name: string;
    type: number;
    maxAccess: number;
  }

  export interface MibProvider {
    name: string;
    type: number;
    oid: string;
    maxAccess?: number;
    scalarType?: number;
    tableColumns?: MibProviderColumn[];
    tableIndex?: { columnName: string }[];
  }

  export interface Mib {
    registerProvider(provider: MibProvider): void;
    setScalarValue(name: string, value: unknown): void;
    addTableRow(name: string, row: unknown[]): void;
  }

  export interface Authorizer {
    addCommunity(community: string): void;
  }

  export interface Agent {
    getMib(): Mib;
    getAuthorizer(): Authorizer;
    close(callback?: () => void): void;
  }

  export interface AgentOptions {
    port?: number;
    address?: string | null;
    transport?: "udp4" | "udp6";
    disableAuthorization?: boolean;
    accessControlModelType?: number;
    /** Pengganti modul node:dgram (tes memakainya untuk bind ke port acak). */
    dgramModule?: { createSocket(type: "udp4" | "udp6"): import("node:dgram").Socket };
  }

  interface NetSnmp {
    Version1: number;
    Version2c: number;
    ObjectType: Record<
      | "Integer"
      | "Integer32"
      | "OctetString"
      | "OID"
      | "Counter"
      | "Counter32"
      | "Gauge"
      | "Gauge32"
      | "TimeTicks"
      | "Counter64"
      | "NoSuchObject"
      | "NoSuchInstance"
      | "EndOfMibView",
      number
    >;
    MibProviderType: Record<"Scalar" | "Table", number>;
    MaxAccess: Record<"not-accessible" | "accessible-for-notify" | "read-only" | "read-write" | "read-create", number>;
    AccessControlModelType: Record<"None" | "Simple", number>;
    createSession(target: string, community: string, options?: SessionOptions): Session;
    createAgent(options: AgentOptions, callback: (error: Error | null, data: unknown) => void): Agent;
    isVarbindError(varbind: Varbind): boolean;
    varbindError(varbind: Varbind): string;
  }

  const snmp: NetSnmp;
  export default snmp;
}
