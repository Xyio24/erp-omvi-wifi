import { HTTPException } from "hono/http-exception";
import { auth } from "../auth";

/**
 * Buat akun login (email + password) tanpa endpoint sign-up publik.
 * Dipakai menu Pegawai dan skrip create-admin.
 */
export async function createLoginAccount(input: { name: string; email: string; password: string }) {
  const ctx = await auth.$context;
  const email = input.email.trim().toLowerCase();
  if (input.password.length < 8) throw new HTTPException(400, { message: "Password minimal 8 karakter" });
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

export async function setLoginPassword(userId: string, password: string) {
  if (password.length < 8) throw new HTTPException(400, { message: "Password minimal 8 karakter" });
  const ctx = await auth.$context;
  await ctx.internalAdapter.updatePassword(userId, await ctx.password.hash(password));
}
