/**
 * Simulator OLT ZTE C320/C300 KHUSUS TES: server telnet (dan opsional SSH) di 127.0.0.1 yang
 * menjawab prompt dan perintah driver dari state di memori. Tidak pernah terhubung ke luar.
 *
 * Yang ditiru: banner + Username:/Password:, mode ">" + enable (opsional), prompt
 * ZXAN#, ZXAN(config)#, ZXAN(config-if)#, ZXAN(gpon-onu-mng)# (atau "ZXAN(gpon-onu-mng 1/1/1:5)#"
 * dengan onuMngPromptWithPort), echo karakter, paging "--More--"
 * (dimatikan dengan "terminal length 0"), pesan error "%Error"/"%Code", konfirmasi [yes/no],
 * registrasi ONU ("onu N type T sn SN", "no onu N"), dan perintah scan/monitoring.
 * Gangguan bisa disuntikkan lewat `faults` (error, tidak membalas, putus koneksi).
 */
import { createServer, type AddressInfo, type Server as NetServer, type Socket } from "node:net";
import ssh2 from "ssh2";
import type { Connection as SshConnection, ServerChannel } from "ssh2";
import { sshFingerprint } from "../client/transport";
import { DO, IAC, OPT_ECHO, OPT_SGA, TelnetNegotiator, WILL } from "../client/telnet-protocol";
import { MAX_ONU_INDEX } from "../pon";
import {
  NO_INFORMATION,
  renderAttenuation,
  renderOltRunningConfig,
  renderOnuDetail,
  renderOnuStates,
  renderUncfg,
  type SimulatedOnu,
  type SimulatedUncfgOnu,
} from "./render";

export type { SimulatedOnu, SimulatedOnuHistory, SimulatedUncfgOnu } from "./render";

/** Hanya alamat loopback: simulator tidak boleh bisa dijangkau dari jaringan. */
const LOOPBACK = "127.0.0.1";
const CRLF = "\r\n";
const MORE = " --More-- ";
const ERASE_MORE = `${"\b".repeat(MORE.length)}${" ".repeat(MORE.length)}${"\b".repeat(MORE.length)}`;
const OPT_NAWS = 31;

export const SIM_INVALID_INPUT = "%Error 20200: Invalid input detected at '^' marker.";
export const SIM_BAD_LOGIN = "%Error 20209: No username or bad password.";
export const SIM_ONU_NOT_EXIST = "%Code 32303-GPONSRV : The ONU does not exist.";
export const SIM_ONU_INDEX_USED = "%Code 32301-GPONSRV : The ONU index is already in use.";
export const SIM_SN_REGISTERED = "%Code 32302-GPONSRV : The SN is already registered.";

export interface SimulatorFault {
  /** Dicocokkan dengan perintah (spasi sudah dirapikan). */
  match: RegExp;
  /** error = balas pesan error; hang = tidak membalas sama sekali; drop = putus koneksi. */
  action: "error" | "hang" | "drop";
  /** Pesan untuk action "error" (default SIM_INVALID_INPUT). */
  message?: string;
  /** Hanya berlaku sekali (default false). */
  once?: boolean;
}

export type SimulatedOnuInit = Pick<SimulatedOnu, "pon" | "onuIndex" | "sn"> & Partial<Omit<SimulatedOnu, "pon" | "onuIndex" | "sn">>;

