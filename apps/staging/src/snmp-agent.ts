/**
 * Agen SNMP v2c simulator OLT staging: melayani tabel ZTE yang dibaca poller (phase state, Rx/Tx ONU, Rx OLT)
 * plus sysDescr dan sysUpTime. OID diambil dari profil @omvi/zte, jadi ikut berubah bila profilnya berubah.
 * Baris tabel diganti seluruhnya setiap sinkron (replaceOnus) dari keadaan simulator OLT.
 */
import { encodePonIfIndex, getZteSnmpProfile } from "@omvi/zte";
import snmp, { type Agent, type Mib, type MibProviderColumn } from "net-snmp";

export interface SnmpOnuRow {
  pon: { shelf: number; slot: number; port: number };
  onu: number;
  phase: number;
  onuRxRaw: number;
  onuTxRaw: number;
  oltRxRaw: number;
}

const ro = () => snmp.MaxAccess["read-only"];

function entryAndColumn(oid: string): { entry: string; column: number } {
  const i = oid.lastIndexOf(".");
  return { entry: oid.slice(0, i), column: Number(oid.slice(i + 1)) };
}

/** Kolom indeks (nomor jauh dari kolom data supaya tidak ikut walk kolom data). */
function indexColumns(count: 2 | 3): MibProviderColumn[] {
  return ["idxPon", "idxOnu", "idxSub"].slice(0, count).map((name, i) => ({ number: 101 + i, name, type: snmp.ObjectType.Integer, maxAccess: ro() }));
}

/**
 * net-snmp 3.x menyimpan provider di Proxy yang trap set/deleteProperty-nya tidak mengembalikan true. Di CommonJS
 * (mode longgar) itu tidak masalah, tetapi bundel ESM selalu strict sehingga registerProvider melempar TypeError.
 * Ganti dengan Proxy setara yang mengembalikan true (tetap menjaga providersByOid sinkron).
 */
function fixProviderProxy(mib: Mib): void {
  const m = mib as unknown as { providers: Record<string, { oid: string }>; providersByOid: Record<string, unknown> };
  const byOid = m.providersByOid;
  m.providers = new Proxy({} as Record<string, { oid: string }>, {
    set(target, key: string, value: { oid: string }) {
      target[key] = value;
      byOid[value.oid] = value;
      return true;
    },
    deleteProperty(target, key: string) {
      const v = target[key];
      if (v) delete byOid[v.oid];
      delete target[key];
      return true;
    },
  });
}

export interface SimSnmpAgent {
  replaceOnus(rows: readonly SnmpOnuRow[]): void;
  close(): Promise<void>;
}

export function startSnmpAgent(opts: { host: string; port: number; community: string; sysDescr: string }): SimSnmpAgent {
  const profile = getZteSnmpProfile("C320");
  const startedAt = Date.now();
  const agent: Agent = snmp.createAgent({ port: opts.port, address: opts.host, accessControlModelType: snmp.AccessControlModelType.None }, () => {});
  agent.getAuthorizer().addCommunity(opts.community);
  const mib: Mib = agent.getMib();
  fixProviderProxy(mib);

  mib.registerProvider({ name: "sysDescr", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.1", scalarType: snmp.ObjectType.OctetString, maxAccess: ro() });
  mib.registerProvider({ name: "sysUpTime", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.3", scalarType: snmp.ObjectType.TimeTicks, maxAccess: ro() });
  mib.setScalarValue("sysDescr", opts.sysDescr);

  const phase = entryAndColumn(profile.onuPhaseState.oid);
  mib.registerProvider({
    name: "zteOnuPhase",
    type: snmp.MibProviderType.Table,
    oid: phase.entry,
    maxAccess: snmp.MaxAccess["not-accessible"],
    tableColumns: [...indexColumns(2), { number: phase.column, name: "phase", type: snmp.ObjectType.Integer, maxAccess: ro() }],
    tableIndex: [{ columnName: "idxPon" }, { columnName: "idxOnu" }],
  });
  const onuRx = entryAndColumn(profile.onuRxPower.oid);
  const onuTx = entryAndColumn(profile.onuTxPower.oid);
  if (onuRx.entry !== onuTx.entry) throw new Error("Profil SNMP: Rx & Tx ONU diharapkan satu tabel");
  mib.registerProvider({
    name: "zteOnuPower",
    type: snmp.MibProviderType.Table,
    oid: onuRx.entry,
    maxAccess: snmp.MaxAccess["not-accessible"],
    tableColumns: [
      ...indexColumns(3),
      { number: onuRx.column, name: "onuRx", type: snmp.ObjectType.Integer, maxAccess: ro() },
      { number: onuTx.column, name: "onuTx", type: snmp.ObjectType.Integer, maxAccess: ro() },
    ],
    tableIndex: [{ columnName: "idxPon" }, { columnName: "idxOnu" }, { columnName: "idxSub" }],
  });
  const oltRx = entryAndColumn(profile.oltRxPower.oid);
  mib.registerProvider({
    name: "zteOltRx",
    type: snmp.MibProviderType.Table,
    oid: oltRx.entry,
    maxAccess: snmp.MaxAccess["not-accessible"],
    tableColumns: [...indexColumns(2), { number: oltRx.column, name: "oltRx", type: snmp.ObjectType.Integer, maxAccess: ro() }],
    tableIndex: [{ columnName: "idxPon" }, { columnName: "idxOnu" }],
  });

  let current: { ifIndex: number; onu: number }[] = [];

  return {
    replaceOnus(rows) {
      for (const r of current) {
        mib.deleteTableRow("zteOnuPhase", [r.ifIndex, r.onu]);
        mib.deleteTableRow("zteOnuPower", [r.ifIndex, r.onu, 1]);
        mib.deleteTableRow("zteOltRx", [r.ifIndex, r.onu]);
      }
      current = [];
      for (const o of rows) {
        const ifIndex = encodePonIfIndex(o.pon, profile.ifIndex);
        mib.addTableRow("zteOnuPhase", [ifIndex, o.onu, o.phase]);
        mib.addTableRow("zteOnuPower", [ifIndex, o.onu, 1, o.onuRxRaw, o.onuTxRaw]);
        mib.addTableRow("zteOltRx", [ifIndex, o.onu, o.oltRxRaw]);
        current.push({ ifIndex, onu: o.onu });
      }
      // TimeTicks = seperseratus detik sejak agen mulai
      mib.setScalarValue("sysUpTime", Math.floor((Date.now() - startedAt) / 10) % 4_294_967_295);
    },
    close: () => new Promise<void>((resolve) => agent.close(() => resolve())),
  };
}
