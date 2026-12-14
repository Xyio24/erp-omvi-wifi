/** Sesi untuk area teknisi: tetap bisa dibuka tanpa sinyal memakai identitas terakhir yang tersimpan. */
import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { isUnauthorized } from "../lib/api";
import { meQuery } from "../lib/queries";
import type { Me } from "../lib/types";
import { cachedMe, wipeLocalData } from "./local-store";
import { bindLocalDataToUser, isMe } from "./owner";
import { clearApiCache } from "./register";

/** Kegagalan jaringan (bukan jawaban server): fetch melempar TypeError. */
export const isNetworkFailure = (e: unknown) => e instanceof TypeError || (typeof navigator !== "undefined" && !navigator.onLine);

export async function requireTechnicianSession({ context, location }: { context: { queryClient: QueryClient }; location: { href: string } }) {
  let me: Me;
  try {
    me = await context.queryClient.ensureQueryData(meQuery);
  } catch (e) {
    if (isUnauthorized(e)) {
      // Sesi habis: cache API (data pelanggan WO) tidak boleh tersisa untuk pemakai berikutnya
      await clearApiCache();
      throw redirect({ to: "/login", search: { redirect: location.href } });
    }
    if (isNetworkFailure(e)) {
      const cached = await cachedMe.get().catch(() => undefined);
      if (isMe(cached)) {
        context.queryClient.setQueryData(meQuery.queryKey, cached);
        return;
      }
    }
    throw e;
  }
  // Hanya identitas (nama, peran), bukan token sesi. Bila pemiliknya berbeda dari data lokal yang ada
  // (sesi habis lalu akun lain masuk tanpa Keluar), data lokal akun sebelumnya dibersihkan dulu.
  // Gagal membersihkan = berhenti (jangan tampilkan data milik orang lain); gagal menyimpan identitas diabaikan.
  await bindLocalDataToUser(me, {
    getStored: () => cachedMe.get(),
    putStored: (m) => cachedMe.put(m).catch(() => undefined),
    wipeLocal: wipeLocalData,
    clearApi: clearApiCache,
  });
}
