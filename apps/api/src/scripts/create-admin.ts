/**
 * Buat akun owner pertama.
 *   corepack pnpm --filter @omvi/api create-admin --email owner@contoh.id --name "Nama Owner"
 * Password diminta lewat --password; bila kosong dibuatkan acak dan ditampilkan SEKALI.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { staff, staffRoles } from "@omvi/db";
import { createLoginAccount } from "../lib/accounts";
import { db, pool } from "../db";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    password: { type: "string" },
    role: { type: "string", default: "owner" },
  },
});

if (!values.email || !values.name) {
  console.error('Pemakaian: create-admin --email <email> --name "<nama>" [--password <pw>] [--role owner|super_admin]');
  process.exit(1);
}
const role = values.role === "super_admin" ? "super_admin" : "owner";
const password = values.password ?? randomBytes(12).toString("base64url");

try {
  const user = await createLoginAccount({ name: values.name, email: values.email, password });
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(staff).values({ name: values.name!, userId: user.id }).returning();
    await tx.insert(staffRoles).values({ staffId: row!.id, role });
  });
  console.log(`Akun ${role} dibuat: ${user.email}`);
  if (!values.password) console.log(`Password sementara (simpan & segera ganti): ${password}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