export interface ZteSimulatorOptions {
  /** Default "ZXAN". */
  hostname?: string;
  /** Kredensial login fiktif. Default "noc-uji" / "sandi-uji". */
  username?: string;
  password?: string;
  /** Bila diisi, login berakhir di prompt ">" dan perlu "enable" + password ini. */
  enablePassword?: string;
  /** Baris per halaman sebelum "--More--" (default 24; 0 = tanpa paging). */
  pageSize?: number;
  /** false = abaikan "terminal length 0" (paging tetap aktif), untuk menguji --More--. Default true. */
  honorTerminalLength?: boolean;
  /** Gagal login maksimal sebelum koneksi diputus (default 3). */
  maxLoginAttempts?: number;
  /**
   * true = prompt pon-onu-mng memuat port ONU, mis. "ZXAN(gpon-onu-mng 1/1/1:5)#" (sebagian
   * firmware C320/C300). Default false: "ZXAN(gpon-onu-mng)#".
   */
  onuMngPromptWithPort?: boolean;
  onus?: SimulatedOnuInit[];
  uncfg?: SimulatedUncfgOnu[];
  faults?: SimulatorFault[];
  /**
   * Alamat listen telnet/SSH; default 127.0.0.1. Hanya lingkungan staging QA (apps/staging, jaringan Docker internal
   * tanpa akses keluar) yang mengisinya dengan "0.0.0.0". Tes selalu memakai bawaan.
   */
  listenHost?: string;
  /** Port telnet; default 0 (acak). */
  telnetPort?: number;
}

type Mode = "user" | "exec" | "config" | "if-olt" | "if-onu" | "onu-mng";
type InputState = "username" | "password" | "enable-password" | "cli" | "more" | "confirm" | "closed";

const PON_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{1,2})$/;

function parseOltIf(token: string | undefined): string | null {
  const m = /^gpon-olt_(\S+)$/.exec(token ?? "");
  return m && isSimPon(m[1]!) ? m[1]! : null;
}

function parseOnuIf(token: string | undefined): { pon: string; onuIndex: number } | null {
  const m = /^gpon-onu_(\S+):(\d{1,3})$/.exec(token ?? "");
  if (!m || !isSimPon(m[1]!)) return null;
  const onuIndex = Number(m[2]);
  return onuIndex >= 1 && onuIndex <= MAX_ONU_INDEX ? { pon: m[1]!, onuIndex } : null;
}

/** Port PON yang ada di "chassis" simulator: shelf 1, slot 1-16, port 1-16. */
function isSimPon(pon: string): boolean {
  const m = PON_RE.exec(pon);
  if (!m) return false;
  const [shelf, slot, port] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return shelf === 1 && slot >= 1 && slot <= 16 && port >= 1 && port <= 16;
}

function vlansValid(cmd: string): boolean {
  for (const m of cmd.matchAll(/\bvlan (\d+)/g)) {
    const v = Number(m[1]);
    if (v < 1 || v > 4094) return false;
  }
  return true;
}

const ONU_IF_COMMANDS = new Set(["name", "description", "tcont", "gemport", "service-port", "vport-mode", "switchport"]);
const ONU_MNG_COMMANDS = new Set(["service", "wan-ip", "vlan", "ssid", "security-mgmt", "dhcp-ip", "mvlan", "wan"]);

export class ZteOltSimulator {
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
  readonly enablePassword: string | undefined;
  readonly pageSize: number;
  readonly honorTerminalLength: boolean;
  readonly maxLoginAttempts: number;
  readonly onuMngPromptWithPort: boolean;
  /** ONU terdaftar, kunci "1/1/1:5". */
  readonly onus = new Map<string, SimulatedOnu>();
  uncfg: SimulatedUncfgOnu[];
  faults: SimulatorFault[];
  /** Semua perintah CLI yang diterima setelah login (tanpa username/password), urut. */
  readonly commandLog: string[] = [];
  /** Jumlah koneksi (telnet + SSH) yang pernah dibuka. */
  connections = 0;

  private telnetServer: NetServer | null = null;
  private sshServer: InstanceType<typeof ssh2.Server> | null = null;
  private sshFingerprintValue: string | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly sshClients = new Set<SshConnection>();

  constructor(options: ZteSimulatorOptions = {}) {
    this.host = options.listenHost ?? LOOPBACK;
    this.telnetPortOption = options.telnetPort ?? 0;
    this.hostname = options.hostname ?? "ZXAN";
    this.username = options.username ?? "noc-uji";
    this.password = options.password ?? "sandi-uji";
    this.enablePassword = options.enablePassword;
    this.pageSize = options.pageSize ?? 24;
    this.honorTerminalLength = options.honorTerminalLength ?? true;
    this.maxLoginAttempts = options.maxLoginAttempts ?? 3;
    this.onuMngPromptWithPort = options.onuMngPromptWithPort ?? false;
    this.uncfg = [...(options.uncfg ?? [])];
    this.faults = [...(options.faults ?? [])];
    for (const init of options.onus ?? []) this.putOnu(init);
  }

