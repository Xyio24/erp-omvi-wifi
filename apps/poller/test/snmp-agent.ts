/**
 * Agent SNMP v2c lokal (net-snmp agent API) KHUSUS untuk tes: listen di 127.0.0.1 port acak dan
 * melayani OID fixture yang meniru tabel ZTE (phase state, Rx ONU, Tx ONU, Rx OLT) + sysDescr &
 * sysUpTime. Nilai fiktif; OID diambil dari profil @omvi/zte supaya tes ikut berubah bila
 * profilnya diubah.
 */
import dgram from "node:dgram";
import type { AddressInfo } from "node:net";
import { encodePonIfIndex, getZteSnmpProfile, type ZteSnmpProfile } from "@omvi/zte";
import snmp, { type Agent, type MibProviderColumn } from "net-snmp";

export const TEST_COMMUNITY = "komunitas-uji";

export interface FixtureOnu {
  /** PON "shelf/slot/port". */
  pon: { shelf: number; slot: number; port: number };
  onu: number;
  /** Nilai mentah phase state (4 = working, 2 = los, ...). */
  phase?: number;
  /** Mentah Rx ONU (dBm = mentah * 0.002 - 30), Rx OLT (dBm = mentah / 1000), Tx ONU. */
  onuRx?: number;
  oltRx?: number;
  onuTx?: number;
}

export interface TestSnmpAgent {
  port: number;
  profile: ZteSnmpProfile;
  close(): Promise<void>;
}

/** "1.3.6.1.4.1.3902.1012.3.28.2.1.4" -> entri tabel "…2.1" + kolom 4. */
function entryAndColumn(oid: string): { entry: string; column: number } {
  const i = oid.lastIndexOf(".");
  return { entry: oid.slice(0, i), column: Number(oid.slice(i + 1)) };
}

const ro = () => snmp.MaxAccess["read-only"];

/** Kolom indeks fiktif (nomor jauh dari kolom data supaya tidak pernah ikut walk kolom data). */
function indexColumns(count: 2 | 3): MibProviderColumn[] {
  return ["idxPon", "idxOnu", "idxSub"].slice(0, count).map((name, i) => ({ number: 101 + i, name, type: snmp.ObjectType.Integer, maxAccess: ro() }));
}

export async function startTestSnmpAgent(
  onus: readonly FixtureOnu[],
  options: { sysDescr?: string; uptimeTicks?: number; community?: string } = {},
): Promise<TestSnmpAgent> {
  const profile = getZteSnmpProfile("C320");
  // net-snmp mengganti port 0 dengan 161: bind ke port acak lewat modul dgram pembungkus
  const sockets: dgram.Socket[] = [];
  const dgramModule = {
    createSocket(type: dgram.SocketType) {
      const socket = dgram.createSocket(type);
      sockets.push(socket);
      const bind = socket.bind.bind(socket) as (port: number, address: string) => dgram.Socket;
      (socket as unknown as { bind: (port: number, address: string) => dgram.Socket }).bind = (_port, address) => bind(0, address);
      return socket;
    },
  };
  const agent: Agent = snmp.createAgent(
    {
      port: 16161,
      address: "127.0.0.1",
      accessControlModelType: snmp.AccessControlModelType.None,
      dgramModule,
    },
    () => {},
  );
  agent.getAuthorizer().addCommunity(options.community ?? TEST_COMMUNITY);
  const mib = agent.getMib();

  mib.registerProvider({ name: "sysDescr", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.1", scalarType: snmp.ObjectType.OctetString, maxAccess: ro() });
  mib.registerProvider({ name: "sysUpTime", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.3", scalarType: snmp.ObjectType.TimeTicks, maxAccess: ro() });
  mib.setScalarValue("sysDescr", options.sysDescr ?? "ZXA10 C320 (simulator uji)");
  mib.setScalarValue("sysUpTime", options.uptimeTicks ?? 123_456_00);

  // Tabel phase state: indeks <ifIndex>.<onu>
  const phase = entryAndColumn(profile.onuPhaseState.oid);
  mib.registerProvider({
    name: "zteOnuPhase",
    type: snmp.MibProviderType.Table,
    oid: phase.entry,
    maxAccess: snmp.MaxAccess["not-accessible"],
    tableColumns: [...indexColumns(2), { number: phase.column, name: "phase", type: snmp.ObjectType.Integer, maxAccess: ro() }],
    tableIndex: [{ columnName: "idxPon" }, { columnName: "idxOnu" }],
  });
  // Tabel Rx/Tx ONU (satu entri, dua kolom): indeks <ifIndex>.<onu>.1
  const onuRx = entryAndColumn(profile.onuRxPower.oid);
  const onuTx = entryAndColumn(profile.onuTxPower.oid);
  if (onuRx.entry !== onuTx.entry) throw new Error("Fixture: Rx & Tx ONU diharapkan satu tabel");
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
  // Tabel Rx OLT per ONU: indeks <ifIndex>.<onu>
  const oltRx = entryAndColumn(profile.oltRxPower.oid);
  mib.registerProvider({
    name: "zteOltRx",
    type: snmp.MibProviderType.Table,
    oid: oltRx.entry,
    maxAccess: snmp.MaxAccess["not-accessible"],
    tableColumns: [...indexColumns(2), { number: oltRx.column, name: "oltRx", type: snmp.ObjectType.Integer, maxAccess: ro() }],
    tableIndex: [{ columnName: "idxPon" }, { columnName: "idxOnu" }],
  });

  for (const o of onus) {
    const ifIndex = encodePonIfIndex(o.pon, profile.ifIndex);
    if (o.phase !== undefined) mib.addTableRow("zteOnuPhase", [ifIndex, o.onu, o.phase]);
    if (o.onuRx !== undefined || o.onuTx !== undefined) mib.addTableRow("zteOnuPower", [ifIndex, o.onu, 1, o.onuRx ?? 65535, o.onuTx ?? 65535]);
    if (o.oltRx !== undefined) mib.addTableRow("zteOltRx", [ifIndex, o.onu, o.oltRx]);
  }

  const socket = sockets[0];
  if (!socket) throw new Error("Agent SNMP uji tidak membuat soket");
  await new Promise<void>((resolve, reject) => {
    socket.once("listening", () => resolve());
    socket.once("error", reject);
  });
  const { port } = socket.address() as AddressInfo;

  return {
    port,
    profile,
    close: () => new Promise<void>((resolve) => agent.close(() => resolve())),
  };
}
