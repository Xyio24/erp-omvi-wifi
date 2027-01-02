/**
 * Deklarasi tipe minimal "net-snmp" untuk agen SNMP simulator staging (paket tidak membawa tipe sendiri).
 * Hanya bagian agen yang dipakai di sini.
 */
declare module "net-snmp" {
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
    deleteTableRow(name: string, rowIndex: unknown[]): boolean;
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
    accessControlModelType?: number;
  }

  interface NetSnmp {
    ObjectType: Record<"Integer" | "OctetString" | "TimeTicks", number>;
    MibProviderType: Record<"Scalar" | "Table", number>;
    MaxAccess: Record<"not-accessible" | "read-only", number>;
    AccessControlModelType: Record<"None" | "Simple", number>;
    createAgent(options: AgentOptions, callback: (error: Error | null, data: unknown) => void): Agent;
  }

  const snmp: NetSnmp;
  export default snmp;
}