  /** Buat simulator dan mulai server telnet di 127.0.0.1 (port acak). */
  static async start(options: ZteSimulatorOptions = {}): Promise<ZteOltSimulator> {
    const sim = new ZteOltSimulator(options);
    await sim.listenTelnet();
    return sim;
  }

  /** Port telnet (setelah start). */
  get port(): number {
    const addr = this.telnetServer?.address() as AddressInfo | null | undefined;
    if (!addr) throw new Error("Simulator telnet belum berjalan");
    return addr.port;
  }

  readonly host: string;
  private readonly telnetPortOption: number;

  /** Sidik jari host key SSH ("SHA256:...") setelah startSsh. */
  get sshHostFingerprint(): string | null {
    return this.sshFingerprintValue;
  }

  async listenTelnet(): Promise<number> {
    if (this.telnetServer) return this.port;
    const server = createServer((socket) => this.acceptTelnet(socket));
    this.telnetServer = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.telnetPortOption, this.host, () => resolve());
    });
    return this.port;
  }

  /** Mulai server SSH (ssh2) di 127.0.0.1 dengan host key ed25519 sementara. Mengembalikan port. */
  async startSsh(): Promise<number> {
    if (!this.sshServer) {
      const keys = ssh2.utils.generateKeyPairSync("ed25519");
      const parsed = ssh2.utils.parseKey(keys.public);
      if (parsed instanceof Error) throw parsed;
      this.sshFingerprintValue = sshFingerprint(parsed.getPublicSSH());
      const server = new ssh2.Server({ hostKeys: [keys.private] }, (client) => this.acceptSsh(client));
      this.sshServer = server;
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, this.host, () => resolve());
      });
    }
    return (this.sshServer.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    for (const c of this.sshClients) c.end();
    const closeServer = (srv: NetServer | null) =>
      new Promise<void>((resolve) => (srv && srv.listening ? srv.close(() => resolve()) : resolve()));
    await Promise.all([closeServer(this.telnetServer), closeServer(this.sshServer)]);
    this.telnetServer = null;
    this.sshServer = null;
  }

  // -------------------------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------------------------

  getOnu(pon: string, onuIndex: number): SimulatedOnu | undefined {
    return this.onus.get(`${pon}:${onuIndex}`);
  }

  /** ONU di satu port, urut nomor. */
  onusOn(pon: string): SimulatedOnu[] {
    return [...this.onus.values()].filter((o) => o.pon === pon).sort((a, b) => a.onuIndex - b.onuIndex);
  }

  putOnu(init: SimulatedOnuInit): SimulatedOnu {
    const onu: SimulatedOnu = {
      type: "ALL",
      name: null,
      description: null,
      adminState: "enable",
      phase: "working",
      onuRxDbm: -19.5,
      onuTxDbm: 2.1,
      oltRxDbm: -21.3,
      oltTxDbm: 5.2,
      distanceM: 1200,
      onlineDurationSec: 3600,
      history: [],
      config: [],
      ...init,
      sn: init.sn.toUpperCase(),
    };
    this.onus.set(`${onu.pon}:${onu.onuIndex}`, onu);
    return onu;
  }

  // -------------------------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------------------------

  private acceptTelnet(socket: Socket): void {
    this.connections++;
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => undefined);

    const negotiator = new TelnetNegotiator({ remote: [], local: [OPT_ECHO, OPT_SGA] });
    const conn = new SimConnection(this, {
      write: (text) => {
        if (!socket.destroyed) socket.write(Buffer.from(text, "utf8"));
      },
      close: () => socket.end(),
    });
    // Server menawarkan ECHO & SGA dan meminta NAWS (klien yang benar menolak NAWS).
    socket.write(Uint8Array.from([IAC, WILL, OPT_ECHO, IAC, WILL, OPT_SGA, IAC, DO, OPT_NAWS]));
    socket.on("data", (chunk: Buffer) => {
      // Balasan negosiasi dari klien hanya dibuang; opsi server sudah diumumkan di atas.
      const { data } = negotiator.feed(chunk);
      if (data.length > 0) conn.input(Buffer.from(data).toString("utf8"));
    });
    conn.start(true);
  }

  private acceptSsh(client: SshConnection): void {
    this.connections++;
    this.sshClients.add(client);
    client.on("close", () => this.sshClients.delete(client));
    client.on("error", () => undefined);
    client.on("authentication", (ctx) => {
      if (ctx.method === "password" && ctx.username === this.username && ctx.password === this.password) ctx.accept();
      else ctx.reject(["password"]);
    });
    client.on("ready", () => {
      client.on("session", (acceptSession) => {
        const session = acceptSession();
        session.on("pty", (accept) => accept?.());
        session.on("shell", (accept) => {
          const stream: ServerChannel = accept();
          const conn = new SimConnection(this, {
            write: (text) => {
              if (stream.writable) stream.write(text);
            },
            close: () => {
              stream.exit(0);
              stream.end();
            },
          });
          stream.on("data", (chunk: Buffer) => conn.input(chunk.toString("utf8")));
          // SSH: autentikasi sudah lewat protokol, langsung ke prompt CLI.
          conn.start(false);
        });
      });
    });
  }

  /** Cari gangguan untuk perintah ini (yang `once` dihapus setelah dipakai). */
  takeFault(command: string): SimulatorFault | null {
    const i = this.faults.findIndex((f) => f.match.test(command));
    if (i === -1) return null;
    const fault = this.faults[i]!;
    if (fault.once) this.faults.splice(i, 1);
    return fault;
  }
}

