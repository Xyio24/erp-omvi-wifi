/** Sesi untuk area teknisi: tetap bisa dibuka tanpa sinyal memakai identitas terakhir yang tersimpan. */
import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { isUnauthorized } from "../lib/api";
import { meQuery } from "../lib/queries";
import type { Me } from "../lib/types";
import { cachedMe } from "./local-store";

/** Kegagalan jaringan (bukan jawaban server): fetch melempar TypeError. */
export const isNetworkFailure = (e: unknown) => e instanceof TypeError || (typeof navigator !== "undefined" && !navigator.onLine);

const isMe = (v: unknown): v is Me => typeof v === "object" && v !== null && typeof (v as Me).id === "string" && Array.isArray((v as Me).roles);

export async function requireTechnicianSession({ context, location }: { context: { queryClient: QueryClient }; location: { href: string } }) {
  try {
    const me = await context.queryClient.ensureQueryData(meQuery);
    // Hanya identitas (nama, peran), bukan token sesi; dibuang saat keluar akun
    void cachedMe.put(me).catch(() => undefined);
  } catch (e) {
    if (isUnauthorized(e)) throw redirect({ to: "/login", search: { redirect: location.href } });
    if (isNetworkFailure(e)) {
      const cached = await cachedMe.get().catch(() => undefined);
      if (isMe(cached)) {
        context.queryClient.setQueryData(meQuery.queryKey, cached);
        return;
      }
    }
    throw e;
  }
}
