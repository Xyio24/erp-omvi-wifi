/**
 * Skrip host: fungsi status & mount di infra/backup/lib.sh dan pemantau reboot
 * infra/server/reboot-watch.sh. Dijalankan dengan bash sungguhan (Git Bash di Windows) terhadap
 * folder sementara; reboot sebenarnya diganti perintah "touch" dan systemctl diganti true/false.
 * Persetujuan memakai renderApproval dari API, jadi format penulis (API) & pembaca (host) teruji bersama.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { renderApproval } from "../src/services/host-status";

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
/**
 * Tiap pemanggilan skrip = satu proses bash yang memanggil belasan proses kecil (date, od, head, sort, ...). Di Windows
 * (Git Bash) biaya fork itu berlipat ganda saat mesin sibuk, jadi lamanya tes ditentukan jumlah pemanggilan, bukan
 * logikanya. Karena itu satu tes = paling banyak beberapa pemanggilan (kasus berulang memakai it.each), dan tiap
 * pemanggilan punya batas sendiri supaya skrip yang benar-benar macet tampil sebagai galat jelas, bukan timeout tes.
 */
const SPAWN_TIMEOUT_MS = 40_000;
const SCRIPT_TEST_TIMEOUT_MS = 90_000;
const base = mkdtempSync(join(tmpdir(), "omvi-host-scripts-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function runBash(script: string, env: Record<string, string | undefined> = {}) {
  const r = spawnSync(bash!, ["-c", script], { encoding: "utf8", timeout: SPAWN_TIMEOUT_MS, env: { ...process.env, MSYS_NO_PATHCONV: "1", ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe.skipIf(!bash)("infra/backup/lib.sh: status & mount", { timeout: SCRIPT_TEST_TIMEOUT_MS }, () => {
  const lib = fwd(join(root, "infra/backup/lib.sh"));
  const statusDir = fwd(join(base, "lib-status"));
  const run = (body: string, env: Record<string, string | undefined> = {}) =>
    runBash(`set -euo pipefail; source "${lib}"; HOST_STATUS_DIR="${statusDir}"; ${body}`, env);

  it("write_status_json: JSON valid, angka & teks dibedakan, tulis atomik tanpa sisa berkas sementara", () => {
    const r = run(`write_status_json backup-status.json s:state=ok "s:snapshot_id=ab12cd34" n:duration_sec=75 n:storage_files=3 "s:keep=7 harian / 4 mingguan"`);
    expect(r.status, r.stderr).toBe(0);
    const json = JSON.parse(readFileSync(join(statusDir, "backup-status.json"), "utf8"));
    expect(json).toMatchObject({ v: 1, state: "ok", snapshot_id: "ab12cd34", duration_sec: 75, storage_files: 3, keep: "7 harian / 4 mingguan" });
    expect(json.updated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    expect(runBash(`ls -A "${statusDir}"`).stdout.trim()).toBe("backup-status.json");
  });

  it("write_status_json: karakter berbahaya (kutip, backslash, baris baru, $()) tidak bisa merusak JSON", () => {
    const evil = 'x"} ,"state":"ok\\\n$(touch dibuat) `id` <script>';
    const r = run('write_status_json evil.json s:state=failed "s:error=$EVIL" "n:duration_sec=$ANGKA"', { EVIL: evil, ANGKA: "1;rm -rf /" });
    expect(r.status, r.stderr).toBe(0);
    const raw = readFileSync(join(statusDir, "evil.json"), "utf8");
    const json = JSON.parse(raw);
    expect(json.state).toBe("failed");
    expect(json.error).not.toMatch(/["\\$`<>\n]/);
    expect(json.duration_sec).toBe(0);
    expect(existsSync(join(base, "dibuat"))).toBe(false);
  });

  it("status_value membaca nilai string dari berkas buatan write_status_json", () => {
    run(`write_status_json last.json s:last_success_at=2026-12-14T02:05:00+07:00 s:state=ok`);
    const r = run(`status_value "${statusDir}/last.json" last_success_at; status_value "${statusDir}/tidak-ada.json" last_success_at`);
    expect(r.stdout.trim()).toBe("2026-12-14T02:05:00+07:00");
  });

  it("require_mount: kosong dilewati; folder yang bukan mount membatalkan backup dengan pesan jelas", () => {
    expect(run(`require_mount ""`).status).toBe(0);
    const folder = fwd(join(base, "bukan-mount"));
    mkdirSync(folder, { recursive: true });
    const r = run(`require_mount "${folder}"`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("NAS belum ter-mount");
    expect(r.stderr).toContain("BACKUP_REQUIRE_MOUNT");
  });

  it("die mencatat pesan terakhir untuk berkas status (dipanggil di shell yang sama)", () => {
    const r = run(`trap 'echo "[$OMVI_LAST_ERROR]"' EXIT; die "repo restic tidak bisa dibuka"`);
    expect(r.status).toBe(1);
    expect(r.stdout.trim()).toBe("[repo restic tidak bisa dibuka]");
  });
});

describe.skipIf(!bash)("infra/server/reboot-watch.sh", { timeout: SCRIPT_TEST_TIMEOUT_MS }, () => {
  const script = fwd(join(root, "infra/server/reboot-watch.sh"));
  const NOW = 1797200000; // epoch tetap (Des 2026)
  let dir: string;
  let n = 0;
  const p = (name: string) => fwd(join(dir, name));

  function setup() {
    dir = join(base, `reboot-${++n}`);
    for (const d of ["status", "approval", "state"]) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, "boot_id"), "aaaaaaaa-bbbb-cccc-dddd-000000000001\n");
  }
  beforeEach(setup);

  function watch(extra: Record<string, string | undefined> = {}) {
    const r = runBash(`bash "${script}"`, {
      HOST_ENV_FILE: p("tidak-ada.env"),
      HOST_STATUS_DIR: p("status"),
      HOST_APPROVAL_DIR: p("approval"),
      REBOOT_STATE_DIR: p("state"),
      REBOOT_REQUIRED_FILE: p("reboot-required"),
      BOOT_ID_FILE: p("boot_id"),
      REBOOT_NOW_EPOCH: String(NOW),
      REBOOT_NOW_HHMM: "14:00",
      REBOOT_KERNEL_RELEASE: "6.8.0-uji",
      REBOOT_COMMAND: `touch ${p("rebooted")}`,
      SYSTEMCTL: "false",
      ...extra,
    });
    const statusPath = join(dir, "status", "reboot-status.json");
    return { ...r, json: existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, "utf8")) : null, rebooted: existsSync(join(dir, "rebooted")) };
  }
  const needReboot = (pkgs = "linux-image-6.8.0-99-generic\nlinux-base\n") => {
    writeFileSync(join(dir, "reboot-required"), "*** System restart required ***\n");
    writeFileSync(join(dir, "reboot-required.pkgs"), pkgs);
  };
  const approve = (requestId: string, over: { now?: Date; by?: string } = {}) =>
    writeFileSync(join(dir, "approval", "reboot-approval.txt"), renderApproval({ requestId, approvedBy: over.by ?? "Uji NOC", now: over.now ?? new Date(NOW * 1000) }));
  const writeRaw = (content: string) => writeFileSync(join(dir, "approval", "reboot-approval.txt"), content);

  it("tanpa reboot tertunda: status none, sisa permintaan & persetujuan lama dibersihkan", () => {
    writeFileSync(join(dir, "state", "reboot-request.state"), "boot_id=x\n");
    writeFileSync(join(dir, "approval", "reboot-approval.txt"), "sisa");
    const r = watch();
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toMatchObject({ v: 1, state: "none", request_id: "", window_start: "02:30", window_minutes: 150 });
    expect(existsSync(join(dir, "state", "reboot-request.state"))).toBe(false);
    expect(existsSync(join(dir, "approval", "reboot-approval.txt"))).toBe(false);
    expect(r.rebooted).toBe(false);
  });

  it("reboot tertunda: pending dengan request_id stabil, paket & kernel tercatat; tidak reboot sendiri", () => {
    needReboot();
    const first = watch();
    expect(first.status, first.stderr).toBe(0);
    expect(first.json).toMatchObject({ state: "pending", kernel_running: "6.8.0-uji", approved_by: "" });
    expect(first.json.request_id).toMatch(/^[0-9a-f]{16}$/);
    expect(first.json.packages).toBe("linux-base, linux-image-6.8.0-99-generic");
    expect(first.json.requested_at).toMatch(/^\d{4}-/);
    // Dijalankan lagi (5 menit kemudian): permintaan yang sama
    const again = watch({ REBOOT_NOW_EPOCH: String(NOW + 300) });
    expect(again.json.request_id).toBe(first.json.request_id);
    expect(again.json.requested_at).toBe(first.json.requested_at);
    expect(again.rebooted).toBe(false);
  });

  it("disetujui tetapi di luar jendela: menunggu (approved), tidak reboot", () => {
    needReboot();
    const { json } = watch();
    approve(json.request_id);
    const r = watch({ REBOOT_NOW_HHMM: "14:00" });
    expect(r.json).toMatchObject({ state: "approved", approved_by: "Uji NOC", blocked_by: "" });
    expect(r.json.approved_at).toMatch(/^\d{4}-/);
    expect(r.rebooted).toBe(false);
    expect(existsSync(join(dir, "approval", "reboot-approval.txt"))).toBe(true);
  });

  it.each(["02:30", "03:45", "04:59"])("disetujui & di dalam jendela (02:30-05:00), pukul %s: reboot dijalankan, persetujuan sekali pakai dihapus", (hhmm) => {
    needReboot();
    const { json } = watch();
    approve(json.request_id);
    const r = watch({ REBOOT_NOW_HHMM: hhmm });
    expect(r.status, `${hhmm} ${r.stderr}`).toBe(0);
    expect(r.json.state, hhmm).toBe("rebooting");
    expect(r.rebooted, hhmm).toBe(true);
    expect(existsSync(join(dir, "approval", "reboot-approval.txt")), hhmm).toBe(false);
  });

  it.each(["02:29", "05:00", "12:00"])("disetujui tetapi di luar jendela (02:30-05:00), pukul %s: tidak reboot, persetujuan tetap ada", (hhmm) => {
    needReboot();
    const { json } = watch();
    approve(json.request_id);
    const r = watch({ REBOOT_NOW_HHMM: hhmm });
    expect(r.rebooted, hhmm).toBe(false);
    expect(existsSync(join(dir, "approval", "reboot-approval.txt")), hhmm).toBe(true);
  });

  it("jendela melewati tengah malam (23:30 + 120 menit)", () => {
    needReboot();
    const { json } = watch();
    const win = { REBOOT_WINDOW_START: "23:30", REBOOT_WINDOW_MINUTES: "120" };
    approve(json.request_id);
    expect(watch({ ...win, REBOOT_NOW_HHMM: "00:29" }).rebooted).toBe(true);
    rmSync(join(dir, "rebooted"), { force: true });
    approve(json.request_id);
    expect(watch({ ...win, REBOOT_NOW_HHMM: "01:30" }).rebooted).toBe(false);
  });

  it("ditunda selama backup/uji restore berjalan, lalu jalan begitu selesai", () => {
    needReboot();
    const { json } = watch();
    approve(json.request_id);
    const blocked = watch({ REBOOT_NOW_HHMM: "02:40", SYSTEMCTL: "true" });
    expect(blocked.json).toMatchObject({ state: "approved", blocked_by: "omvi-backup" });
    expect(blocked.rebooted).toBe(false);
    expect(existsSync(join(dir, "approval", "reboot-approval.txt"))).toBe(true);
    expect(watch({ REBOOT_NOW_HHMM: "02:50", SYSTEMCTL: "false" }).rebooted).toBe(true);
  });

  describe("persetujuan yang tidak sah diabaikan (tetap pending, tidak reboot di jendela)", () => {
    const validId = () => {
      needReboot();
      return watch().json.request_id as string;
    };
    const inWindow = () => watch({ REBOOT_NOW_HHMM: "03:00" });
    const stays = () => {
      const r = inWindow();
      expect(r.json.state).toBe("pending");
      expect(r.rebooted).toBe(false);
    };

    it("request_id milik permintaan lain", () => {
      validId();
      approve("0123456789abcdef");
      stays();
    });

    it("kedaluwarsa (lebih dari 48 jam) dan dari masa depan", () => {
      const id = validId();
      approve(id, { now: new Date((NOW - 49 * 3600) * 1000) });
      stays();
      approve(id, { now: new Date((NOW + 3600) * 1000) });
      stays();
    });

    const okApproval = (id: string) => `omvi-reboot-approval v1\nrequest_id=${id}\napproved_epoch=${NOW}\napproved_by=Uji\n`;
    const badApprovals: Array<[string, (id: string) => string]> = [
      ["baris tambahan", (id) => okApproval(id) + "reboot_now=1\n"],
      ["baris ganda", (id) => okApproval(id) + "approved_by=Lain\n"],
      ["CRLF", (id) => okApproval(id).replaceAll("\n", "\r\n")],
      ["tanpa header", (id) => okApproval(id).split("\n").slice(1).join("\n")],
      ["label berisi $()", (id) => okApproval(id).replace("approved_by=Uji", "approved_by=$(touch " + p("pwned") + ")")],
      ["label berisi backtick", (id) => okApproval(id).replace("approved_by=Uji", "approved_by=`id`")],
      ["label berisi titik koma", (id) => okApproval(id).replace("approved_by=Uji", "approved_by=a;b")],
      ["request_id huruf besar", (id) => okApproval(id).replace(`request_id=${id}`, `request_id=${id.toUpperCase()}`)],
      ["label terlalu panjang", (id) => okApproval(id).replace("approved_by=Uji", "approved_by=" + "x".repeat(41))],
      ["kosong", () => ""],
    ];
    it.each(badApprovals)("berkas tidak sah ditolak: %s", (_name, build) => {
      const id = validId();
      writeRaw(build(id));
      stays();
      expect(existsSync(join(dir, "pwned"))).toBe(false);
    });

    it("berkas terlalu besar", () => {
      const id = validId();
      writeRaw(`omvi-reboot-approval v1\nrequest_id=${id}\napproved_epoch=${NOW}\napproved_by=Uji\n` + "#".repeat(600));
      stays();
    });

    it("symlink ditolak", () => {
      const id = validId();
      writeFileSync(join(dir, "asli.txt"), renderApproval({ requestId: id, approvedBy: "Uji", now: new Date(NOW * 1000) }));
      try {
        symlinkSync(join(dir, "asli.txt"), join(dir, "approval", "reboot-approval.txt"));
      } catch {
        return; // Windows tanpa hak membuat symlink: dilewati
      }
      stays();
    });

    it("persetujuan dari boot sebelumnya tidak berlaku untuk permintaan baru (boot id berbeda)", () => {
      const oldId = validId();
      approve(oldId);
      writeFileSync(join(dir, "boot_id"), "aaaaaaaa-bbbb-cccc-dddd-000000000002\n");
      const r = inWindow();
      expect(r.json.state).toBe("pending");
      expect(r.json.request_id).not.toBe(oldId);
      expect(r.rebooted).toBe(false);
      expect(existsSync(join(dir, "approval", "reboot-approval.txt"))).toBe(false);
    });
  });

  it("label dari API dibersihkan ke karakter yang diterima host", () => {
    needReboot();
    const { json } = watch();
    approve(json.request_id, { by: "Budi \"Si\" <Noc>; rm -rf /" });
    const r = watch({ REBOOT_NOW_HHMM: "14:00" });
    expect(r.json.state).toBe("approved");
    expect(r.json.approved_by).not.toMatch(/["<>;]/);
  });

  it.each([{ REBOOT_WINDOW_START: "25:00" }, { REBOOT_WINDOW_MINUTES: "0" }, { REBOOT_WINDOW_MINUTES: "abc" }, { APPROVAL_MAX_AGE_HOURS: "0" }])(
    "konfigurasi tidak valid ditolak sebelum menyentuh apa pun: %o",
    (bad) => {
      needReboot();
      const r = watch(bad);
      expect(r.status, JSON.stringify(bad)).toBe(1);
      expect(r.json).toBeNull();
    },
  );
});