interface SimIo {
  write(text: string): void;
  close(): void;
}

/** Satu sesi CLI (per koneksi). */
class SimConnection {
  private state: InputState = "username";
  private mode: Mode = "exec";
  private line = "";
  private lastCr = false;
  private loginFailures = 0;
  private username = "";
  private paging: boolean;
  private pending: string[] = [];
  private ctxPon: string | null = null;
  private ctxOnu: SimulatedOnu | null = null;
  private confirmAction: (() => void) | null = null;

  constructor(
    private readonly sim: ZteOltSimulator,
    private readonly io: SimIo,
  ) {
    this.paging = sim.pageSize > 0;
  }

  start(withLogin: boolean): void {
    this.io.write(
      [
        "",
        "************************************************",
        `Welcome to ${this.sim.hostname} (simulator OLT ZTE untuk tes)`,
        "************************************************",
        "",
        "",
      ].join(CRLF),
    );
    if (withLogin) {
      this.state = "username";
      this.io.write("Username:");
    } else {
      this.loggedIn();
    }
  }

  input(text: string): void {
    for (const ch of text) {
      if (this.state === "closed") return;
      if (this.state === "more") {
        this.onMoreKey(ch);
        continue;
      }
      if (ch === "\r" || ch === "\n" || ch === "\0") {
        const isPairTail = this.lastCr && (ch === "\n" || ch === "\0");
        this.lastCr = ch === "\r";
        if (isPairTail) continue;
        if (ch === "\0") continue;
        const line = this.line;
        this.line = "";
        this.io.write(CRLF);
        this.onLine(line);
        continue;
      }
      this.lastCr = false;
      const echo = this.state !== "password" && this.state !== "enable-password";
      if (ch === "\b" || ch === "\x7f") {
        if (this.line.length > 0) {
          this.line = this.line.slice(0, -1);
          if (echo) this.io.write("\b \b");
        }
      } else if (ch === "\x03") {
        this.line = "";
        this.io.write(CRLF);
        this.showPrompt();
      } else if (ch === "?" && this.state === "cli") {
        this.io.write(`?${CRLF}  show       Show running system information${CRLF}  configure  Enter configuration mode${CRLF}`);
        this.io.write(this.promptText() + this.line);
      } else if (ch >= " " && ch !== "\x7f") {
        this.line += ch;
        if (echo) this.io.write(ch);
      }
    }
  }

