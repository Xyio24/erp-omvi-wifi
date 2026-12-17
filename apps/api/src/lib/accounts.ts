import { passwordPolicyMessage } from "@omvi/core";
import { eq, session } from "@omvi/db";
import { HTTPException } from "hono/http-exception";
import { auth } from "../auth";
import { db } from "../db";

function assertPasswordPolicy(password: string, context: { email?: string; name?: string }) {
  const issue = passwordPolicyMessage(password, context);
  if (issue) throw new HTTPException(400, { message: issue });
}

/**
 * Buat akun login (email + password) tanpa endpoint sign-up publik.
 * Dipakai menu Pegawai dan skrip create-admin. Password wajib lolos kebijakan (packages/core/src/password-policy.ts).
 */
export async function createLoginAccount(input: { name: string; email: string; password: string }) {
  const ctx = await auth.$context;
  const email = input.email.trim().toLowerCase();
  assertPasswordPolicy(input.password, { email, name: input.name });
  if (await ctx.internalAdapter.findUserByEmail(email)) {
    throw new HTTPException(409, { message: "Email sudah dipakai akun lain" });
  }
  const user = await ctx.internalAdapter.createUser({ name: input.name, email, emailVerified: true }, { method: "admin" });
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash(input.password),
  });
  return user;
}

/** Periksa kebijakan password untuk akun tertentu TANPA mengubah apa pun (dipanggil sebelum transaksi yang memuat perubahan lain). */
export async function assertLoginPasswordAllowed(userId: string, password: string) {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.findUserById(userId);
  assertPasswordPolicy(password, { email: user?.email, name: user?.name });
}

/**
 * Ganti password akun dan akhiri SEMUA sesi akun itu: sesi yang mungkin sudah dicuri tidak boleh tetap hidup
 * setelah password direset.
 */
export async function setLoginPassword(userId: string, password: string) {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.findUserById(userId);
  assertPasswordPolicy(password, { email: user?.email, name: user?.name });
  await ctx.internalAdapter.updatePassword(userId, await ctx.password.hash(password));
  await db.delete(session).where(eq(session.userId, userId));
}
