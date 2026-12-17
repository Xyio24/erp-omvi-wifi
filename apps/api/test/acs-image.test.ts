/**
 * infra/acs-image.sh (./infra/prod.sh acs-image-archive | acs-image-restore): arsip image GenieACS untuk NAS.
 * Dijalankan dengan bash sungguhan; `docker` diganti skrip palsu lewat PATH (docker save mengeluarkan byte tetap,
 * docker load menyimpan masukannya ke berkas), jadi tes tidak menyentuh Docker maupun image sungguhan.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fwd = (p: string) => p.replaceAll("\\", "/");

function findBash(): string | undefined {
  if (process.platform === "win32") {
    const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
    return existsSync(gitBash) ? gitBash : undefined;
  }
  return spawnSync("bash", ["--version"]).status === 0 ? "bash" : undefined;
}
const bash = findBash();
const base = mkdtempSync(join(tmpdir(), "omvi-acs-image-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
const newDir = (name: string) => {
  const dir = join(base, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const shimDir = newDir("shim");
const dockerLog = join(shimDir, "docker.log");
const loaded = join(shimDir, "loaded.tar");
writeFileSync(
  join(shimDir, "docker"),
  `#!/usr/bin/env bash
echo "$*" >> "${fwd(dockerLog)}"
case "\${1:-}" in
  image)
    # docker image inspect <image>: ada hanya bila FAKE_IMAGES berisi nama itu
    [[ " \${FAKE_IMAGES:-} " == *" \${3:-} "* ]] || exit 1 ;;
  save) printf 'ISI-IMAGE-PALSU %s\\n' "\${2:-}" ;;
  load) cat > "${fwd(loaded)}"; echo "Loaded image: fake" ;;
esac
`,
  { mode: 0o755 },
);
chmodSync(join(shimDir, "docker"), 0o755);

function acsImage(args: string[], extraEnv: Record<string, string> = {}) {
  const script = fwd(join(root, "infra/acs-image.sh"));
  const shimUnix = "$(cygpath -u '" + fwd(shimDir) + "' 2>/dev/null || echo '" + fwd(shimDir) + "')";
  const quoted = args.map((a) => `'${a}'`).join(" ");
  const r = spawnSync(bash!, ["-c", `export PATH="${shimUnix}:$PATH"; bash '${script}' ${quoted}`], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, MSYS_NO_PATHCONV: "1", OMVI_ENV_FILE: fwd(join(base, "tidak-ada.env")), GENIEACS_VERSION: "", ...extraEnv },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.skipIf(!bash)("infra/acs-image.sh: arsip image GenieACS", { timeout: 90_000 }, () => {
  it("archive: menyimpan omvi/genieacs:<versi> ke .tar.gz + .sha256, lalu restore memuatnya kembali utuh", () => {
    const dir = fwd(join(base, "nas", "acs"));
    const r = acsImage(["archive", dir], { FAKE_IMAGES: "omvi/genieacs:1.2.13" });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(base, "nas", "acs", "omvi-genieacs-1.2.13.tar.gz"))).toBe(true);
    expect(readFileSync(join(base, "nas", "acs", "omvi-genieacs-1.2.13.tar.gz.sha256"), "utf8")).toMatch(/^[0-9a-f]{64} [ *]omvi-genieacs-1\.2\.13\.tar\.gz\n$/);
    // Tidak ada sisa berkas sementara
    expect(existsSync(join(base, "nas", "acs", "omvi-genieacs-1.2.13.tar.gz.part"))).toBe(false);
    expect(readFileSync(dockerLog, "utf8")).toContain("save omvi/genieacs:1.2.13");

    const restored = acsImage(["restore", `${dir}/omvi-genieacs-1.2.13.tar.gz`]);
    expect(restored.status, restored.out).toBe(0);
    expect(restored.out).toContain("checksum cocok");
    expect(readFileSync(loaded, "utf8")).toBe("ISI-IMAGE-PALSU omvi/genieacs:1.2.13\n");
  });

  it("archive: versi dari GENIEACS_VERSION / env file; image belum dibangun gagal dengan petunjuk build", () => {
    const envFile = join(newDir("env"), ".env.production");
    writeFileSync(envFile, "GENIEACS_VERSION=1.2.99\n", { mode: 0o600 });
    const dir = fwd(join(base, "nas", "acs2"));
    const ok = acsImage(["archive", dir], { OMVI_ENV_FILE: fwd(envFile), FAKE_IMAGES: "omvi/genieacs:1.2.99" });
    expect(ok.status, ok.out).toBe(0);
    expect(existsSync(join(base, "nas", "acs2", "omvi-genieacs-1.2.99.tar.gz"))).toBe(true);

    const missing = acsImage(["archive", fwd(join(base, "nas", "acs3"))], { FAKE_IMAGES: "" });
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("image omvi/genieacs:1.2.13 belum ada");
    expect(missing.out).toContain("./infra/prod.sh build genieacs-cwmp");
    expect(existsSync(join(base, "nas", "acs3"))).toBe(false);

    // Versi tidak boleh membawa karakter berbahaya ke nama berkas / perintah
    const evil = acsImage(["archive", dir], { GENIEACS_VERSION: "1.2.13/../../x" });
    expect(evil.status).toBe(1);
    expect(evil.out).toContain("GENIEACS_VERSION tidak valid");
  });

  it("restore: checksum tidak cocok ditolak dan tidak ada yang dimuat; tanpa .sha256 hanya peringatan", () => {
    const dir = fwd(join(base, "nas", "acs4"));
    expect(acsImage(["archive", dir], { FAKE_IMAGES: "omvi/genieacs:1.2.13" }).status).toBe(0);
    const file = join(base, "nas", "acs4", "omvi-genieacs-1.2.13.tar.gz");
    const original = readFileSync(file);
    rmSync(loaded, { force: true });

    // Arsip diubah (tetap gzip valid) -> checksum berbeda
    writeFileSync(file, Buffer.concat([original, Buffer.from([0])]));
    const bad = acsImage(["restore", fwd(file)]);
    expect(bad.status).toBe(1);
    expect(bad.out).toContain("checksum TIDAK cocok");
    expect(existsSync(loaded)).toBe(false);

    // Tanpa berkas checksum: tetap bisa, dengan peringatan
    writeFileSync(file, original);
    rmSync(`${file}.sha256`);
    const warn = acsImage(["restore", fwd(file)]);
    expect(warn.status, warn.out).toBe(0);
    expect(warn.out).toContain("berkas checksum tidak ada");
    expect(existsSync(loaded)).toBe(true);
  });

  it("argumen salah: exit 2; berkas arsip tidak ada gagal", () => {
    expect(acsImage(["archive"]).status).toBe(2);
    expect(acsImage(["restore"]).status).toBe(2);
    expect(acsImage(["ngawur"]).status).toBe(2);
    const r = acsImage(["restore", fwd(join(base, "tidak-ada.tar.gz"))]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("berkas arsip tidak bisa dibaca");
  });
});

describe.skipIf(!bash)("infra/prod.sh: subperintah arsip GenieACS", { timeout: 60_000 }, () => {
  it("acs-image-archive / acs-image-restore diteruskan ke acs-image.sh tanpa membutuhkan env file", () => {
    const prod = fwd(join(root, "infra/prod.sh"));
    const shimUnix = "$(cygpath -u '" + fwd(shimDir) + "' 2>/dev/null || echo '" + fwd(shimDir) + "')";
    const run = (args: string) =>
      spawnSync(bash!, ["-c", `export PATH="${shimUnix}:$PATH"; bash '${prod}' ${args}`], {
        encoding: "utf8",
        timeout: 40_000,
        env: { ...process.env, MSYS_NO_PATHCONV: "1", OMVI_ENV_FILE: fwd(join(base, "tidak-ada.env")), GENIEACS_VERSION: "", FAKE_IMAGES: "omvi/genieacs:1.2.13" },
      });
    const dir = fwd(join(base, "nas", "via-prod"));
    const a = run(`acs-image-archive '${dir}'`);
    expect(a.status, a.stderr).toBe(0);
    expect(existsSync(join(base, "nas", "via-prod", "omvi-genieacs-1.2.13.tar.gz"))).toBe(true);
    const r = run(`acs-image-restore '${dir}/omvi-genieacs-1.2.13.tar.gz'`);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(root, "infra/prod.sh"), "utf8")).toContain("acs-image-archive");
  });
});