  private onLine(raw: string): void {
    switch (this.state) {
      case "username":
        this.username = raw.trim();
        this.state = "password";
        this.io.write("Password:");
        return;
      case "password":
        if (this.username === this.sim.username && raw === this.sim.password) {
          this.loggedIn();
          return;
        }
        this.loginFailures++;
        this.io.write(`${SIM_BAD_LOGIN}${CRLF}`);
        if (this.loginFailures >= this.sim.maxLoginAttempts) {
          this.close();
          return;
        }
        this.state = "username";
        this.io.write("Username:");
        return;
      case "enable-password":
        this.state = "cli";
        if (raw === this.sim.enablePassword) this.mode = "exec";
        else this.io.write(`%Error 20209: Bad password.${CRLF}`);
        this.showPrompt();
        return;
      case "confirm": {
        const action = this.confirmAction;
        this.confirmAction = null;
        this.state = "cli";
        if (/^y(es)?$/i.test(raw.trim()) && action) action();
        else this.showPrompt();
        return;
      }
      case "cli":
        this.onCommand(raw);
        return;
      default:
        return;
    }
  }

  private loggedIn(): void {
    this.state = "cli";
    this.mode = this.sim.enablePassword === undefined ? "exec" : "user";
    this.showPrompt();
  }

  private promptText(): string {
    const h = this.sim.hostname;
    switch (this.mode) {
      case "user":
        return `${h}>`;
      case "exec":
        return `${h}#`;
      case "config":
        return `${h}(config)#`;
      case "if-olt":
      case "if-onu":
        return `${h}(config-if)#`;
      case "onu-mng":
        return this.sim.onuMngPromptWithPort && this.ctxOnu
          ? `${h}(gpon-onu-mng ${this.ctxOnu.pon}:${this.ctxOnu.onuIndex})#`
          : `${h}(gpon-onu-mng)#`;
    }
  }

  private showPrompt(): void {
    if (this.state !== "closed") this.io.write(this.promptText());
  }

  private close(): void {
    this.state = "closed";
    this.io.close();
  }

  /** Kirim output (dengan paging bila aktif) lalu prompt. */
  private reply(lines: readonly string[]): void {
    if (this.paging && this.sim.pageSize > 0 && lines.length > this.sim.pageSize) {
      this.io.write(lines.slice(0, this.sim.pageSize).map((l) => l + CRLF).join(""));
      this.pending = lines.slice(this.sim.pageSize);
      this.state = "more";
      this.io.write(MORE);
      return;
    }
    this.io.write(lines.map((l) => l + CRLF).join(""));
    this.showPrompt();
  }

  private onMoreKey(ch: string): void {
    this.io.write(ERASE_MORE);
    this.state = "cli";
    if (ch === "q" || ch === "Q" || ch === "\x03") {
      this.pending = [];
      this.io.write(CRLF);
      this.showPrompt();
      return;
    }
    const rest = this.pending;
    this.pending = [];
    this.reply(rest);
  }

  private error(message = SIM_INVALID_INPUT, caretAt = 0): void {
    const lines = message === SIM_INVALID_INPUT ? [`${" ".repeat(this.promptText().length + caretAt)}^`, message] : [message];
    this.reply(lines);
  }

