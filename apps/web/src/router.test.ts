import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

// Klien auth membaca window.location.origin saat modul dimuat; uji ini berjalan di node.
vi.hoisted(() => {
  Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } });
});

async function leafRouteId(path: string): Promise<string | undefined> {
  const { createAppRouter } = await import("./router");
  const router = createAppRouter(new QueryClient());
  return router.matchRoutes(path, {}).at(-1)?.routeId;
}

describe("404 per kerangka", () => {
  it("alamat teknisi yang tidak ada tetap di kerangka teknisi, alamat lain di kerangka kantor", async () => {
    expect(await leafRouteId("/teknisi/tidak-ada")).toBe("/teknisi/$");
    expect(await leafRouteId("/teknisi/akun/lebih")).toBe("/teknisi/$");
    expect(await leafRouteId("/teknisi")).toBe("/teknisi/");
    expect(await leafRouteId("/teknisi/antrean")).toBe("/teknisi/antrean");
    expect(await leafRouteId("/tidak-ada")).toBe("/app/$");
  });
});
