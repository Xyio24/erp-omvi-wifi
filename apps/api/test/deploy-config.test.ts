/**
 * Uji artefak deploy produksi (infra/): kebijakan docker-compose.prod.yml, kelengkapan
 * .env.production.example, Caddyfile, Dockerfile, dan fungsi bersama skrip backup (lib.sh).
 * Validasi yang butuh Docker (build image, compose config, smoke test, shellcheck) dijalankan
 * job "docker" di CI.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@omvi/db";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { EnvSchema } from "../src/env";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

interface Service {
  image?: string;
  build?: { target?: string };
  command?: string[];
  ports?: string[];
  restart?: string;
  logging?: { driver?: string; options?: Record<string, string> };
  mem_limit?: string;
  healthcheck?: { test?: string[]; disable?: boolean };
  profiles?: string[];
  networks?: string[];
  environment?: Record<string, string>;
  env_file?: { path: string; required: boolean }[];
  depends_on?: Record<string, { condition: string }>;
  pull_policy?: string;
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  user?: string;
  tmpfs?: string[];
  security_opt?: string[];
}

const composeText = read("infra/docker-compose.prod.yml");
const compose = parse(composeText, { merge: true }) as {
  name: string;
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean } | null>;
};
const services = compose.services;
const APP_SERVICES = ["migrate", "api", "worker", "poller"];
/** Alamat Valkey untuk app: password dari VALKEY_PASSWORD (wajib, keputusan #131). */
const REDIS_URL_PROD = "redis://:${VALKEY_PASSWORD:?VALKEY_PASSWORD wajib diisi di .env.production}@valkey:6379";
const ACS_SERVICES = ["mongodb", "genieacs-cwmp", "genieacs-nbi", "genieacs-fs", "genieacs-ui"];

/** KEY=nilai dari env file contoh; baris komentar "# KEY=..." dicatat sebagai terdokumentasi. */
function parseEnvExample(text: string) {
  const values = new Map<string, string>();
  const documented = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const active = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (active) {
      values.set(active[1]!, active[2]!);
      documented.add(active[1]!);
      continue;
    }
    const commented = /^#\s*([A-Z_][A-Z0-9_]*)=/.exec(line);
    if (commented) documented.add(commented[1]!);
  }
  return { values, documented };
}

const envExample = parseEnvExample(read(".env.production.example"));