  private onCommand(raw: string): void {
    const cmd = raw.trim().replace(/\s+/g, " ");
    if (cmd === "") {
      this.showPrompt();
      return;
    }
    this.sim.commandLog.push(cmd);

    const fault = this.sim.takeFault(cmd);
    if (fault?.action === "hang") return;
    if (fault?.action === "drop") {
      this.close();
      return;
    }
    if (fault?.action === "error") {
      this.error(fault.message ?? SIM_INVALID_INPUT);
      return;
    }

    const t = cmd.split(" ");
    const word = t[0]!.toLowerCase();

    if (word === "end") {
      if (this.mode !== "user") this.mode = "exec";
      this.showPrompt();
      return;
    }
    if (word === "exit" && t.length === 1) {
      this.exitMode();
      return;
    }

    switch (this.mode) {
      case "user":
        if (cmd === "enable") {
          this.state = "enable-password";
          this.io.write("Password:");
          return;
        }
        if (/^terminal length \d+$/.test(cmd)) return this.terminalLength(Number(t[2]));
        return this.error();
      case "exec":
        return this.execCommand(cmd, t);
      case "config":
        return this.configCommand(cmd, t);
      case "if-olt":
        return this.oltIfCommand(cmd, t);
      case "if-onu":
        return this.onuIfCommand(cmd, t);
      case "onu-mng":
        return this.onuMngCommand(cmd, t);
    }
  }

  private exitMode(): void {
    switch (this.mode) {
      case "user":
      case "exec":
        this.close();
        return;
      case "config":
        this.mode = "exec";
        break;
      default:
        this.mode = "config";
        this.ctxOnu = null;
        this.ctxPon = null;
    }
    this.showPrompt();
  }

  private terminalLength(n: number): void {
    if (this.sim.honorTerminalLength) this.paging = n > 0 && this.sim.pageSize > 0;
    this.showPrompt();
  }

  private execCommand(cmd: string, t: string[]): void {
    if (/^conf(ig(ure)?)? t(erminal)?$/i.test(cmd)) {
      this.mode = "config";
      this.reply(["Enter configuration commands, one per line.  End with CNTL/Z."]);
      return;
    }
    if (/^terminal length \d+$/.test(cmd)) return this.terminalLength(Number(t[2]));
    if (cmd === "enable") return this.showPrompt();
    if (cmd === "write") return this.reply(["Building configuration...", "..[OK]"]);
    if (cmd === "reboot") {
      this.state = "confirm";
      this.confirmAction = () => {
        this.io.write(`Rebooting...${CRLF}`);
        this.close();
      };
      this.io.write("Confirm to reboot the system? [yes/no]:");
      return;
    }
    if (word0(t) === "show") return this.showCommand(cmd, t);
    this.error();
  }

  private configCommand(cmd: string, t: string[]): void {
    if (word0(t) === "show") return this.showCommand(cmd, t);
    if (t[0] === "interface" && t.length === 2) {
      const pon = parseOltIf(t[1]);
      if (pon) {
        this.mode = "if-olt";
        this.ctxPon = pon;
        return this.showPrompt();
      }
      const onuIf = parseOnuIf(t[1]);
      if (onuIf) {
        const onu = this.sim.getOnu(onuIf.pon, onuIf.onuIndex);
        if (!onu) return this.error(SIM_ONU_NOT_EXIST);
        this.mode = "if-onu";
        this.ctxOnu = onu;
        return this.showPrompt();
      }
      return this.error(SIM_INVALID_INPUT, "interface ".length);
    }
    if (t[0] === "pon-onu-mng" && t.length === 2) {
      const onuIf = parseOnuIf(t[1]);
      if (!onuIf) return this.error(SIM_INVALID_INPUT, "pon-onu-mng ".length);
      const onu = this.sim.getOnu(onuIf.pon, onuIf.onuIndex);
      if (!onu) return this.error(SIM_ONU_NOT_EXIST);
      this.mode = "onu-mng";
      this.ctxOnu = onu;
      return this.showPrompt();
    }
    this.error();
  }

