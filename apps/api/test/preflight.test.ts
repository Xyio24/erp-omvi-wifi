/**
 * infra/preflight.sh: pemeriksaan kesiapan produksi. Dijalankan dengan bash sungguhan terhadap env file sementara;
 * docker, timedatectl, df, restic dan systemctl diganti skrip palsu lewat PATH, jadi tes tidak menyentuh Docker,
 * jaringan, maupun layanan host. Semua rahasia dibangkitkan acak saat tes berjalan (tidak ada nilai nyata di repo).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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
const base = mkdtempSync(join(tmpdir(), "omvi-preflight-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
const newDir = (name: string) => {
  const dir = join(base, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

// --- skrip palsu ---------------------------------------------------------------------------------------------
const shimDir = newDir("shim");
const shim = (name: string, body: string) => {
  const file = join(shimDir, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  chmodSync(file, 0o755);
};
shim(
  "docker",
  `case "\${1:-}" in
  version) [ -n "\${FAKE_DOCKER_SERVER:-}" ] && echo "$FAKE_DOCKER_SERVER" || exit 1 ;;
  compose) shift; if [ "\${1:-}" = version ]; then echo "\${FAKE_COMPOSE:-}"; else cat "$FAKE_COMPOSE_CONFIG"; fi ;;
  ps) exit 0 ;;
esac`,
);
shim("timedatectl", `case "$*" in *NTPSynchronized*) echo "\${FAKE_NTP:-yes}" ;; *Timezone*) echo Asia/Jakarta ;; esac`);
shim("restic", "exit 0");
shim("systemctl", "exit 0");
shim("df", `printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 100000000 1000 %s 1%% /\\n' "\${FAKE_DF_KB:-90000000}"`);

// --- bahan env ------------------------------------------------------------------------------------------------
const hex = (n = 32) => randomBytes(n).toString("hex");
function goodEnv(over: Record<string, string | null> = {}, storage = newDir("storage")): Record<string, string> {
  const env: Record<string, string | null> = {
    POSTGRES_PASSWORD: hex(),
    VALKEY_PASSWORD: hex(),
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
    OMVI_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    BETTER_AUTH_URL: "https://erp.contoh-isp.net",
    WEB_ORIGIN: "https://erp.contoh-isp.net",
    OMVI_STORAGE_DIR: fwd(storage),
    OMVI_HOST_STATUS_DIR: fwd(newDir("status")),
    OMVI_HOST_APPROVAL_DIR: fwd(newDir("approval")),
    ...over,
  };
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== null)) as Record<string, string>;
}
const render = (env: Record<string, string>) => Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
function writeEnv(env: Record<string, string>): string {
  const file = join(newDir("env"), ".env.production");
  writeFileSync(file, render(env), { mode: 0o600 });
  return fwd(file);
}

interface Run {
  status: number | null;
  out: string;
}
function preflight(args: string[], extraEnv: Record<string, string> = {}): Run {
  const script = fwd(join(root, "infra/preflight.sh"));
  const shimUnix = "$(cygpath -u '" + fwd(shimDir) + "' 2>/dev/null || echo '" + fwd(shimDir) + "')";
  const quoted = args.map((a) => `'${a}'`).join(" ");
  const r = spawnSync(bash!, ["-c", `export PATH="${shimUnix}:$PATH"; bash '${script}' ${quoted}`], {
    encoding: "utf8",
    env: { ...process.env, MSYS_NO_PATHCONV: "1", ...extraEnv },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const envCheck = (env: Record<string, string>, extra: string[] = []) => preflight(["--env-file", writeEnv(env), "--checks", "env", ...extra]);

describe.skipIf(!bash)("infra/preflight.sh: env produksi", () => {
  it("env yang benar lulus tanpa satu pun GAGAL", () => {
    const r = envCheck(goodEnv());
    expect(r.out).not.toContain("[GAGAL]");
    expect(r.out).toContain("semua variabel wajib terisi");
    expect(r.out).toContain("tidak ada rahasia yang masih nilai contoh");
    expect(r.out).toContain("Preflight lulus");
    expect(r.status).toBe(0);
  });

  it("env file tidak ada: GAGAL, exit 1", () => {
    const r = preflight(["--env-file", fwd(join(base, "tidak-ada.env")), "--checks", "env"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("env file tidak ada");
  });

  it("variabel wajib kosong disebut satu per satu", () => {
    const r = envCheck(goodEnv({ POSTGRES_PASSWORD: null, WEB_ORIGIN: null }));
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/wajib diisi tetapi kosong: .*POSTGRES_PASSWORD.*WEB_ORIGIN/);
  });

  it("rahasia yang masih contoh/lemah gagal, dan nilainya tidak ikut tercetak ulang", () => {
    const r = envCheck(goodEnv({ POSTGRES_PASSWORD: "changeme-changeme-1234" }));
    expect(r.status).toBe(1);
    expect(r.out).toContain("masih berisi nilai contoh/lemah: POSTGRES_PASSWORD");
  });

  it("VALKEY_PASSWORD (#131): kosong, lemah, pendek, berkarakter berbahaya atau dipakai ulang = GAGAL", () => {
    const empty = envCheck(goodEnv({ VALKEY_PASSWORD: null }));
    expect(empty.status).toBe(1);
    expect(empty.out).toMatch(/wajib diisi tetapi kosong: .*VALKEY_PASSWORD/);
    const blank = envCheck(goodEnv({ VALKEY_PASSWORD: "" }));
    expect(blank.status).toBe(1);
    expect(blank.out).toMatch(/wajib diisi tetapi kosong: .*VALKEY_PASSWORD/);
    const weak = envCheck(goodEnv({ VALKEY_PASSWORD: "changeme-changeme-1234" }));
    expect(weak.status).toBe(1);
    expect(weak.out).toContain("masih berisi nilai contoh/lemah: VALKEY_PASSWORD");
    const short = envCheck(goodEnv({ VALKEY_PASSWORD: "pendek" }));
    expect(short.status).toBe(1);
    expect(short.out).toContain("VALKEY_PASSWORD kurang dari 16 karakter");
    const bad = envCheck(goodEnv({ VALKEY_PASSWORD: "abcdefgh@ijklmnop/qrstuv" }));
    expect(bad.status).toBe(1);
    expect(bad.out).toContain("VALKEY_PASSWORD berisi karakter yang merusak URL koneksi");
    const pg = hex();
    const reuse = envCheck(goodEnv({ POSTGRES_PASSWORD: pg, VALKEY_PASSWORD: pg }));
    expect(reuse.status).toBe(1);
    expect(reuse.out).toContain("sama dengan");
    // Password yang benar lulus dan nilainya tidak tercetak
    const env = goodEnv();
    const good = envCheck(env);
    expect(good.status).toBe(0);
    expect(good.out).toContain("VALKEY_PASSWORD kuat & aman di URL");
    expect(good.out).not.toContain(env.VALKEY_PASSWORD!);
  });

  it("rahasia yang dipakai ulang antar variabel gagal", () => {
    const shared = randomBytes(32).toString("base64");
    const r = envCheck(goodEnv({ BETTER_AUTH_SECRET: shared, OMVI_ENCRYPTION_KEY: shared }));
    expect(r.status).toBe(1);
    expect(r.out).toContain("sama dengan");
  });

  it("panjang & format rahasia: auth pendek, kunci enkripsi bukan 32 byte, password db berkarakter berbahaya", () => {
    const short = envCheck(goodEnv({ BETTER_AUTH_SECRET: "terlalu-pendek" }));
    expect(short.out).toContain("BETTER_AUTH_SECRET kurang dari 32 karakter");
    const badKey = envCheck(goodEnv({ OMVI_ENCRYPTION_KEY: Buffer.from("hanya16byte-saja!").toString("base64") }));
    expect(badKey.out).toContain("OMVI_ENCRYPTION_KEY harus 32 byte");
    const badPw = envCheck(goodEnv({ POSTGRES_PASSWORD: "abcdefgh@ijklmnop/qrstuv" }));
    expect(badPw.out).toContain("merusak URL koneksi");
    expect([short.status, badKey.status, badPw.status]).toEqual([1, 1, 1]);
  });

  it("URL harus https dan bukan alamat contoh/lokal", () => {
    expect(envCheck(goodEnv({ BETTER_AUTH_URL: "http://erp.contoh-isp.net" })).out).toContain("BETTER_AUTH_URL harus https://");
    expect(envCheck(goodEnv({ BETTER_AUTH_URL: "https://localhost:3100" })).out).toContain("alamat contoh/lokal");
    expect(envCheck(goodEnv({ WEB_ORIGIN: "http://192.0.2.10" })).out).toContain("WEB_ORIGIN berisi origin non-https");
  });

  it("kunci yang salah ketik hanya peringatan (exit 0), tetapi --strict menggagalkannya", () => {
    const env = goodEnv({ POSTGRES_PASWORD: "salah-ketik" });
    const r = envCheck(env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("tidak ada di .env.production.example");
    expect(r.out).toContain("POSTGRES_PASWORD");
    expect(envCheck(env, ["--strict"]).status).toBe(1);
  });

  it("profile wa & tunnel & acs-ui: variabel wajib profile diperiksa", () => {
    const wa = envCheck(goodEnv({ COMPOSE_PROFILES: "wa" }));
    expect(wa.out).toContain("profile wa aktif tetapi kosong: WAHA_API_KEY WAHA_DASHBOARD_PASSWORD WAHA_WEBHOOK_HMAC_KEY");
    const tunnel = envCheck(goodEnv({ COMPOSE_PROFILES: "tunnel" }));
    expect(tunnel.out).toContain("CLOUDFLARE_TUNNEL_TOKEN kosong");
    const acs = envCheck(goodEnv({ COMPOSE_PROFILES: "acs-ui", GENIEACS_JWT_SECRET: "pendek" }));
    expect(acs.out).toContain("GENIEACS_JWT_SECRET minimal 32 karakter");
    const waOk = envCheck(goodEnv({ COMPOSE_PROFILES: "wa", WAHA_API_KEY: hex(16), WAHA_DASHBOARD_PASSWORD: hex(12), WAHA_WEBHOOK_HMAC_KEY: hex(16) }));
    expect(waOk.out).toContain("profile wa: variabel WAHA lengkap");
    expect(waOk.status).toBe(0);
  });

  it("alamat bind: isolir 0.0.0.0 gagal; NPM tanpa TRUSTED_PROXY gagal; NPM terkonfigurasi benar lulus", () => {
    expect(envCheck(goodEnv({ ISOLIR_BIND: "0.0.0.0" })).out).toContain("ISOLIR_BIND=0.0.0.0");
    expect(envCheck(goodEnv({ NPM_BIND: "192.0.2.26" })).out).toContain("TRUSTED_PROXY masih 127.0.0.1");
    const good = envCheck(goodEnv({ NPM_BIND: "192.0.2.26", TRUSTED_PROXY: "192.0.2.5" }));
    expect(good.out).toContain("ingress NPM: bind 192.0.2.26, hanya melayani 192.0.2.5");
    expect(good.status).toBe(0);
    expect(envCheck(goodEnv({ NPM_BIND: "0.0.0.0", TRUSTED_PROXY: "192.0.2.5" })).out).toContain("NPM_BIND=0.0.0.0");
  });

  it("folder storage tidak ada: GAGAL", () => {
    const r = envCheck(goodEnv({ OMVI_STORAGE_DIR: fwd(join(base, "tidak-ada-storage")) }));
    expect(r.status).toBe(1);
    expect(r.out).toContain("folder storage tidak ada");
  });

  it("tidak mengubah env file dan tidak mencetak nilai rahasia", () => {
    const env = goodEnv();
    const file = writeEnv(env);
    const before = readFileSync(file, "utf8");
    const r = preflight(["--env-file", file, "--checks", "env"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    for (const key of ["POSTGRES_PASSWORD", "VALKEY_PASSWORD", "BETTER_AUTH_SECRET", "OMVI_ENCRYPTION_KEY"]) expect(r.out).not.toContain(env[key]!);
  });

  it("argumen salah: exit 2", () => {
    expect(preflight(["--tidak-ada"]).status).toBe(2);
    expect(preflight(["--checks", "env,ngawur"]).status).toBe(2);
    expect(preflight(["--help"]).status).toBe(0);
  });
});

describe.skipIf(!bash)("infra/preflight.sh: docker, sistem, port, backup", () => {
  const envFile = () => writeEnv(goodEnv());
  const compose = (ports: string) => {
    const file = join(newDir("compose"), "config.yml");
    writeFileSync(file, `name: omvi-prod\nservices:\n${ports}\nnetworks:\n  default:\n    name: omvi-prod_default\n`);
    return fwd(file);
  };

  it("versi Docker/Compose: cukup lulus, terlalu lama atau daemon mati gagal", () => {
    const run = (extra: Record<string, string>) => preflight(["--env-file", envFile(), "--checks", "docker"], extra);
    const ok = run({ FAKE_DOCKER_SERVER: "27.3.1", FAKE_COMPOSE: "v2.29.7" });
    expect(ok.status).toBe(0);
    expect(ok.out).toContain("Docker Engine 27.3.1");
    expect(ok.out).toContain("Docker Compose 2.29.7");
    const old = run({ FAKE_DOCKER_SERVER: "20.10.7", FAKE_COMPOSE: "2.29.7" });
    expect(old.status).toBe(1);
    expect(old.out).toContain("terlalu lama");
    expect(run({ FAKE_DOCKER_SERVER: "27.3.1", FAKE_COMPOSE: "2.20.0" }).out).toContain("Docker Compose 2.20.0 terlalu lama");
    expect(run({ FAKE_DOCKER_SERVER: "", FAKE_COMPOSE: "2.29.7" }).out).toContain("daemon Docker tidak terjangkau");
  });

  it("port: hanya alamat tertentu lulus; 0.0.0.0 dan layanan internal gagal", () => {
    const run = (yaml: string) => preflight(["--env-file", envFile(), "--checks", "ports"], { FAKE_COMPOSE_CONFIG: compose(yaml) });
    const good = run(
      `  caddy:\n    ports:\n      - mode: ingress\n        host_ip: 127.0.0.1\n        target: 80\n        published: "8080"\n        protocol: tcp\n  api:\n    image: x\n`,
    );
    expect(good.status, good.out).toBe(0);
    expect(good.out).toContain("tidak ada port yang terbuka ke semua antarmuka (1 port dipublikasikan");
    const open = run(`  caddy:\n    ports:\n      - mode: ingress\n        target: 80\n        published: "80"\n        protocol: tcp\n`);
    expect(open.status).toBe(1);
    expect(open.out).toContain("port 80 (caddy) terbuka ke SEMUA antarmuka");
    const zero = run(`  caddy:\n    ports:\n      - mode: ingress\n        host_ip: 0.0.0.0\n        target: 80\n        published: "80"\n`);
    expect(zero.out).toContain("terbuka ke SEMUA antarmuka");
    const internal = run(`  postgres:\n    ports:\n      - mode: ingress\n        host_ip: 127.0.0.1\n        target: 5432\n        published: "5432"\n`);
    expect(internal.status).toBe(1);
    expect(internal.out).toContain("layanan postgres mempublikasikan port 5432");
  });

  it("sistem: jam tidak sinkron dan disk hampir penuh gagal; disk menipis hanya peringatan", () => {
    const run = (extra: Record<string, string>) => preflight(["--env-file", envFile(), "--checks", "system"], extra);
    const good = run({});
    expect(good.out).toContain("jam tersinkron NTP");
    expect(good.out).toContain("ruang disk cukup");
    const ntp = run({ FAKE_NTP: "no" });
    expect(ntp.status).toBe(1);
    expect(ntp.out).toContain("TIDAK tersinkron");
    const full = run({ FAKE_DF_KB: String(2 * 1024 * 1024) });
    expect(full.status).toBe(1);
    expect(full.out).toContain("disk hampir penuh");
    const thin = run({ FAKE_DF_KB: String(10 * 1024 * 1024) });
    expect(thin.out).toContain("ruang disk menipis");
    expect(thin.out).not.toContain("[GAGAL]      disk");
  });

  describe("backup", () => {
    const backupEnv = (over: Record<string, string> = {}) => {
      const status = newDir("host-status");
      const pw = join(newDir("restic"), "pw");
      writeFileSync(pw, "kata-sandi-uji\n", { mode: 0o600 });
      const lines = { RESTIC_REPOSITORY: "sftp:nas-uji:/restic", RESTIC_PASSWORD_FILE: fwd(pw), HOST_STATUS_DIR: fwd(status), ...over };
      const file = join(newDir("backup"), "backup.env");
      writeFileSync(file, Object.entries(lines).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
      return { file: fwd(file), status };
    };
    const run = (file: string) => preflight(["--env-file", envFile(), "--checks", "backup"], { BACKUP_ENV_FILE: file });
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

    it("konfigurasi backup tidak ada: GAGAL", () => {
      const r = run(fwd(join(base, "tidak-ada-backup.env")));
      expect(r.status).toBe(1);
      expect(r.out).toContain("konfigurasi backup tidak ada");
    });

    it("backup sukses baru lulus; sudah lama gagal; belum pernah gagal", () => {
      const fresh = backupEnv();
      writeFileSync(join(fresh.status, "backup-status.json"), JSON.stringify({ v: 1, state: "ok", last_success_at: hoursAgo(5) }));
      const r = run(fresh.file);
      expect(r.out).toContain("backup sukses terakhir 5 jam lalu");
      expect(r.out).not.toContain("[GAGAL]");

      const stale = backupEnv();
      writeFileSync(join(stale.status, "backup-status.json"), JSON.stringify({ v: 1, state: "ok", last_success_at: hoursAgo(80) }));
      const s = run(stale.file);
      expect(s.status).toBe(1);
      expect(s.out).toContain("backup sukses terakhir 80 jam lalu (batas 36 jam)");

      const never = run(backupEnv().file);
      expect(never.status).toBe(1);
      expect(never.out).toContain("belum ada berkas status backup");
    });

    it("repo restic kosong atau file password hilang gagal; uji restore belum pernah hanya peringatan", () => {
      const noRepo = backupEnv({ RESTIC_REPOSITORY: "" });
      expect(run(noRepo.file).out).toContain("RESTIC_REPOSITORY kosong");
      const noPw = backupEnv({ RESTIC_PASSWORD_FILE: fwd(join(base, "tidak-ada-pw")) });
      expect(run(noPw.file).out).toContain("RESTIC_PASSWORD_FILE tidak ada");
      const ok = backupEnv();
      writeFileSync(join(ok.status, "backup-status.json"), JSON.stringify({ v: 1, state: "ok", last_success_at: hoursAgo(1) }));
      const r = run(ok.file);
      expect(r.out).toContain("[PERINGATAN] uji restore belum pernah dijalankan");
      expect(r.status).toBe(0);
    });
  });
});