describe("docker-compose.prod.yml", () => {
  it("nama project terpisah dari stack development", () => {
    const dev = parse(read("infra/docker-compose.yml")) as { name: string };
    expect(compose.name).toBe("omvi-prod");
    expect(compose.name).not.toBe(dev.name);
  });

  it("berisi semua service yang dibutuhkan", () => {
    expect(Object.keys(services).sort()).toEqual(
      ["api", "caddy", "cloudflared", "migrate", "poller", "postgres", "valkey", "waha", "worker", ...ACS_SERVICES].sort(),
    );
  });

  it("hanya caddy (dan CWMP/UI GenieACS di profile acs) yang mempublikasikan port, default hanya di 127.0.0.1", () => {
    for (const [name, svc] of Object.entries(services)) {
      if (name === "caddy" || name === "genieacs-cwmp" || name === "genieacs-ui") continue;
      expect(svc.ports, name).toBeUndefined();
    }
    const ports = services.caddy!.ports!;
    expect(ports.length).toBeGreaterThan(0);
    // Port 80/443 mengikuti CADDY_BIND; listener NPM punya bind sendiri (IP LAN server), keduanya default loopback
    const [web, npm, isolir] = [
      ports.filter((p) => !p.endsWith(":8081") && !p.endsWith(":8082")),
      ports.filter((p) => p.endsWith(":8081")),
      ports.filter((p) => p.endsWith(":8082")),
    ];
    for (const port of web) expect(port.startsWith("${CADDY_BIND:-127.0.0.1}:")).toBe(true);
    expect(web.map((p) => p.split(":").pop())).toEqual(["80", "443", "443/udp"]);
    expect(npm).toEqual(["${NPM_BIND:-127.0.0.1}:${NPM_PORT:-8081}:8081"]);
    // Listener halaman isolir: bind sendiri (IP LAN server), default loopback
    expect(isolir).toEqual(["${ISOLIR_BIND:-127.0.0.1}:${ISOLIR_PORT:-8082}:8082"]);
  });

  it("ingress NPM: Caddy menerima TRUSTED_PROXY (default tidak ada yang dipercaya) & header IP klien", () => {
    const env = services.caddy!.environment!;
    expect(env.TRUSTED_PROXY).toBe("${TRUSTED_PROXY:-127.0.0.1}");
    expect(env.CLIENT_IP_HEADER).toBe("${CLIENT_IP_HEADER:-X-Forwarded-For}");
  });

  it("API hanya memercayai header IP klien dari peer privat (Caddy di jaringan Docker)", () => {
    expect(services.api!.environment?.API_TRUSTED_PROXIES).toBe("${API_TRUSTED_PROXIES:-private}");
    for (const name of ["migrate", "worker", "poller"]) expect(services[name]!.environment?.API_TRUSTED_PROXIES, name).toBeDefined();
  });

  it("pertukaran status dengan host: status read-only, hanya folder persetujuan yang bisa ditulis container", () => {
    type Mount = { type: string; source: string; target: string; read_only?: boolean };
    const api = services.api as unknown as { volumes: Mount[]; environment: Record<string, string> };
    const status = api.volumes.find((m) => m.target === "/app/host-status")!;
    const approval = api.volumes.find((m) => m.target === "/app/host-approval")!;
    expect(status).toMatchObject({ type: "bind", source: "${OMVI_HOST_STATUS_DIR:-/srv/omvi/host-status}", read_only: true });
    expect(approval.type).toBe("bind");
    expect(approval.source).toBe("${OMVI_HOST_APPROVAL_DIR:-/srv/omvi/host-approval}");
    expect(approval.read_only).toBeUndefined();
    expect(api.environment.HOST_STATUS_DIR).toBe("/app/host-status");
    expect(api.environment.HOST_APPROVAL_DIR).toBe("/app/host-approval");
    // Tidak ada mount lain ke host selain storage (tidak ada docker.sock, /etc, dll.)
    expect(api.volumes.map((m) => m.target).sort()).toEqual(["/app/host-approval", "/app/host-status", "/app/storage"]);
    for (const name of ["worker", "poller", "migrate", "caddy", "postgres", "valkey"]) {
      const targets = ((services[name] as unknown as { volumes?: Mount[] | string[] }).volumes ?? []).map((m) => (typeof m === "string" ? m : m.target));
      expect(targets.join(), name).not.toMatch(/host-(status|approval)/);
    }
    expect(composeText).not.toContain("docker.sock");
  });

  it("setiap service punya restart, rotasi log, batas memori & health check", () => {
    for (const [name, svc] of Object.entries(services)) {
      expect(svc.logging?.driver, name).toBe("json-file");
      expect(svc.logging?.options?.["max-size"], name).toBeTruthy();
      expect(svc.logging?.options?.["max-file"], name).toBeTruthy();
      expect(svc.mem_limit, name).toBeTruthy();
      expect(svc.security_opt, name).toContain("no-new-privileges:true");
      if (name === "migrate") {
        expect(svc.restart).toBe("no");
        expect(svc.healthcheck?.disable).toBe(true);
      } else {
        expect(svc.restart, name).toBe("unless-stopped");
        expect(svc.healthcheck?.test?.length, name).toBeGreaterThan(0);
      }
    }
  });

  it("migrasi DB berjalan sekali sebelum api & worker start", () => {
    expect(services.migrate!.command).toEqual(["node", "dist/migrate.mjs"]);
    expect(services.migrate!.depends_on?.postgres?.condition).toBe("service_healthy");
    for (const name of ["api", "worker", "poller"]) {
      expect(services[name]!.depends_on?.migrate?.condition, name).toBe("service_completed_successfully");
      expect(services[name]!.depends_on?.postgres?.condition, name).toBe("service_healthy");
      expect(services[name]!.depends_on?.valkey?.condition, name).toBe("service_healthy");
    }
  });

  it("api, migrasi & worker memakai satu image lokal yang tidak pernah ditarik dari registry", () => {
    const image = services.api!.image;
    expect(image).toMatch(/^omvi\/api:/);
    expect(services.api!.build?.target).toBe("api");
    expect(services.caddy!.build?.target).toBe("web");
    for (const name of [...APP_SERVICES, "caddy"]) expect(services[name]!.pull_policy, name).toBe("never");
    for (const name of APP_SERVICES) expect(services[name]!.image, name).toBe(image);
  });

  it("worker: service inti dengan health check heartbeat", () => {
    const worker = services.worker!;
    expect(worker.profiles).toBeUndefined();
    expect(worker.command).toEqual(["node", "/app/apps/worker/dist/index.mjs"]);
    expect(worker.environment?.HEALTHCHECK_FILE).toBe("/tmp/worker.alive");
    // Variabel app lain tetap terwarisi dari anchor
    expect(worker.environment?.REDIS_URL).toBe(REDIS_URL_PROD);
  });

  it("poller NOC: service inti dengan health check heartbeat, satu image dengan api", () => {
    const poller = services.poller!;
    expect(poller.profiles).toBeUndefined();
    expect(poller.command).toEqual(["node", "/app/apps/poller/dist/index.mjs"]);
    expect(poller.environment?.HEALTHCHECK_FILE).toBe("/tmp/poller.alive");
    expect(poller.environment?.REDIS_URL).toBe(REDIS_URL_PROD);
    // Tidak butuh storage maupun folder host
    expect((poller as unknown as { volumes?: unknown[] }).volumes).toBeUndefined();
    // Harus bisa menjangkau OLT & router di LAN (jaringan edge, bukan hanya data internal)
    expect(poller.networks).toContain("edge");
  });

  it("layanan opsional di profile: waha (wa) & cloudflared (tunnel); inti tanpa profile", () => {
    expect(services.waha!.profiles).toEqual(["wa"]);
    expect(services.cloudflared!.profiles).toEqual(["tunnel"]);
    for (const name of ["postgres", "valkey", "migrate", "api", "worker", "poller", "caddy"]) {
      expect(services[name]!.profiles, name).toBeUndefined();
    }
  });

  it("GenieACS: semua service opsional di profile acs (UI di acs-ui), mati bawaan", () => {
    for (const name of ["mongodb", "genieacs-cwmp", "genieacs-nbi", "genieacs-fs"]) expect(services[name]!.profiles, name).toEqual(["acs"]);
    expect(services["genieacs-ui"]!.profiles).toEqual(["acs-ui"]);
    expect(envExample.values.get("COMPOSE_PROFILES")).toBe("");
  });

  it("GenieACS: versi image dikunci (bukan latest) dan tidak ditarik dari registry bila dibangun lokal", () => {
    const mongo = services.mongodb!.image!;
    expect(mongo).toMatch(/^\$\{MONGO_IMAGE:-mongo:\d+\.\d+\.\d+\}$/);
    const acsImage = services["genieacs-cwmp"]!.image!;
    expect(acsImage).toMatch(/^omvi\/genieacs:\$\{GENIEACS_VERSION:-\d+\.\d+\.\d+\}$/);
    for (const name of ["genieacs-cwmp", "genieacs-nbi", "genieacs-fs", "genieacs-ui"]) {
      expect(services[name]!.image, name).toBe(acsImage);
      expect(services[name]!.pull_policy, name).toBe("never");
    }
    const dockerfile = read("infra/docker/genieacs.Dockerfile");
    expect(dockerfile).toMatch(/^ARG GENIEACS_VERSION=\d+\.\d+\.\d+$/m);
    expect(dockerfile).not.toMatch(/genieacs@latest/);
    expect(composeText).not.toMatch(/mongo:latest|genieacs:latest/);
  });

  it("GenieACS: hanya CWMP (untuk ONT) dan UI (loopback) yang dipublikasikan; NBI/FS/MongoDB tidak pernah", () => {
    expect(services["genieacs-cwmp"]!.ports).toEqual(["${ACS_CWMP_BIND:-127.0.0.1}:${ACS_CWMP_PORT:-7547}:7547"]);
    expect(services["genieacs-ui"]!.ports).toEqual(["127.0.0.1:${GENIEACS_UI_PORT:-3300}:3000"]);
    for (const name of ["genieacs-nbi", "genieacs-fs", "mongodb"]) expect(services[name]!.ports, name).toBeUndefined();
    // Tidak ada pemetaan 7557/7567/27017 ke host di mana pun
    expect(composeText).not.toMatch(/:(7557|7567|27017)"/);
    expect(envExample.values.get("ACS_CWMP_BIND") ?? "127.0.0.1").not.toMatch(/0\.0\.0\.0/);
  });

  it("GenieACS: MongoDB hanya di jaringan internal acsdb; NBI hanya dijangkau worker (jaringan acs), tidak dari api/poller/postgres", () => {
    expect(services.mongodb!.networks).toEqual(["acsdb"]);
    for (const name of ["genieacs-cwmp", "genieacs-nbi", "genieacs-fs", "genieacs-ui"]) expect(services[name]!.networks, name).toEqual(["acsdb", "acs"]);
    expect(services.worker!.networks).toContain("acs");
    for (const name of ["api", "caddy", "poller", "waha"]) expect(services[name]!.networks ?? ["edge"], name).not.toContain("acs");
    // GenieACS tidak berbagi jaringan dengan api/postgres/valkey: NBI tanpa otentikasi tidak terjangkau dari api yang dibobol
    expect(compose.networks.acsdb?.internal).toBe(true);
    for (const name of ["api", "poller", "postgres", "valkey", "caddy"]) expect(services[name]!.networks ?? ["edge"], name).not.toContain("acsdb");
    for (const name of ["mongodb", "genieacs-cwmp", "genieacs-nbi", "genieacs-fs", "genieacs-ui"]) expect(services[name]!.networks, name).not.toContain("data");
    expect(compose.networks.acs?.internal).not.toBe(true); // port CWMP harus bisa dipublikasikan
  });

  it("GenieACS: container read-only tanpa capability; rahasia JWT hanya dari env file", () => {
    for (const name of ["genieacs-cwmp", "genieacs-nbi", "genieacs-fs", "genieacs-ui"]) {
      expect(services[name]!.read_only, name).toBe(true);
      expect(services[name]!.cap_drop, name).toEqual(["ALL"]);
    }
    expect(services["genieacs-cwmp"]!.environment?.GENIEACS_UI_JWT_SECRET).toBe("${GENIEACS_JWT_SECRET:-}");
    expect(envExample.values.get("GENIEACS_JWT_SECRET")).toBe("");
    // Container app tidak menerima rahasia GenieACS
    for (const name of APP_SERVICES) expect(services[name]!.environment?.GENIEACS_UI_JWT_SECRET, name).toBeUndefined();
  });

  it("GenieACS: worker mendapat saran alamat NBI internal; variabel dikenal skema env API", () => {
    expect(services.worker!.environment?.GENIEACS_NBI_URL).toBe("${GENIEACS_NBI_URL:-http://genieacs-nbi:7557}");
    expect(Object.keys(EnvSchema.shape)).toContain("GENIEACS_NBI_URL");
    expect(envExample.documented.has("GENIEACS_NBI_URL")).toBe(true);
    expect(parseEnvExample(read(".env.example")).documented.has("GENIEACS_NBI_URL")).toBe(true);
    // Alamat NBI publik ditolak skema env
    expect(EnvSchema.shape.GENIEACS_NBI_URL.safeParse("http://8.8.8.8:7557").success).toBe(false);
    expect(EnvSchema.shape.GENIEACS_NBI_URL.safeParse("http://genieacs-nbi:7557").success).toBe(true);
  });

  it("postgres & valkey hanya di jaringan internal tanpa akses internet", () => {
    expect(compose.networks.data?.internal).toBe(true);
    expect(services.postgres!.networks).toEqual(["data"]);
    expect(services.valkey!.networks).toEqual(["data"]);
    expect(services.caddy!.networks).toEqual(["edge"]);
    expect(services.api!.networks).toEqual(["data", "edge"]);
  });

  it("valkey: noeviction & AOF (syarat BullMQ)", () => {
    const cmd = services.valkey!.command!.join(" ");
    expect(cmd).toContain("--maxmemory-policy noeviction");
    expect(cmd).toContain("--appendonly yes");
  });

  it("valkey: password wajib (#131), tidak ada di baris perintah, dan semua app memakainya lewat REDIS_URL", () => {
    const valkey = services.valkey!;
    const cmd = valkey.command!.join(" ");
    // Password ditulis ke berkas konfigurasi di tmpfs lalu dimuat; nilainya tidak pernah jadi argumen proses
    expect(cmd).toContain("requirepass");
    expect(cmd).not.toMatch(/--requirepass/);
    expect(cmd).not.toContain("${VALKEY_PASSWORD");
    // Kosong = compose menolak mulai (bukan Valkey tanpa password diam-diam)
    expect(valkey.environment?.VALKEY_PASSWORD).toMatch(/^\$\{VALKEY_PASSWORD:\?/);
    expect(valkey.environment?.REDISCLI_AUTH).toMatch(/^\$\{VALKEY_PASSWORD:\?/);
    for (const name of APP_SERVICES) expect(services[name]!.environment?.REDIS_URL, name).toBe(REDIS_URL_PROD);
    // Pasangan ioredis/BullMQ: URL dengan password valid untuk skema env semua app
    expect(EnvSchema.shape.REDIS_URL.safeParse("redis://:abc123@valkey:6379").success).toBe(true);
    expect(() => new URL("redis://:abc123@valkey:6379")).not.toThrow();
  });

  it("pengerasan postgres, valkey & waha (#142): read-only, tanpa capability, tmpfs seperlunya", () => {
    for (const name of ["postgres", "valkey", "waha"]) {
      const svc = services[name]!;
      expect(svc.read_only, name).toBe(true);
      expect(svc.cap_drop, name).toEqual(["ALL"]);
      expect(svc.security_opt, name).toContain("no-new-privileges:true");
      // Hasil uji di server lokal: ketiganya berjalan tanpa capability tambahan
      expect(svc.cap_add, name).toBeUndefined();
      expect(svc.tmpfs?.some((t) => t.startsWith("/tmp:")), name).toBe(true);
    }
    expect(services.postgres!.tmpfs).toContain("/run/postgresql:size=4m,mode=1777");
    // Valkey langsung berjalan sebagai user valkey (bukan root yang menurunkan hak lewat entrypoint)
    expect(services.valkey!.user).toBe("999:1000");
    // Data tetap di volume bernama (satu-satunya yang bisa ditulis selain tmpfs)
    expect(composeText).toContain("pgdata:/home/postgres/pgdata");
    expect(composeText).toContain("valkeydata:/data");
    expect(composeText).toContain("waha_sessions:/app/.sessions");
  });

  it("container app & caddy read-only tanpa capability Linux", () => {
    for (const name of [...APP_SERVICES, "caddy", "cloudflared"]) {
      expect(services[name]!.read_only, name).toBe(true);
      expect(services[name]!.cap_drop, name).toEqual(["ALL"]);
    }
  });

  it("tidak ada rahasia tertulis langsung: hanya dari env file", () => {
    const secretKey = /PASSWORD|SECRET|TOKEN|API_KEY|ENCRYPTION_KEY|DATABASE_URL/;
    for (const [name, svc] of Object.entries(services)) {
      for (const [key, value] of Object.entries(svc.environment ?? {})) {
        if (!secretKey.test(key)) continue;
        expect(value === "" || String(value).includes("${"), `${name}.${key}`).toBe(true);
      }
    }
    expect(services.api!.environment?.DATABASE_URL).toContain("${POSTGRES_PASSWORD");
    for (const name of APP_SERVICES) {
      expect(services[name]!.env_file, name).toEqual([{ path: "${OMVI_ENV_FILE:-../.env.production}", required: true }]);
    }
  });

  it("rahasia khusus infrastruktur tidak diteruskan ke container app", () => {
    for (const name of APP_SERVICES) {
      expect(services[name]!.environment?.CLOUDFLARE_TUNNEL_TOKEN, name).toBe("");
      expect(services[name]!.environment?.WAHA_DASHBOARD_PASSWORD, name).toBe("");
    }
  });

  it("semua variabel wajib API tersedia di produksi (compose atau .env.production.example)", () => {
    const provided = new Set([...Object.keys(services.api!.environment ?? {}), ...envExample.values.keys()]);
    const required = Object.entries(EnvSchema.shape)
      .filter(([, schema]) => !schema.safeParse(undefined).success)
      .map(([key]) => key);
    expect(required.length).toBeGreaterThan(0);
    for (const key of required) expect(provided.has(key), key).toBe(true);
  });

  it("semua variabel interpolasi compose terdokumentasi di .env.production.example", () => {
    const texts = composeText + read("infra/docker-compose.waha-dashboard.yml");
    const vars = new Set([...texts.matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map((m) => m[1]!));
    vars.delete("OMVI_ENV_FILE"); // diisi infra/prod.sh
    vars.delete("WAHA_DASHBOARD_PORT"); // khusus override dashboard, dijelaskan di file itu
    for (const key of vars) expect(envExample.documented.has(key), key).toBe(true);
  });
});

describe("docker-compose.staging.yml (staging QA di server produksi)", () => {
  // Tag penimpa compose (!override) dibuang sebelum parse: yang diuji isi barunya
  const stagingText = read("infra/docker-compose.staging.yml");
  const staging = parse(stagingText.replaceAll("!override ", "").replaceAll("!override", ""), { merge: true }) as {
    name: string;
    services: Record<string, Service & { build?: { args?: Record<string, string> }; sysctls?: Record<string, string> }>;
    networks: Record<string, { internal?: boolean } | null>;
  };
  const wrapper = read("infra/staging.sh");

  it("project terpisah dari produksi, image bertag staging", () => {
    expect(staging.name).toBe("omvi-staging");
    expect(staging.name).not.toBe(compose.name);
    expect(wrapper).toContain("-p omvi-staging");
    expect(wrapper).toContain("OMVI_IMAGE_TAG=staging");
    for (const name of ["sim", "seed"]) {
      expect(staging.services[name]!.image, name).toBe("omvi/api:${OMVI_IMAGE_TAG:-staging}");
      expect(staging.services[name]!.pull_policy, name).toBe("never");
    }
  });

  it("tanpa akses keluar: edge internal, app hanya di data+edge, hanya caddy di jaringan ingress", () => {
    expect(staging.networks.edge?.internal).toBe(true);
    expect(staging.networks.ingress?.internal).not.toBe(true);
    for (const name of ["api", "worker", "poller", "sim", "seed"]) {
      for (const net of staging.services[name]!.networks ?? []) expect(["data", "edge"], `${name}:${net}`).toContain(net);
    }
    const onIngress = Object.entries(staging.services).filter(([, s]) => s.networks?.includes("ingress"));
    expect(onIngress.map(([n]) => n)).toEqual(["caddy"]);
  });

  it("hanya listener NPM yang dipublikasikan (bawaan 127.0.0.1:8091), situs tidak diindeks, ada label staging", () => {
    const caddy = staging.services.caddy!;
    expect(caddy.ports).toEqual(["${NPM_BIND:-127.0.0.1}:${NPM_PORT:-8091}:8081"]);
    expect(caddy.environment?.ROBOTS_NOINDEX).toBe("1");
    expect(caddy.build?.args?.VITE_ENV_LABEL).toBeTruthy();
    for (const [name, s] of Object.entries(staging.services)) if (name !== "caddy") expect(s.ports, name).toBeUndefined();
    expect(read("infra/caddy/Caddyfile")).toContain('"{$ROBOTS_NOINDEX:0}" == "1"');
    expect(read("infra/docker/Dockerfile")).toContain("ARG VITE_ENV_LABEL");
  });

  it("simulator & seeder: read-only tanpa capability; seeder hanya lewat profile seed", () => {
    for (const name of ["sim", "seed"]) {
      const s = staging.services[name]!;
      expect(s.read_only, name).toBe(true);
      expect(s.cap_drop, name).toEqual(["ALL"]);
      expect(s.security_opt, name).toContain("no-new-privileges:true");
      expect(s.mem_limit, name).toBeTruthy();
    }
    expect(staging.services.seed!.profiles).toEqual(["seed"]);
    expect(staging.services.sim!.profiles).toBeUndefined();
    // Port rendah (SNMP 161) hanya di namespace jaringan kontainer sim, bukan lewat capability
    expect(staging.services.sim!.sysctls?.["net.ipv4.ip_unprivileged_port_start"]).toBe("0");
  });

  it("folder host milik staging sendiri (storage, persetujuan reboot) dan rahasia dibuat acak", () => {
    for (const key of ["OMVI_STORAGE_DIR", "OMVI_HOST_STATUS_DIR", "OMVI_HOST_APPROVAL_DIR", "STAGING_OUT_HOST_DIR"]) {
      expect(wrapper, key).toMatch(new RegExp(`^${key}=\\$base_dir/`, "m"));
    }
    expect(wrapper).toContain('base_dir="${STAGING_BASE_DIR:-/srv/omvi-staging}"');
    for (const key of ["POSTGRES_PASSWORD", "VALKEY_PASSWORD", "BETTER_AUTH_SECRET", "OMVI_ENCRYPTION_KEY", "STAGING_SIM_ROUTER_PASSWORD", "STAGING_SEED_PASSWORD"]) {
      expect(wrapper, key).toMatch(new RegExp(`^${key}=\\$\\(rand_`, "m"));
    }
    // Tanpa WAHA, tunnel, atau GenieACS
    expect(wrapper).toMatch(/^COMPOSE_PROFILES=$/m);
  });

  it("semua variabel interpolasi compose staging terdokumentasi (contoh produksi atau templat staging.sh)", () => {
    const vars = new Set([...stagingText.matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map((m) => m[1]!));
    vars.delete("OMVI_ENV_FILE");
    for (const key of vars) expect(envExample.documented.has(key) || new RegExp(`^${key}=`, "m").test(wrapper), key).toBe(true);
  });
});

describe(".env.production.example", () => {
  it("semua rahasia masih kosong (placeholder)", () => {
    for (const key of [
      "POSTGRES_PASSWORD",
      "VALKEY_PASSWORD",
      "BETTER_AUTH_SECRET",
      "OMVI_ENCRYPTION_KEY",
      "CLOUDFLARE_TUNNEL_TOKEN",
      "WAHA_API_KEY",
      "WAHA_DASHBOARD_PASSWORD",
      "WAHA_WEBHOOK_HMAC_KEY",
    ]) {
      expect(envExample.values.get(key), key).toBe("");
    }
  });

  it("default aman: Caddy hanya di 127.0.0.1, HTTP polos untuk tunnel, tanpa profile", () => {
    expect(envExample.values.get("CADDY_BIND")).toBe("127.0.0.1");
    expect(envExample.values.get("SITE_ADDRESS")).toBe(":80");
    expect(envExample.values.get("COMPOSE_PROFILES")).toBe("");
  });

  it("image pihak ketiga: contoh VALKEY_IMAGE sama dengan compose (9-alpine), WAHA wajib versi + digest", () => {
    const text = read(".env.production.example");
    expect(text).toMatch(/^# VALKEY_IMAGE=valkey\/valkey:9-alpine$/m);
    expect(text).not.toMatch(/valkey\/valkey:8/);
    expect(composeText).toContain("${VALKEY_IMAGE:-valkey/valkey:9-alpine}");
    // Penjelasan pengunciannya ada di file contoh (bukan hanya di docs/deploy.md)
    expect(text).toMatch(/WAHA WAJIB dikunci versi \+ digest/);
    expect(text).toContain("@sha256:<digest>");
    expect(read("docs/deploy.md")).toContain("@sha256:");
  });

  it("NPM: listener tertutup sampai IP LAN server & IP NPM diisi (tidak ada nilai yang membuka ke semua)", () => {
    expect(envExample.values.get("NPM_BIND")).toBe("127.0.0.1");
    expect(envExample.values.get("NPM_PORT")).toBe("8081");
    expect(envExample.values.get("TRUSTED_PROXY")).toBe("127.0.0.1");
    for (const key of ["NPM_BIND", "TRUSTED_PROXY"]) expect(envExample.values.get(key), key).not.toMatch(/0\.0\.0\.0|\/0$/);
    for (const key of ["CLIENT_IP_HEADER", "API_TRUSTED_PROXIES", "OMVI_HOST_STATUS_DIR", "OMVI_HOST_APPROVAL_DIR"]) {
      expect(envExample.documented.has(key), key).toBe(true);
    }
  });

  it("variabel baru terdokumentasi juga di .env.example (development) & dikenal skema env API", () => {
    const dev = parseEnvExample(read(".env.example"));
    for (const key of ["API_TRUSTED_PROXIES", "HOST_STATUS_DIR", "HOST_APPROVAL_DIR"]) {
      expect(dev.documented.has(key), key).toBe(true);
      expect(Object.keys(EnvSchema.shape), key).toContain(key);
    }
  });

  it("origin web yang dicontohkan selalu https (cookie sesi Secure ditolak di halaman http)", () => {
    // BETTER_AUTH_URL https => better-auth memberi cookie sesi atribut Secure & awalan __Secure-,
    // yang tidak disimpan browser di halaman http:// (mis. http://IP-LAN): login tidak bertahan
    expect(envExample.values.get("BETTER_AUTH_URL")).toMatch(/^https:\/\//);
    const texts = [read(".env.production.example"), read("docs/deploy.md")].join("\n");
    const origins = [...texts.matchAll(/WEB_ORIGIN=([^\s`]+)/g)].flatMap((m) => m[1]!.split(","));
    expect(origins.length).toBeGreaterThan(1);
    for (const origin of origins) expect(origin, origin).toMatch(/^https:\/\/[^/]+$/);
    // Komentar contoh juga tidak boleh menyarankan alamat http polos
    expect(read(".env.production.example")).not.toMatch(/^#.*\bhttp:\/\//m);
  });

  const git = spawnSync("git", ["--version"], { cwd: root });
  it.skipIf(git.status !== 0)("file contoh ikut repo, file berisi rahasia di-gitignore", () => {
    const ignored = (path: string) => spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status === 0;
    expect(ignored(".env.production.example")).toBe(false);
    expect(ignored("infra/backup/backup.env.example")).toBe(false);
    expect(ignored("infra/cloudflared/config.example.yml")).toBe(false);
    expect(ignored(".env.production")).toBe(true);
    expect(ignored("infra/backup/backup.env")).toBe(true);
    expect(ignored("infra/cloudflared/config.yml")).toBe(true);
  });
});

describe("GitHub Actions (#132)", () => {
  const workflows = ["ci.yml"].map((f) => [f, read(`.github/workflows/${f}`)] as const);

  it("setiap action dikunci ke SHA commit 40 hex dengan komentar versi", () => {
    for (const [file, text] of workflows) {
      const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)];
      expect(uses.length, file).toBeGreaterThan(0);
      for (const m of uses) {
        const ref = m[1]!;
        if (ref.startsWith("./")) continue;
        expect(ref, `${file}: ${ref}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        expect(m[2], `${file}: ${ref}`).toMatch(/^\s+#\s+v\d+\.\d+\.\d+\s*$/);
      }
    }
  });

  it("Dependabot tetap memperbarui github-actions", () => {
    expect(read(".github/dependabot.yml")).toMatch(/package-ecosystem: github-actions/);
  });

  it("job docker memberi VALKEY_PASSWORD acak dan memeriksa pengerasan di container yang berjalan", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("VALKEY_PASSWORD=$valkey_pw");
    expect(ci).toContain("ReadonlyRootfs");
    expect(ci).toContain("NOAUTH");
    // CI & development tetap tanpa password
    expect(ci).toContain("REDIS_URL: redis://localhost:6379");
  });
});

describe("Caddyfile", () => {
  const caddyfile = read("infra/caddy/Caddyfile");

  it("SPA fallback, cache aset ber-hash, kompresi, proxy /api", () => {
    expect(caddyfile).toContain("try_files {path} /index.html");
    expect(caddyfile).toMatch(/handle \/assets\/\*[\s\S]*?max-age=31536000, immutable/);
    expect(caddyfile).toMatch(/encode zstd gzip/);
    expect(caddyfile).toContain("reverse_proxy api:3100");
    expect(caddyfile).toMatch(/max_size \{\$CADDY_MAX_BODY:\d+MB\}/);
  });

  it("header keamanan & CSP yang tetap mengizinkan MapLibre", () => {
    const csp = /Content-Security-Policy "([^"]+)"/.exec(caddyfile)?.[1] ?? "";
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("https://tile.openstreetmap.org");
    expect(csp).toContain("{$CSP_MAP_SOURCES}");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self';");
    expect(caddyfile).toContain('X-Frame-Options "DENY"');
    expect(caddyfile).toContain("Referrer-Policy");
    expect(caddyfile).toMatch(/Permissions-Policy "[^"]*geolocation=\(self\), camera=\(self\)/);
  });

  it("HSTS hanya dikirim saat HTTPS", () => {
    const hstsLines = caddyfile.split("\n").filter((l) => l.includes("Strict-Transport-Security"));
    expect(hstsLines).toHaveLength(1);
    expect(hstsLines[0]).toMatch(/header @https /);
    expect(caddyfile).toMatch(/@https expression .*https/);
  });

  it("akses LAN lewat HTTPS dengan CA internal: root CA tidak dipasang ke trust store container", () => {
    expect(caddyfile).toMatch(/^\tskip_install_trust$/m);
  });

  it("IP klien untuk rate limit API tidak bisa dipalsukan lewat header", () => {
    expect(caddyfile).toContain("header_up Cf-Connecting-Ip {client_ip}");
    expect(caddyfile).toContain("header_up X-Forwarded-For {client_ip}");
  });

  it("header IP klien hanya dipercaya di listener tunnel :8880 yang tidak dipublikasikan", () => {
    // Blok global options: "servers [listener] { ... }"
    const global = /^\{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? "";
    const serverBlocks = [...global.matchAll(/^\tservers(?:[ \t]+(\S+))?[ \t]*\{\n([\s\S]*?)^\t\}/gm)].map((m) => ({
      listener: m[1],
      body: m[2]!,
    }));
    const trusting = serverBlocks.filter((b) => /trusted_proxies|client_ip_headers/.test(b.body));
    // Tanpa listener = berlaku untuk SEMUA server, termasuk port publik/LAN: klien LAN (IP privat)
    // bisa memalsukan Cf-Connecting-Ip dan lolos dari rate limit login
    // Hanya dua pintu yang memercayai header IP klien: tunnel (:8880, tak dipublikasikan) & NPM (:8081, hanya TRUSTED_PROXY)
    expect(trusting.map((b) => b.listener)).toEqual([":8880", ":8081"]);
    expect(caddyfile.match(/^\s*trusted_proxies\b/gm)).toHaveLength(2);
    // Situs yang sama dilayani di listener publik & listener tunnel; NPM punya blok sendiri
    expect(caddyfile).toMatch(/^\{\$SITE_ADDRESS::80\}, http:\/\/:8880 \{$/m);
    // Port tunnel tidak boleh dipublikasikan ke host
    for (const port of services.caddy!.ports!) expect(port, port).not.toMatch(/:8880(\/|$)/);
    expect(read("infra/docker/Dockerfile")).not.toMatch(/^EXPOSE .*8880/m);
    // cloudflared diarahkan ke listener tunnel, bukan port 80
    expect(read("infra/cloudflared/config.example.yml")).toMatch(/^ {4}service: http:\/\/caddy:8880$/m);
    expect(read("docs/deploy.md")).toContain("URL `caddy:8880`");
  });
});

describe("Caddyfile: listener Nginx Proxy Manager (ingress default)", () => {
  const caddyfile = read("infra/caddy/Caddyfile");
  const global = /^\{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? "";
  const npmServer = /^\tservers :8081 \{\n([\s\S]*?)^\t\}/m.exec(global)?.[1] ?? "";
  const npmSite = /^http:\/\/:8081 \{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? "";

  it("hanya alamat TRUSTED_PROXY yang dipercaya; default tidak mempercayai siapa pun", () => {
    expect(npmServer).toContain("trusted_proxies static {$TRUSTED_PROXY:127.0.0.1}");
    // Mode strict: rantai X-Forwarded-For dibaca dari kanan, entri palsu di kiri tidak dipakai
    expect(npmServer).toContain("trusted_proxies_strict");
    expect(npmServer).toContain("client_ip_headers {$CLIENT_IP_HEADER:X-Forwarded-For}");
    expect(npmServer).not.toMatch(/private_ranges|0\.0\.0\.0/);
  });

  it("sambungan dari selain TRUSTED_PROXY dijawab 403 sebelum route lain", () => {
    expect(npmSite).toMatch(/@bukan_npm not remote_ip \{\$TRUSTED_PROXY:127\.0\.0\.1\}/);
    const guard = npmSite.indexOf("handle @bukan_npm");
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(npmSite).toMatch(/handle @bukan_npm \{\n\t\trespond "Forbidden" 403\n\t\}/);
    // Isi situs baru diimpor SETELAH penjaga (handle yang cocok pertama menang)
    expect(npmSite.indexOf("import site_body")).toBeGreaterThan(guard);
  });

  it("semua listener memakai isi situs yang sama (header keamanan, proxy /api, SPA)", () => {
    expect(caddyfile.match(/^\t*import site_body$/gm)).toHaveLength(2);
    expect(caddyfile).toMatch(/^\(site_body\) \{$/m);
    // Satu di isi situs bersama, satu di listener halaman isolir (hanya /api/public/*)
    expect(caddyfile.match(/reverse_proxy api:3100/g)).toHaveLength(2);
  });

  it("dokumen menyebut NPM sebagai default dan Cloudflare Tunnel sebagai alternatif", () => {
    const doc = read("docs/deploy.md");
    expect(doc).toMatch(/Nginx Proxy Manager/);
    expect(doc).toMatch(/TRUSTED_PROXY/);
    expect(doc).toMatch(/Cloudflare Tunnel[^\n]*(opsional|alternatif)/i);
  });
});

describe("Caddyfile: listener halaman isolir (:8082)", () => {
  const caddyfile = read("infra/caddy/Caddyfile");
  const site = /^http:\/\/:8082 \{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? "";
  const global = /^\{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? "";

  it("hanya rentang PPPoE pelanggan yang dilayani; default menolak semua sambungan", () => {
    expect(site).toMatch(/@bukan_pelanggan not remote_ip \{\$ISOLIR_ALLOWED_NETS:127\.0\.0\.1\}/);
    expect(site.indexOf("handle @bukan_pelanggan")).toBeGreaterThanOrEqual(0);
    expect(site).toMatch(/handle @bukan_pelanggan \{\n\t\trespond "Forbidden" 403\n\t\}/);
    expect(services.caddy!.environment!.ISOLIR_ALLOWED_NETS).toBe("${ISOLIR_ALLOWED_NETS:-127.0.0.1}");
  });

  it("tidak memercayai header IP klien apa pun dan hanya meneruskan /api/public/* ke API", () => {
    expect(global).not.toMatch(/servers :8082/);
    expect(site.match(/reverse_proxy/g)).toHaveLength(1);
    const publicApi = site.indexOf("handle /api/public/* {");
    expect(publicApi).toBeGreaterThanOrEqual(0);
    expect(site.indexOf("reverse_proxy")).toBeGreaterThan(publicApi);
    expect(site.indexOf("reverse_proxy")).toBeLessThan(site.indexOf("handle /assets/*"));
    // Alamat TCP asli selalu ditimpa (di listener isolir & isi situs bersama) supaya tidak bisa disisipkan klien
    expect(caddyfile.match(/header_up X-Omvi-Isolir-Peer \{remote_host\}/g)).toHaveLength(2);
    expect(site).not.toMatch(/trusted_proxies/);
  });

  it("semua path lain dialihkan ke /isolir; port dipublikasikan hanya ke ISOLIR_BIND", () => {
    // Penyaring "*" wajib: "redir /isolir 302" terbaca sebagai penyaring path /isolir dengan tujuan "302",
    // sehingga path lain dijawab 200 kosong (perilakunya diuji di smoke test CI)
    expect(site).toMatch(/handle \{\n(\t\t.*\n)*\t\tredir \* \/isolir 302\n\t\}/);
    expect(site).not.toMatch(/redir \/isolir 302/);
    expect(read("docs/halaman-isolir.md")).toContain("8082");
    expect(read("docs/deploy.md")).toContain("halaman-isolir.md");
  });
});

describe("setup.sh: firewall NPM & reboot", () => {
  const setup = read("infra/server/setup.sh");

  it("aturan ufw port NPM hanya dari NPM_IP (bukan terbuka untuk semua)", () => {
    expect(setup).toMatch(/ufw allow from "\$NPM_IP" to any port "\$NPM_PORT" proto tcp/);
    expect(setup).toMatch(/NPM_IP="\$\{NPM_IP:-\}"/);
    // NPM_IP kosong = tidak ada aturan; nilai terlalu luas ditolak
    expect(setup).toMatch(/if \[\[ -n \$NPM_IP \]\]; then/);
    expect(setup).toContain("NPM_IP != */0");
    expect(setup).not.toMatch(/ufw allow \$NPM_PORT/);
  });

  it("unattended-upgrades tidak pernah reboot otomatis; folder pertukaran host dibuat", () => {
    expect(setup).toContain('Unattended-Upgrade::Automatic-Reboot "false";');
    expect(setup).not.toMatch(/Automatic-Reboot "true"|AUTO_REBOOT/);
    expect(setup).toMatch(/install -d -m 0755 "\$OMVI_DATA_DIR\/host-status"/);
    expect(setup).toMatch(/install -d -m 0750 -o "\$APP_UID" -g "\$APP_UID" "\$OMVI_DATA_DIR\/host-approval"/);
  });
});

describe("Dockerfile & .dockerignore", () => {
  const dockerfile = read("infra/docker/Dockerfile");

  it("multi-stage Node 24 slim, lockfile beku, non-root, tini, health check", () => {
    expect(dockerfile).toContain("ARG NODE_IMAGE=node:24-slim");
    expect(dockerfile).toContain("pnpm install --frozen-lockfile");
    expect(dockerfile).toContain("corepack install");
    expect(dockerfile).toContain("USER omvi");
    expect(dockerfile).toContain("USER caddy");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/bin/tini", "--"]');
    expect(dockerfile.match(/^HEALTHCHECK /gm)).toHaveLength(2);
    expect(dockerfile).toMatch(/^FROM \$\{NODE_IMAGE\} AS api$/m);
    expect(dockerfile).toMatch(/^FROM \$\{CADDY_IMAGE\} AS web$/m);
  });

  it("konteks build tidak membawa rahasia, data pelanggan, atau riwayat git", () => {
    const ignore = read(".dockerignore").split(/\r?\n/);
    for (const entry of ["**/.env", "**/.env.*", "**/*.env", "data", "storage", "backups", ".git", "**/node_modules"]) {
      expect(ignore, entry).toContain(entry);
    }
  });

  it("panduan pengguna tetap ikut konteks build web: docs dan **/*.md dikecualikan lalu docs/panduan dimasukkan lagi", () => {
    const ignore = read(".dockerignore").split(/\r?\n/);
    // Urutan penting: pengecualian harus sesudah pola yang mengabaikan docs dan semua .md (pola terakhir yang menang)
    const last = (pattern: string) => ignore.lastIndexOf(pattern);
    expect(last("docs")).toBeGreaterThanOrEqual(0);
    expect(last("**/*.md")).toBeGreaterThanOrEqual(0);
    expect(last("!docs/panduan")).toBeGreaterThan(last("docs"));
    expect(last("!docs/panduan/*.md")).toBeGreaterThan(last("**/*.md"));
    // Alasannya: halaman Bantuan membundel berkas ini saat build
    expect(read("apps/web/src/lib/help.ts")).toContain("docs/panduan/*.md");
  });
});

describe("skrip shell infra", () => {
  it.each([
    "infra/prod.sh",
    "infra/server/setup.sh",
    "infra/server/reboot-watch.sh",
    "infra/backup/backup.sh",
    "infra/backup/restore-test.sh",
    "infra/backup/restore-drill.sh",
    "infra/preflight.sh",
  ])(
    "%s memakai bash strict mode",
    (path) => {
      const text = read(path);
      expect(text.startsWith("#!/usr/bin/env bash\n")).toBe(true);
      expect(text).toContain("set -Eeuo pipefail");
    },
  );
});

const insideGitWorkTree = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root }).status === 0;

describe.skipIf(!insideGitWorkTree)("bit eksekusi skrip infra", () => {
  // Unit systemd menjalankan ExecStart langsung, dan panduan memanggil beberapa skrip dengan "sudo ./skrip".
  // Mode 100644 di git membuatnya gagal di server dengan "Permission denied" (status 203/EXEC).
  const gitMode = (path: string) =>
    spawnSync("git", ["ls-files", "-s", "--", path], { cwd: root, encoding: "utf8" }).stdout.split(/\s+/)[0];

  const unitTargets = ["infra/backup/systemd", "infra/server/systemd"].flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((file) => file.endsWith(".service"))
      .map((file) => /^ExecStart=\/opt\/omvi\/(\S+)/m.exec(read(`${dir}/${file}`))?.[1])
      .filter((target): target is string => target !== undefined),
  );

  it("menemukan target ExecStart dari semua unit service", () => {
    expect(unitTargets.length).toBeGreaterThanOrEqual(3);
  });

  it.each([...unitTargets, "infra/backup/restore-drill.sh", "infra/prod.sh", "infra/preflight.sh"])(
    "%s berbit eksekusi di git",
    (path) => {
      expect(gitMode(path)).toBe("100755");
    },
  );
});

describe("preflight produksi", () => {
  const preflight = read("infra/preflight.sh");
  const documented = (key: string) => envExample.documented.has(key);

  it("setiap variabel yang diperiksa preflight terdokumentasi di .env.production.example", () => {
    const keys = new Set<string>();
    for (const m of preflight.matchAll(/\bval ([A-Z][A-Z0-9_]+)/g)) keys.add(m[1]!);
    for (const m of preflight.matchAll(/env_value "\$ENV_FILE" ([A-Z][A-Z0-9_]+)/g)) keys.add(m[1]!);
    for (const m of preflight.matchAll(/(?:for key in|local secret_keys=\()([A-Z0-9_ ()]+?)(?:;|\))/g)) {
      for (const k of m[1]!.split(/[\s()]+/)) if (/^[A-Z][A-Z0-9_]+$/.test(k)) keys.add(k);
    }
    expect(keys.size).toBeGreaterThan(15);
    const missing = [...keys].filter((k) => !documented(k));
    expect(missing).toEqual([]);
  });

  it("dipasang di infra/prod.sh dan di daftar shellcheck CI", () => {
    expect(read("infra/prod.sh")).toContain("preflight.sh");
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("infra/preflight.sh");
    expect(ci).toContain("infra/backup/restore-drill.sh");
  });

  it("bersifat baca-saja: tidak ada perintah yang mengubah sistem", () => {
    const code = preflight.replace(/^\s*#.*$/gm, "");
    expect(code).not.toMatch(/(^|[;&|(]|\$\()\s*(sudo\s+)?(rm|mv|cp|chmod|chown|mkdir|touch|tee|dd|kill)\s/m);
    expect(code).not.toMatch(/^\s*(sudo\s+)?docker (compose )?(up|down|rm|stop|restart|exec|run|pull|build)\b/m);
    expect(code).not.toMatch(/^\s*(sudo\s+)?systemctl (start|stop|restart|enable|disable|daemon-reload)/m);
  });
});

describe("ID permintaan di proxy", () => {
  it("Caddy meneruskan X-Request-Id (UUID per permintaan) ke API di semua blok reverse_proxy", () => {
    const caddy = read("infra/caddy/Caddyfile");
    const proxies = caddy.match(/reverse_proxy /g)?.length ?? 0;
    const headers = caddy.match(/header_up X-Request-Id \{http\.request\.uuid\}/g)?.length ?? 0;
    expect(headers).toBeGreaterThanOrEqual(2);
    expect(headers).toBeLessThanOrEqual(proxies);
  });
});

describe("unit systemd backup", () => {
  const backupEnv = parseEnvExample(read("infra/backup/backup.env.example")).values;

  it.each(["omvi-backup.service", "omvi-restore-test.service"])(
    "%s: folder RCLONE_CONFIG tetap bisa ditulis walau ProtectSystem aktif",
    (unit) => {
      const text = read(`infra/backup/systemd/${unit}`);
      const directives = (key: string) =>
        [...text.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].flatMap((m) => m[1]!.trim().split(/\s+/));
      // ProtectSystem=full/strict membuat /etc read-only; rclone menulis ulang rclone.conf saat token
      // OAuth diperbarui, jadi foldernya harus ada di ReadWritePaths (awalan "-" = abaikan bila tidak ada)
      expect(directives("ProtectSystem")).toEqual(["full"]);
      const rcloneConfig = backupEnv.get("RCLONE_CONFIG")!;
      expect(rcloneConfig).toMatch(/^\/etc\//);
      const rcloneDir = rcloneConfig.slice(0, rcloneConfig.lastIndexOf("/"));
      const writable = directives("ReadWritePaths").map((p) => p.replace(/^-/, ""));
      expect(writable.some((p) => rcloneDir === p || rcloneDir.startsWith(`${p}/`)), writable.join(" ")).toBe(true);
    },
  );
});

/** Bash untuk menguji lib.sh: di Windows pakai Git Bash (bash di PATH bisa jadi milik WSL). */
function findBash(): string | undefined {
  if (process.platform === "win32") {
    const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
    return existsSync(gitBash) ? gitBash : undefined;
  }
  return spawnSync("bash", ["--version"]).status === 0 ? "bash" : undefined;
}

describe("infra/backup/lib.sh", () => {
  const bash = findBash();
  const lib = join(root, "infra/backup/lib.sh").replaceAll("\\", "/");
  const dir = mkdtempSync(join(tmpdir(), "omvi-backup-lib-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function runBash(script: string, ...args: string[]) {
    const r = spawnSync(bash!, ["-c", `set -euo pipefail; source "${lib}"; ${script}`, "uji", ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  it.skipIf(!bash)("load_env_file: tidak mengeksekusi isi, buang kutip, tidak menimpa environment", () => {
    const file = join(dir, "backup.env").replaceAll("\\", "/");
    writeFileSync(
      file,
      [
        "# komentar",
        "",
        "RESTIC_REPOSITORY=/srv/restic-uji",
        'DIKUTIP="nilai dengan spasi"',
        "TUNGGAL='a$b'",
        "BERBAHAYA=$(touch tereksekusi)",
        "export DIEKSPOR=ya",
        "BUKAN BARIS VALID",
        "SUDAH_ADA=dari-file",
        "WINDOWS=crlf\r",
      ].join("\n"),
    );
    const r = runBash(
      'SUDAH_ADA=dari-env; export SUDAH_ADA; load_env_file "$1"; printf "%s|" "$RESTIC_REPOSITORY" "$DIKUTIP" "$TUNGGAL" "$BERBAHAYA" "$DIEKSPOR" "$SUDAH_ADA" "$WINDOWS"',
      file,
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("/srv/restic-uji|nilai dengan spasi|a$b|$(touch tereksekusi)|ya|dari-env|crlf|");
    expect(existsSync(join(dir, "tereksekusi"))).toBe(false);
    // Baris tidak valid dilaporkan nomornya saja, isinya tidak (bisa berisi rahasia)
    expect(r.stderr).toContain("baris 8");
    expect(r.stderr).not.toContain("BUKAN BARIS VALID");
  });

  it.skipIf(!bash)("env_value: nilai terakhir menang, kosong bila tidak ada", () => {
    const file = join(dir, "prod.env").replaceAll("\\", "/");
    writeFileSync(file, "POSTGRES_USER=lama\nPOSTGRES_USER=omvi\nLAIN=x\n");
    const r = runBash('printf "[%s][%s]" "$(env_value "$1" POSTGRES_USER)" "$(env_value "$1" TIDAK_ADA)"', file);
    expect(r.stdout).toBe("[omvi][]");
  });

  it.skipIf(!bash)("counts_to_tsv: 'tabel=jumlah' menjadi baris TSV", () => {
    const r = runBash('counts_to_tsv "areas=3 user=1"');
    expect(r.stdout).toBe("areas\t3\nuser\t1\n");
  });

  it.skipIf(!bash)("load_config gagal jelas bila repo/password restic belum diisi", () => {
    const file = join(dir, "kosong.env").replaceAll("\\", "/");
    const prod = join(dir, "env.production").replaceAll("\\", "/");
    writeFileSync(file, `OMVI_ENV_FILE=${prod}\n`);
    writeFileSync(prod, "POSTGRES_USER=omvi\n");
    const r = runBash('BACKUP_ENV_FILE="$1" load_config', file);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("RESTIC_REPOSITORY belum diisi");
  });

  it.skipIf(!bash)("compare_tsv: kunci yang beda atau hilang dihitung, kunci ekstra di hasil diabaikan", () => {
    const want = join(dir, "want.tsv").replaceAll("\\", "/");
    const got = join(dir, "got.tsv").replaceAll("\\", "/");
    writeFileSync(want, "migrations\t24\nchecksum:payments\taaa\nchecksum:tickets\tbbb\nchecksum:work_orders\tccc\n");
    writeFileSync(got, "migrations\t24\nchecksum:payments\tXXX\nchecksum:work_orders\tccc\nekstra\t1\n");
    const r = runBash('compare_tsv PEMERIKSAAN "$1" "$2"; echo "gagal=$COMPARE_FAILURES"', want, got);
    expect(r.stdout).toContain("gagal=2");
    expect(r.stdout).toMatch(/checksum:payments\s+aaa\s+XXX\s+BEDA/);
    expect(r.stdout).toMatch(/checksum:tickets\s+bbb\s+HILANG\s+BEDA/);
    expect(r.stdout).toMatch(/migrations\s+24\s+24\s+OK/);
    expect(r.stdout).not.toContain("ekstra");
  });

  it.skipIf(!bash)("storage_manifest + verify_storage_dir: file utuh lolos; hilang, rusak, dan ekstra terdeteksi", () => {
    const src = join(dir, "storage-src").replaceAll("\\", "/");
    const script = `
      set -e
      rm -rf "$1" "$1-ok" "$1-bad"; mkdir -p "$1/foto/2026"
      printf 'isi-a' > "$1/foto/2026/a.jpg"; printf 'isi-b' > "$1/b.pdf"
      storage_manifest "$1" 1 > "$1.tsv"
      cp -a "$1" "$1-ok"
      verify_storage_dir "$1.tsv" "$1-ok" full; echo "ok=$STORAGE_FAILURES/$STORAGE_CHECKED"
      cp -a "$1" "$1-bad"; rm "$1-bad/b.pdf"; printf 'RUSAK' > "$1-bad/foto/2026/a.jpg"; printf 'x' > "$1-bad/ekstra.txt"
      verify_storage_dir "$1.tsv" "$1-bad" full 2>/dev/null || true; echo "bad=$STORAGE_FAILURES/$STORAGE_CHECKED"
      verify_storage_dir "$1.tsv" "$1-bad" subset 2>/dev/null || true; echo "subset=$STORAGE_FAILURES"
      storage_manifest "$1" 0 | cut -f3 | sort -u
    `;
    const r = runBash(script, src);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("ok=0/2");
    // b.pdf hilang + a.jpg ukuran sama tetapi isi beda (sha256) + file ekstra = 3 beda (subset: tanpa ekstra = 2)
    expect(r.stdout).toContain("bad=3/2");
    expect(r.stdout).toContain("subset=2");
    expect(r.stdout.trim().endsWith("-")).toBe(true);
  }, 120_000);

  it.skipIf(!bash)("checksum_sql menolak nama tabel yang berbahaya dan melewati tabel yang tidak ada", async () => {
    const bad = runBash('checksum_sql "customers; drop table x"');
    expect(bad.status).not.toBe(0);
    expect(bad.stderr + bad.stdout).toContain("nama tabel checksum tidak valid");
    const sqlText = runBash('checksum_sql "settings tabel_tidak_ada"').stdout;
    const { pool } = createDb({ url: process.env.DATABASE_URL, max: 1, applicationName: "omvi-test-backup-checksum" });
    try {
      const { rows } = await pool.query<Record<string, string>>(sqlText);
      const line = Object.values(rows[0]!)[0]!;
      expect(line).toMatch(/^settings=[0-9a-f]{32}$/);
    } finally {
      await pool.end();
    }
  });

  it.skipIf(!bash)("ROW_COUNT_SQL menghasilkan 'tabel=jumlah' untuk semua tabel (database uji)", async () => {
    const sqlText = runBash('printf "%s" "$ROW_COUNT_SQL"').stdout;
    expect(sqlText).toMatch(/^SELECT /);
    const { pool } = createDb({ url: process.env.DATABASE_URL, max: 1, applicationName: "omvi-test-backup" });
    try {
      const { rows } = await pool.query<Record<string, string>>(sqlText);
      const line = Object.values(rows[0]!)[0]!;
      expect(line).toMatch(/^[a-z_]+=\d+( [a-z_]+=\d+)*$/);
      const tables = new Map(line.split(" ").map((p) => p.split("=") as [string, string]));
      for (const t of ["user", "staff", "settings", "customers", "traffic_samples"]) expect(tables.has(t), t).toBe(true);
      expect(Number(tables.get("settings"))).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  });
});