  private oltIfCommand(cmd: string, _t: string[]): void {
    const pon = this.ctxPon!;
    const add = /^onu (\d{1,3}) type (\S+) sn (\S+)$/.exec(cmd);
    if (add) {
      const onuIndex = Number(add[1]);
      const sn = add[3]!.toUpperCase();
      if (onuIndex < 1 || onuIndex > MAX_ONU_INDEX || !/^[A-Z]{4}[0-9A-F]{8}$/.test(sn)) return this.error();
      if (this.sim.getOnu(pon, onuIndex)) return this.error(SIM_ONU_INDEX_USED);
      if ([...this.sim.onus.values()].some((o) => o.sn === sn)) return this.error(SIM_SN_REGISTERED);
      this.sim.uncfg = this.sim.uncfg.filter((u) => u.sn.toUpperCase() !== sn);
      this.sim.putOnu({ pon, onuIndex, sn, type: add[2]!, onlineDurationSec: 0 });
      return this.reply(["[Successful]"]);
    }
    const del = /^no onu (\d{1,3})$/.exec(cmd);
    if (del) {
      if (!this.sim.onus.delete(`${pon}:${Number(del[1])}`)) return this.error(SIM_ONU_NOT_EXIST);
      return this.reply(["[Successful]"]);
    }
    this.error();
  }

  private onuIfCommand(cmd: string, t: string[]): void {
    const onu = this.ctxOnu!;
    if (!ONU_IF_COMMANDS.has(word0(t)) || t.length < 2 || !vlansValid(cmd)) return this.error();
    if (t[0] === "name") onu.name = t[1]!;
    if (t[0] === "description") onu.description = t[1]!;
    onu.config.push(cmd);
    this.showPrompt();
  }

  private onuMngCommand(cmd: string, t: string[]): void {
    const onu = this.ctxOnu!;
    if (cmd === "reboot") {
      onu.rebootCount = (onu.rebootCount ?? 0) + 1;
      return this.reply(["[Successful]"]);
    }
    if (!ONU_MNG_COMMANDS.has(word0(t)) || t.length < 2 || !vlansValid(cmd)) return this.error();
    // wan-ip N ditulis ulang = menimpa konfigurasi lama (bukan menambah baris)
    const wan = /^wan-ip (\d+) /.exec(cmd);
    if (wan) onu.config = onu.config.filter((c) => !c.startsWith(`wan-ip ${wan[1]} `));
    onu.config.push(cmd);
    this.showPrompt();
  }

  private showCommand(cmd: string, t: string[]): void {
    const uncfg = /^show gpon onu uncfg(?: (\S+))?$/.exec(cmd);
    if (uncfg) {
      if (uncfg[1] === undefined) return this.reply(renderUncfg(this.sim.uncfg));
      const pon = parseOltIf(uncfg[1]);
      if (!pon) return this.error();
      return this.reply(renderUncfg(this.sim.uncfg.filter((u) => u.pon === pon)));
    }
    const run = /^show running-config interface (\S+)$/.exec(cmd);
    if (run) {
      const pon = parseOltIf(run[1]);
      if (!pon) return this.error();
      return this.reply(renderOltRunningConfig(pon, this.sim.onusOn(pon)));
    }
    const state = /^show gpon onu state (\S+)$/.exec(cmd);
    if (state) {
      const pon = parseOltIf(state[1]);
      if (!pon) return this.error();
      return this.reply(renderOnuStates(this.sim.onusOn(pon)));
    }
    const att = /^show pon power attenuation (\S+)$/.exec(cmd);
    if (att) return this.withOnu(att[1], renderAttenuation);
    const detail = /^show gpon onu detail-info (\S+)$/.exec(cmd);
    if (detail) return this.withOnu(detail[1], renderOnuDetail);
    const onuRun = /^show onu running config (\S+)$/.exec(cmd);
    if (onuRun) {
      return this.withOnu(onuRun[1], (o) => ["Building configuration...", "!", ...o.config.map((c) => "  " + c), "!"]);
    }
    if (t[1] === "version") return this.reply(["ZXA10 C320 Software, Version V2.1.0 (simulator)"]);
    this.error();
  }

  private withOnu(token: string | undefined, render: (o: SimulatedOnu) => string[]): void {
    const ref = parseOnuIf(token);
    if (!ref) return this.error();
    const onu = this.sim.getOnu(ref.pon, ref.onuIndex);
    if (!onu) return this.reply([SIM_ONU_NOT_EXIST]);
    this.reply(render(onu));
  }
}

const word0 = (t: readonly string[]) => (t[0] ?? "").toLowerCase();

export { NO_INFORMATION as SIM_NO_INFORMATION };
