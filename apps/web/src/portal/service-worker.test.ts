import { afterEach, describe, expect, it, vi } from "vitest";
import portalManifest from "../../public/portal.webmanifest?raw";
import { PORTAL_SW_SCOPE, PORTAL_SW_URL, registerPortalServiceWorker } from "./service-worker";

type NodeEmitter = {
  on(peristiwa: "unhandledRejection", pendengar: (alasan: unknown) => void): void;
  off(peristiwa: "unhandledRejection", pendengar: (alasan: unknown) => void): void;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("scope dan lokasi worker portal", () => {
  const manifest = JSON.parse(portalManifest) as { scope: string; start_url: string };

  it("scope worker sama dengan scope manifest, tetap /portal tanpa garis miring akhir", () => {
    expect(manifest.scope).toBe("/portal");
    expect(PORTAL_SW_SCOPE).toBe(manifest.scope);
    // start_url dan tautan Beranda ("/portal") serta halaman di bawahnya berada di dalam scope
    expect(manifest.start_url.startsWith(PORTAL_SW_SCOPE)).toBe(true);
    expect("/portal/bayar".startsWith(PORTAL_SW_SCOPE)).toBe(true);
  });

  it("scope sah tanpa header Service-Worker-Allowed: berkas di akar, batas scope maksimum adalah /", () => {
    const maxScope = new URL("./", `https://omvi.example.test${PORTAL_SW_URL}`).pathname;
    expect(maxScope).toBe("/");
    expect(PORTAL_SW_SCOPE.startsWith(maxScope)).toBe(true);
    // Jebakan yang dihindari: dari /portal/sw.js batas maksimum "/portal/" dan scope "/portal" ditolak
    const nested = new URL("./", "https://omvi.example.test/portal/sw.js").pathname;
    expect(PORTAL_SW_SCOPE.startsWith(nested)).toBe(false);
  });

  it("worker tidak mengontrol aplikasi staf, teknisi, atau halaman publik lain", () => {
    for (const path of ["/", "/login", "/teknisi", "/teknisi/akun", "/isolir", "/cek-tagihan", "/api/portal/home", "/assets/index.js"]) {
      expect(path.startsWith(PORTAL_SW_SCOPE), path).toBe(false);
    }
    for (const path of ["/portal", "/portal/masuk", "/portal/gangguan/abc"]) {
      expect(path.startsWith(PORTAL_SW_SCOPE), path).toBe(true);
    }
  });
});

describe("registerPortalServiceWorker", () => {
  it("build produksi: mendaftarkan /portal-sw.js dengan scope /portal", () => {
    vi.stubEnv("PROD", true);
    const register = vi.fn().mockResolvedValue({});
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    registerPortalServiceWorker();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith("/portal-sw.js", { scope: "/portal" });
  });

  it("galat pendaftaran ditelan: penolakan register tidak menjadi unhandled rejection", async () => {
    vi.stubEnv("PROD", true);
    // Fungsi polos, bukan vi.fn().mockRejectedValue: spy Vitest memasang penangannya sendiri pada promise yang
    // dikembalikan, jadi penolakan tampak tertangani meski .catch di pendaftar dihapus dan tes ini tidak akan gagal.
    let panggilan = 0;
    const register = () => {
      panggilan++;
      return Promise.reject(new Error("SecurityError"));
    };
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    // Penolakan tanpa penangan dilaporkan Node sesudah antrean mikrotugas habis; tunggu lewat satu putaran timer.
    // Tanpa .catch di pendaftar, penolakan itu sampai ke pendengar di bawah dan aserti terakhir gagal.
    // tsconfig src hanya memuat tipe peramban (tanpa @types/node), jadi bentuk process yang dipakai diketik di sini.
    const proses = (globalThis as unknown as { process: NodeEmitter }).process;
    const takTertangani: unknown[] = [];
    const catat = (alasan: unknown) => {
      takTertangani.push(alasan);
    };
    proses.on("unhandledRejection", catat);
    try {
      registerPortalServiceWorker();
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      proses.off("unhandledRejection", catat);
    }
    expect(panggilan).toBe(1);
    expect(takTertangani).toEqual([]);
  });

  it("server pengembangan: tidak mendaftar", () => {
    vi.stubEnv("PROD", false);
    const register = vi.fn().mockResolvedValue({});
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    registerPortalServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it("peramban tanpa service worker (mis. HTTP non-lokal): tidak melempar galat", () => {
    vi.stubEnv("PROD", true);
    vi.stubGlobal("navigator", {});
    expect(() => registerPortalServiceWorker()).not.toThrow();
  });
});
