/**
 * Uji rotasi OMVI_ENCRYPTION_KEY (src/lib/key-rotation.ts) terhadap database uji.
 * Kunci lama = kunci env yang juga dipakai tes lain; di akhir dirotasi balik supaya tes lain
 * tetap bisa membaca kredensial yang mereka simpan.
 */
import { randomBytes } from "node:crypto";
import { and, auditLogs, desc, eq, inArray, like, networkDevices, olts } from "@omvi/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { findEncryptedColumns, KeyRotationError, rotateEncryptionKey } from "../src/lib/key-rotation";
import { createSecretBox } from "../src/lib/secrets";

const OLD_KEY = env.OMVI_ENCRYPTION_KEY;
const NEW_KEY = randomBytes(32).toString("base64");
const oldBox = createSecretBox(OLD_KEY);
const newBox = createSecretBox(NEW_KEY);
const PREFIX = "UJI-ROTASI-";

async function fixtureValues() {
  const routers = await db
    .select({ name: networkDevices.name, password: networkDevices.passwordEnc, snmp: networkDevices.snmpCommunityEnc })
    .from(networkDevices)
    .where(like(networkDevices.name, `${PREFIX}%`))
    .orderBy(networkDevices.name);
  const [olt] = await db.select({ cli: olts.cliPasswordEnc, snmp: olts.snmpCommunityEnc }).from(olts).where(eq(olts.name, `${PREFIX}OLT`));
  return { routers, olt: olt! };
}

beforeAll(async () => {
  await db.insert(networkDevices).values([
    { name: `${PREFIX}R1`, host: "192.0.2.11", username: "admin", passwordEnc: oldBox.encrypt("rahasia-r1"), snmpCommunityEnc: oldBox.encrypt("komunitas-r1") },
    { name: `${PREFIX}R2`, host: "192.0.2.12", username: "admin", passwordEnc: oldBox.encrypt("rahasia-r2"), snmpCommunityEnc: null },
  ]);
  await db.insert(olts).values({ name: `${PREFIX}OLT`, mgmtHost: "192.0.2.20", cliPasswordEnc: oldBox.encrypt("rahasia-olt"), snmpCommunityEnc: oldBox.encrypt("komunitas-olt") });
});

afterAll(async () => {
  await db.delete(networkDevices).where(like(networkDevices.name, `${PREFIX}%`));
  await db.delete(olts).where(like(olts.name, `${PREFIX}%`));
  await db.delete(auditLogs).where(eq(auditLogs.action, "rotate_encryption_key"));
  await pool.end();
});

describe("rotasi kunci enkripsi", () => {
  it("menemukan semua kolom kredensial *_enc secara otomatis", async () => {
    const cols = (await findEncryptedColumns(db)).map((c) => `${c.table}.${c.column}`);
    for (const expected of [
      "network_devices.password_enc",
      "network_devices.snmp_community_enc",
      "olts.cli_password_enc",
      "olts.snmp_community_enc",
      "onu_devices.superadmin_pass_enc",
    ]) {
      expect(cols).toContain(expected);
    }
  });

  it("menolak kunci baru yang sama dengan kunci lama", async () => {
    await expect(rotateEncryptionKey(db, { oldKey: OLD_KEY, newKey: OLD_KEY }, { apply: true })).rejects.toThrow(KeyRotationError);
  });

  it("simulasi (tanpa apply) menghitung tapi tidak mengubah apa pun", async () => {
    const before = await fixtureValues();
    const report = await rotateEncryptionKey(db, { oldKey: OLD_KEY, newKey: NEW_KEY }, { apply: false });
    expect(report.applied).toBe(false);
    expect(report.rotated).toBeGreaterThanOrEqual(5);
    expect(await fixtureValues()).toEqual(before);
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "rotate_encryption_key"));
    expect(audits).toHaveLength(0);
  });

  it("nilai yang tidak bisa dibuka membatalkan seluruh rotasi (tidak ada perubahan sebagian)", async () => {
    const strangerKey = createSecretBox(randomBytes(32).toString("base64"));
    await db.insert(networkDevices).values({ name: `${PREFIX}ZZ-ASING`, host: "192.0.2.99", passwordEnc: strangerKey.encrypt("x") });
    const before = await fixtureValues();
    await expect(rotateEncryptionKey(db, { oldKey: OLD_KEY, newKey: NEW_KEY }, { apply: true })).rejects.toThrow(
      /network_devices\.password_enc/,
    );
    expect(await fixtureValues()).toEqual(before);
    await db.delete(networkDevices).where(eq(networkDevices.name, `${PREFIX}ZZ-ASING`));
  });

  it("apply: semua nilai dienkripsi ulang dengan kunci baru & tercatat di audit tanpa rahasia", async () => {
    const report = await rotateEncryptionKey(db, { oldKey: OLD_KEY, newKey: NEW_KEY }, { apply: true });
    expect(report.applied).toBe(true);
    expect(report.alreadyNew).toBe(0);
    const routerPw = report.columns.find((c) => c.table === "network_devices" && c.column === "password_enc");
    expect(routerPw?.rotated).toBeGreaterThanOrEqual(2);

    const { routers, olt } = await fixtureValues();
    expect(routers.map((r) => newBox.decrypt(r.password!))).toEqual(["rahasia-r1", "rahasia-r2"]);
    expect(newBox.decrypt(routers[0]!.snmp!)).toBe("komunitas-r1");
    expect(routers[1]!.snmp).toBeNull();
    expect(newBox.decrypt(olt.cli!)).toBe("rahasia-olt");
    expect(newBox.decrypt(olt.snmp!)).toBe("komunitas-olt");
    expect(() => oldBox.decrypt(olt.cli!)).toThrow();

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "rotate_encryption_key"), eq(auditLogs.entityType, "system")))
      .orderBy(desc(auditLogs.id))
      .limit(1);
    expect(audit?.actorUserId).toBeNull();
    const serialized = JSON.stringify(audit);
    expect(serialized).toContain(`"rotated":${report.rotated}`);
    for (const secret of ["rahasia-r1", "rahasia-olt", OLD_KEY, NEW_KEY]) expect(serialized).not.toContain(secret);
  });

  it("aman dijalankan ulang: nilai yang sudah memakai kunci baru dilewati", async () => {
    const report = await rotateEncryptionKey(db, { oldKey: OLD_KEY, newKey: NEW_KEY }, { apply: true });
    expect(report.rotated).toBe(0);
    expect(report.alreadyNew).toBeGreaterThanOrEqual(5);
  });

  it("rotasi balik ke kunci env (memulihkan keadaan untuk tes lain)", async () => {
    const report = await rotateEncryptionKey(db, { oldKey: NEW_KEY, newKey: OLD_KEY }, { apply: true });
    expect(report.rotated).toBeGreaterThanOrEqual(5);
    const { olt } = await fixtureValues();
    expect(oldBox.decrypt(olt.cli!)).toBe("rahasia-olt");
    const names = (await db.select({ name: networkDevices.name }).from(networkDevices).where(inArray(networkDevices.name, [`${PREFIX}R1`, `${PREFIX}R2`]))).length;
    expect(names).toBe(2);
  });
});
