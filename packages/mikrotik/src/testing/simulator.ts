/**
 * Simulator RouterOS API di memori, KHUSUS untuk tes.
 *
 * Server TCP/TLS yang selalu listen di 127.0.0.1 dan berbicara dengan protokol yang sama dengan
 * router asli (word, sentence, .tag, !re / !done / !trap / !fatal / !empty, /login, /cancel, /quit).
 * State yang disimulasikan: /ppp/secret, /ppp/active, /ppp/profile, /interface (+ monitor-traffic
 * once), /system/resource, /system/identity, /ip/hotspot/user.
 *
 * Bisa juga menyuntik gangguan: perintah menggantung (hang), latensi, trap, !fatal, dan putus koneksi.
 */
import { X509Certificate } from "node:crypto";
import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import type { RouterOsConnectOptions } from "../client";
import { decodeLength, encodeSentence, SentenceDecoder } from "../protocol";

/** Satu item RouterOS dengan kunci asli (kebab-case), termasuk ".id". */
export type SimulatorItem = Record<string, string>;
type ReplySentence = string[];

/** Potongan terbesar di bagian isi word yang tidak rawan; cukup kecil supaya satu word panjang tetap terbelah beberapa kali. */
const COARSE_CHUNK = 1500;
/** Byte di sekitar prefix panjang, tepi word, dan karakter non-ASCII dipotong 1-3 byte. */
const FINE_MARGIN = 6;

/**
 * Rencana pemotongan balasan. Memotong SETIAP byte 1-3 byte membuat word 16 KB butuh ~8.000 tulis socket + tick
 * setImmediate; di mesin yang sedang sibuk itu melewati batas waktu tes tanpa menguji hal tambahan, karena isi word
 * yang seragam tidak berbeda dari byte sebelahnya. Yang diuji adalah batas: prefix panjang (1-5 byte) yang
 * terbelah, awal/akhir word, dan karakter UTF-8 multibyte yang terbelah. Hanya itu yang dipotong halus.
 */
export function fragmentPlan(bytes: Uint8Array): number[] {
  const fine = new Uint8Array(bytes.length);
  const mark = (from: number, to: number) => {
    for (let i = Math.max(0, from); i < Math.min(bytes.length, to); i++) fine[i] = 1;
  };
  for (let i = 0; i < bytes.length; i++) if (bytes[i]! >= 0x80) mark(i - 3, i + 4);
  let offset = 0;
  while (offset < bytes.length) {
    const prefix = decodeLength(bytes, offset);
    if (!prefix) break;
    const start = offset + prefix.size;
    const end = start + prefix.length;
    mark(offset - FINE_MARGIN, start + FINE_MARGIN);
    mark(end - FINE_MARGIN, end + FINE_MARGIN);
    offset = end;
  }
  const plan: number[] = [];
  let pos = 0;
  let n = 1;
  while (pos < bytes.length) {
    let size: number;
    if (fine[pos]) {
      size = Math.min(n, bytes.length - pos);
      n = (n % 3) + 1;
    } else {
      size = 1;
      while (pos + size < bytes.length && !fine[pos + size] && size < COARSE_CHUNK) size++;
    }
    plan.push(size);
    pos += size;
  }
  return plan;
}

export interface SimulatorUser {
  name: string;
  password: string;
}

export interface RouterOsSimulatorOptions {
  /** Akun API yang diterima. Default: SIMULATOR_DEFAULT_USER. */
  users?: SimulatorUser[];
  /** Sertifikat TLS (PEM). Bila diisi, server memakai TLS seperti layanan api-ssl. */
  tls?: { key: string; cert: string };
  /** Port; default 0 (acak). */
  port?: number;
  /**
   * Alamat listen; default 127.0.0.1. Hanya lingkungan staging QA (apps/staging, di jaringan Docker internal tanpa
   * akses keluar) yang mengisinya dengan "0.0.0.0" supaya bisa dijangkau kontainer lain. Tes selalu memakai bawaan.
   */
  host?: string;
  /**
   * Kirim balasan terpotong di tick berbeda (menguji data TCP terpotong): potongan 1-3 byte di tempat yang rawan
   * (prefix panjang, awal/akhir word, karakter UTF-8 multibyte), potongan besar di isi word yang seragam
   * (lihat fragmentPlan).
   */
  fragmentReplies?: boolean;
  /** Kirim !empty bila print tidak menemukan data (perilaku RouterOS >= 7.18). */
  emptyReplies?: boolean;
  /** Tiru router lama (< 6.43): /login dibalas challenge =ret=. */
  legacyLogin?: boolean;
  /** Pelanggan otomatis dial ulang setelah sesinya diputus (seperti modem asli). */
  autoReconnect?: boolean;
}

export interface ReceivedSentence {
  connection: number;
  words: string[];
}

export interface SimulatorSession {
  id: string;
  name: string;
  address: string;
  /** Profil secret saat sesi ini tersambung (di router asli tidak terlihat dari /ppp/active). */
  profile: string;
}

export interface TrafficRates {
  rxBps: number;
  txBps: number;
  rxPps?: number;
  txPps?: number;
}

/** Akun bawaan simulator (fiktif). */
export const SIMULATOR_DEFAULT_USER: Readonly<SimulatorUser> = { name: "api-uji", password: "rahasia-uji" };

interface MenuSpec {
  readonly actions: ReadonlySet<string>;
  readonly writable: ReadonlySet<string>;
  readonly required?: readonly string[];
  readonly defaults?: Readonly<SimulatorItem>;
  readonly unique?: string;
  /** Kunci tambahan yang membatasi keunikan, mis. user hotspot unik per (name, server). */
  readonly uniqueScope?: readonly string[];
  readonly duplicateMessage?: string;
}

const READ_ONLY = new Set(["print", "getall"]);
const CRUD = new Set(["print", "getall", "add", "set", "remove", "enable", "disable"]);
const BOOLEAN_KEYS = new Set(["disabled", "running", "dynamic", "radius", "default"]);
const PPP_SERVICES = new Set(["any", "async", "l2tp", "ovpn", "pppoe", "pptp", "sstp"]);

const MENUS = new Map<string, MenuSpec>([
  [
    "/ppp/secret",
    {
      actions: CRUD,
      writable: new Set([
        "name",
        "password",
        "service",
        "profile",
        "local-address",
        "remote-address",
        "caller-id",
        "routes",
        "limit-bytes-in",
        "limit-bytes-out",
        "comment",
        "disabled",
      ]),
      required: ["name"],
      defaults: { service: "any", profile: "default", password: "", "caller-id": "", disabled: "false" },
      unique: "name",
      duplicateMessage: "failure: secret with the same name already exists",
    },
  ],
  ["/ppp/active", { actions: new Set([...READ_ONLY, "remove"]), writable: new Set() }],
  [
    "/ppp/profile",
    {
      actions: new Set([...READ_ONLY, "add", "set", "remove"]),
      writable: new Set(["name", "local-address", "remote-address", "rate-limit", "only-one", "comment"]),
      required: ["name"],
      defaults: { "only-one": "default", default: "false" },
      unique: "name",
      duplicateMessage: "failure: profile with the same name already exists",
    },
  ],
  [
    "/interface",
    {
      actions: new Set([...READ_ONLY, "set", "enable", "disable"]),
      writable: new Set(["name", "comment", "disabled", "mtu"]),
      unique: "name",
    },
  ],
  [
    "/ip/hotspot/user",
    {
      actions: CRUD,
      writable: new Set([
        "name",
        "password",
        "profile",
        "server",
        "limit-uptime",
        "limit-bytes-total",
        "comment",
        "disabled",
        "email",
      ]),
      required: ["name"],
      defaults: { server: "all", profile: "default", disabled: "false", uptime: "0s", "bytes-in": "0", "bytes-out": "0" },
      unique: "name",
      // Seperti RouterOS: nama yang sama boleh dipakai di server hotspot yang berbeda.
      uniqueScope: ["server"],
      duplicateMessage: "failure: already have user with this name for this server",
    },
  ],
]);

const DEFAULT_RESOURCE: Readonly<SimulatorItem> = {
  uptime: "1w2d3h4m5s",
  version: "7.16.2 (stable)",
  "build-time": "2026-01-01 00:00:00",
  "free-memory": String(800 * 1024 * 1024),
  "total-memory": String(1024 * 1024 * 1024),
  cpu: "Simulator",
  "cpu-count": "4",
  "cpu-frequency": "1200",
  "cpu-load": "3",
  "free-hdd-space": String(100 * 1024 * 1024),
  "total-hdd-space": String(128 * 1024 * 1024),
  "architecture-name": "x86_64",
  "board-name": "OMVI Simulator",
  platform: "MikroTik",
};

/** Error di dalam simulator yang dibalas sebagai !trap. */
class SimTrap extends Error {
  constructor(
    message: string,
    readonly category?: number,
  ) {
    super(message);
  }
}

function trap(message: string, category?: number): ReplySentence[] {
  const words = ["!trap"];
  if (category !== undefined) words.push(`=category=${category}`);
  words.push(`=message=${message}`);
  return [words, ["!done"]];
}

interface IncomingCommand {
  path: string;
  attrs: SimulatorItem;
  queries: string[];
  tag: string | undefined;
}

function parseIncoming(words: readonly string[]): IncomingCommand {
  const [path = "", ...rest] = words;
  const attrs = Object.create(null) as SimulatorItem;
  const queries: string[] = [];
  let tag: string | undefined;
  for (const word of rest) {
    if (word.startsWith("=")) {
      const eq = word.indexOf("=", 1);
      if (eq === -1) attrs[word.slice(1)] = "";
      else attrs[word.slice(1, eq)] = word.slice(eq + 1);
    } else if (word.startsWith("?")) {
      queries.push(word.slice(1));
    } else if (word.startsWith(".tag=")) {
      tag = word.slice(5);
    }
  }
  return { path, attrs, queries, tag };
}

function normalizeBool(key: string, value: string): string {
  if (value === "yes" || value === "true") return "true";
  if (value === "no" || value === "false") return "false";
  throw new SimTrap(`value of ${key} must be yes or no`);
}

/** Query RouterOS: ?k=v (sama), ?k (punya), ?-k (tidak punya), ?<k=v / ?>k=v (angka). Semua AND. */
function matches(item: SimulatorItem, queries: readonly string[]): boolean {
  for (const q of queries) {
    if (q.startsWith("#")) throw new SimTrap("simulator: query stack '#' tidak didukung");
    if (q.startsWith("-")) {
      if (Object.hasOwn(item, q.slice(1))) return false;
      continue;
    }
    const eq = q.indexOf("=");
    if (q.startsWith("<") || q.startsWith(">")) {
      if (eq === -1) throw new SimTrap("invalid query");
      const key = q.slice(1, eq);
      const limit = Number(q.slice(eq + 1));
      if (!Object.hasOwn(item, key)) return false;
      const actual = Number(item[key]);
      if (!(q.startsWith("<") ? actual < limit : actual > limit)) return false;
      continue;
    }
    if (eq === -1) {
      if (!Object.hasOwn(item, q)) return false;
      continue;
    }
    const key = q.slice(0, eq);
    if (!Object.hasOwn(item, key) || item[key] !== q.slice(eq + 1)) return false;
  }
  return true;
}

function itemWords(item: SimulatorItem, proplist: readonly string[] | undefined): string[] {
  const words: string[] = [];
  for (const key of proplist ?? Object.keys(item)) {
    if (Object.hasOwn(item, key)) words.push(`=${key}=${item[key]}`);
  }
  return words;
}

/** Satu koneksi klien ke simulator. */
class SimConnection {
  loggedIn = false;
  readonly #socket: Socket;
  readonly #fragment: boolean;
  readonly #decoder = new SentenceDecoder();
  /** Perintah yang belum dibalas (latensi/hang), per tag -> fungsi pembatal. */
  readonly #running = new Map<string, () => void>();
  readonly #outbox: Buffer[] = [];
  #flushing = false;
  #ending = false;
  #closed = false;

  constructor(
    readonly id: number,
    socket: Socket,
    fragment: boolean,
    onSentence: (conn: SimConnection, words: string[]) => void,
    onClose: (conn: SimConnection) => void,
  ) {
    this.#socket = socket;
    this.#fragment = fragment;
    socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => {
      let sentences: string[][];
      try {
        sentences = this.#decoder.push(chunk);
      } catch {
        this.destroy();
        return;
      }
      for (const words of sentences) {
        if (this.#closed) return;
        onSentence(this, words);
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      this.#closed = true;
      this.#cancelAll();
      onClose(this);
    });
  }

  track(tag: string | undefined, cancel: () => void): void {
    if (tag !== undefined) this.#running.set(tag, cancel);
  }

  untrack(tag: string | undefined): void {
    if (tag !== undefined) this.#running.delete(tag);
  }

  /** Batalkan perintah yang masih berjalan; true bila ada. */
  cancel(tag: string): boolean {
    const cancel = this.#running.get(tag);
    if (!cancel) return false;
    this.#running.delete(tag);
    cancel();
    return true;
  }

  runningTags(): string[] {
    return [...this.#running.keys()];
  }

  reply(tag: string | undefined, sentences: readonly ReplySentence[]): void {
    for (const sentence of sentences) this.#send(tag === undefined ? sentence : [...sentence, `.tag=${tag}`]);
  }

  /** Kirim !fatal lalu tutup koneksi (seperti balasan /quit atau router reboot). */
  fatal(message: string): void {
    this.#send(["!fatal", message]);
    this.#ending = true;
    this.#flush();
  }

  destroy(reset = false): void {
    this.#closed = true;
    this.#cancelAll();
    if (reset) this.#socket.resetAndDestroy();
    else this.#socket.destroy();
  }

  #cancelAll(): void {
    for (const cancel of this.#running.values()) cancel();
    this.#running.clear();
  }

  #send(words: string[]): void {
    if (this.#closed || this.#ending) return;
    const bytes = encodeSentence(words);
    if (!this.#fragment) {
      this.#outbox.push(bytes);
    } else {
      // Potongan 1, 2, 3, ... byte di titik rawan (prefix panjang, tepi word, UTF-8 multibyte), besar di isi word.
      let i = 0;
      for (const size of fragmentPlan(bytes)) {
        this.#outbox.push(bytes.subarray(i, i + size));
        i += size;
      }
    }
    this.#flush();
  }

  #flush(): void {
    if (this.#flushing) return;
    if (!this.#fragment) {
      for (let chunk = this.#outbox.shift(); chunk; chunk = this.#outbox.shift()) this.#socket.write(chunk);
      if (this.#ending) this.#socket.end();
      return;
    }
    this.#flushing = true;
    const step = () => {
      if (this.#closed) {
        this.#flushing = false;
        return;
      }
      const chunk = this.#outbox.shift();
      if (!chunk) {
        this.#flushing = false;
        if (this.#ending) this.#socket.end();
        return;
      }
      this.#socket.write(chunk);
      setImmediate(step);
    };
    step();
  }
}

export class RouterOsSimulator {
  readonly host: string;
  /** Semua sentence yang diterima simulator (urut, termasuk /login). */
  readonly received: ReceivedSentence[] = [];

  readonly #options: RouterOsSimulatorOptions;
  readonly #users: SimulatorUser[];
  readonly #fingerprint256: string | undefined;
  readonly #menus = new Map<string, SimulatorItem[]>();
  readonly #traffic = new Map<string, Required<TrafficRates>>();
  readonly #sessionProfiles = new Map<string, string>();
  /** .id sesi aktif -> nama interface dinamisnya. */
  readonly #sessionInterfaces = new Map<string, string>();
  readonly #hangs = new Set<string>();
  readonly #latency = new Map<string, number>();
  readonly #failures = new Map<string, Array<{ message: string; category: number | undefined }>>();
  readonly #connections = new Set<SimConnection>();
  #resource: SimulatorItem = { ...DEFAULT_RESOURCE };
  #identity = "MikroTik";
  #server: Server | undefined;
  #nextId = 1;
  #nextConnection = 1;
  #nextSession = 1;

  /** Jalankan simulator di 127.0.0.1 (port acak bila tidak diisi). */
  static async start(options: RouterOsSimulatorOptions = {}): Promise<RouterOsSimulator> {
    const sim = new RouterOsSimulator(options);
    await sim.#listen();
    return sim;
  }

  private constructor(options: RouterOsSimulatorOptions) {
    this.#options = options;
    this.host = options.host ?? "127.0.0.1";
    this.#users = options.users ?? [{ ...SIMULATOR_DEFAULT_USER }];
    this.#fingerprint256 = options.tls ? new X509Certificate(options.tls.cert).fingerprint256 : undefined;
    for (const path of MENUS.keys()) this.#menus.set(path, []);
    this.#insert("/ppp/profile", { name: "default", "only-one": "default", default: "true" });
    this.#insert("/ppp/profile", { name: "default-encryption", "only-one": "default", default: "true" });
    this.addInterface({ name: "ether1", type: "ether" });
  }

  get port(): number {
    if (!this.#server) throw new Error("Simulator belum berjalan");
    return (this.#server.address() as AddressInfo).port;
  }

  /** Sidik jari SHA-256 sertifikat TLS simulator (bila TLS). */
  get fingerprint256(): string | undefined {
    return this.#fingerprint256;
  }

  /** Jumlah koneksi klien yang sedang terbuka. */
  get connectionCount(): number {
    return this.#connections.size;
  }

  /** Opsi koneksi siap pakai untuk RouterOsClient.connect (akun pertama, TLS dipin bila aktif). */
  clientOptions(overrides: Partial<RouterOsConnectOptions> = {}): RouterOsConnectOptions {
    const user = this.#users[0] ?? SIMULATOR_DEFAULT_USER;
    return {
      host: this.host,
      port: this.port,
      tls: this.#fingerprint256 ? { fingerprint256: this.#fingerprint256 } : false,
      username: user.name,
      password: user.password,
      connectTimeoutMs: 3_000,
      commandTimeoutMs: 3_000,
      ...overrides,
    };
  }

  /** Hentikan server dan putus semua koneksi. */
  async close(): Promise<void> {
    for (const conn of this.#connections) conn.destroy();
    this.#connections.clear();
    const server = this.#server;
    this.#server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ---------------------------------------------------------------------------
  // Data awal & pemeriksaan state (untuk tes)
  // ---------------------------------------------------------------------------

  addProfile(profile: { name: string; localAddress?: string; remoteAddress?: string; rateLimit?: string; comment?: string }): string {
    return this.#insert("/ppp/profile", {
      name: profile.name,
      ...(profile.localAddress !== undefined ? { "local-address": profile.localAddress } : {}),
      ...(profile.remoteAddress !== undefined ? { "remote-address": profile.remoteAddress } : {}),
      ...(profile.rateLimit !== undefined ? { "rate-limit": profile.rateLimit } : {}),
      "only-one": "default",
      ...(profile.comment !== undefined ? { comment: profile.comment } : {}),
      default: "false",
    });
  }

  addSecret(secret: {
    name: string;
    password?: string;
    profile?: string;
    service?: string;
    comment?: string;
    disabled?: boolean;
    remoteAddress?: string;
    /** Lewati pemeriksaan nama unik: meniru nama ganda hasil konfigurasi manual di router asli. */
    allowDuplicate?: boolean;
  }): string {
    return this.#insert(
      "/ppp/secret",
      {
      name: secret.name,
      service: secret.service ?? "pppoe",
      password: secret.password ?? "",
      profile: secret.profile ?? "default",
      "caller-id": "",
      ...(secret.remoteAddress !== undefined ? { "remote-address": secret.remoteAddress } : {}),
      disabled: secret.disabled ? "true" : "false",
      ...(secret.comment !== undefined ? { comment: secret.comment } : {}),
      },
      secret.allowDuplicate === true,
    );
  }

  /** Sambungkan sesi PPPoE untuk secret yang ada & aktif (membuat /ppp/active + interface dinamis). */
  connectSession(name: string, options: { address?: string; callerId?: string; uptime?: string } = {}): string {
    const secret = this.#items("/ppp/secret").find((s) => s.name === name);
    if (!secret) throw new Error(`Simulator: secret '${name}' tidak ada`);
    if (secret.disabled === "true") throw new Error(`Simulator: secret '${name}' nonaktif`);
    const n = this.#nextSession++;
    const id = this.#allocateId();
    this.#items("/ppp/active").push({
      ".id": id,
      name,
      service: secret.service === "any" ? "pppoe" : (secret.service ?? "pppoe"),
      "caller-id": options.callerId ?? `02:00:00:00:${(n >> 8).toString(16).padStart(2, "0")}:${(n & 0xff).toString(16).padStart(2, "0")}`,
      address: options.address ?? `192.0.2.${(n % 200) + 10}`,
      uptime: options.uptime ?? "1m5s",
      encoding: "",
      "session-id": `0x${(0x81000000 + n).toString(16).toUpperCase()}`,
      radius: "false",
    });
    this.#sessionProfiles.set(id, secret.profile ?? "default");
    // Seperti RouterOS: sesi kedua untuk nama yang sama (only-one=no) mendapat "<pppoe-NAMA-2>", dst.
    const ifaces = this.#items("/interface");
    let ifaceName = `<pppoe-${name}>`;
    for (let i = 2; ifaces.some((it) => it.name === ifaceName); i++) ifaceName = `<pppoe-${name}-${i}>`;
    this.addInterface({ name: ifaceName, type: "pppoe-in", dynamic: true });
    this.#sessionInterfaces.set(id, ifaceName);
    return id;
  }

  /**
   * Putus semua sesi PPPoE atas nama ini, seperti modem pelanggan mati. reconnect=false: tidak dial ulang walau
   * autoReconnect aktif (dipakai staging QA untuk meniru pelanggan yang putus-sambung). Mengembalikan jumlah sesi.
   */
  disconnectSession(name: string, options: { reconnect?: boolean } = {}): number {
    const active = this.#items("/ppp/active");
    const targets = active.filter((s) => s.name === name);
    const auto = this.#options.autoReconnect;
    if (options.reconnect === false) this.#options.autoReconnect = false;
    try {
      for (const session of targets) {
        active.splice(active.indexOf(session), 1);
        this.#afterSessionRemoved(session);
      }
    } finally {
      this.#options.autoReconnect = auto;
    }
    return targets.length;
  }

  addInterface(iface: { name: string; type?: string; running?: boolean; disabled?: boolean; dynamic?: boolean; comment?: string }): string {
    return this.#insert("/interface", {
      name: iface.name,
      type: iface.type ?? "ether",
      mtu: "1500",
      running: iface.running === false ? "false" : "true",
      disabled: iface.disabled ? "true" : "false",
      ...(iface.dynamic ? { dynamic: "true" } : {}),
      ...(iface.comment !== undefined ? { comment: iface.comment } : {}),
      "rx-byte": "0",
      "tx-byte": "0",
      "rx-packet": "0",
      "tx-packet": "0",
      "rx-error": "0",
      "tx-error": "0",
      "rx-drop": "0",
      "tx-drop": "0",
    });
  }

  /** Atur laju traffic interface (untuk monitor-traffic once). */
  setTraffic(name: string, rates: TrafficRates): void {
    this.#traffic.set(name, { rxPps: 0, txPps: 0, ...rates });
  }

  /** Ubah counter/atribut interface, mis. { "rx-byte": "1000" }. */
  updateInterface(name: string, values: SimulatorItem): void {
    const iface = this.#items("/interface").find((i) => i.name === name);
    if (!iface) throw new Error(`Simulator: interface '${name}' tidak ada`);
    Object.assign(iface, values);
  }

  /** Ubah nilai /system/resource, mis. { "cpu-load": "42" }. */
  setResource(values: SimulatorItem): void {
    this.#resource = { ...this.#resource, ...values };
  }

  setIdentity(name: string): void {
    this.#identity = name;
  }

  addHotspotUser(user: {
    name: string;
    password?: string;
    profile?: string;
    /** Default "all". */
    server?: string;
    limitUptime?: string;
    limitBytesTotal?: number;
    /** Pemakaian yang sudah tercatat di router (untuk tes pembacaan pemakaian). */
    uptime?: string;
    bytesIn?: number;
    bytesOut?: number;
    disabled?: boolean;
    comment?: string;
  }): string {
    return this.#insert("/ip/hotspot/user", {
      name: user.name,
      server: user.server ?? "all",
      password: user.password ?? "",
      profile: user.profile ?? "default",
      ...(user.limitUptime !== undefined ? { "limit-uptime": user.limitUptime } : {}),
      ...(user.limitBytesTotal !== undefined ? { "limit-bytes-total": String(user.limitBytesTotal) } : {}),
      uptime: user.uptime ?? "0s",
      "bytes-in": String(user.bytesIn ?? 0),
      "bytes-out": String(user.bytesOut ?? 0),
      disabled: user.disabled ? "true" : "false",
      ...(user.comment !== undefined ? { comment: user.comment } : {}),
    });
  }

  /** Salinan semua item di sebuah menu, mis. items("/ppp/secret"). */
  items(menuPath: string): SimulatorItem[] {
    return this.#items(menuPath).map((item) => ({ ...item }));
  }

  /** Salinan secret dengan nama tertentu (termasuk password, untuk assert di tes). */
  secret(name: string): SimulatorItem | undefined {
    const found = this.#items("/ppp/secret").find((s) => s.name === name);
    return found ? { ...found } : undefined;
  }

  /** Sesi aktif beserta profil yang dipakai saat tersambung. */
  sessions(): SimulatorSession[] {
    return this.#items("/ppp/active").map((s) => ({
      id: s[".id"] ?? "",
      name: s.name ?? "",
      address: s.address ?? "",
      profile: this.#sessionProfiles.get(s[".id"] ?? "") ?? "",
    }));
  }

  /** Sentence yang diterima, opsional hanya untuk satu path perintah. */
  commands(path?: string): string[][] {
    return this.received.filter((r) => path === undefined || r.words[0] === path).map((r) => r.words);
  }

  // ---------------------------------------------------------------------------
  // Gangguan buatan
  // ---------------------------------------------------------------------------

  /** Perintah dengan path ini tidak akan pernah dibalas (kecuali dibatalkan dengan /cancel). */
  hang(path: string): void {
    this.#hangs.add(path);
  }

  /** Tunda balasan perintah dengan path ini. */
  setLatency(path: string, ms: number): void {
    this.#latency.set(path, ms);
  }

  /** Perintah berikutnya dengan path ini dibalas !trap. */
  failNext(path: string, message: string, category?: number): void {
    const queue = this.#failures.get(path) ?? [];
    queue.push({ message, category });
    this.#failures.set(path, queue);
  }

  clearFaults(): void {
    this.#hangs.clear();
    this.#latency.clear();
    this.#failures.clear();
  }

  /** Putus semua koneksi mendadak (TCP RST), seperti kabel dicabut. */
  dropConnections(): void {
    for (const conn of this.#connections) conn.destroy(true);
  }

  /** Kirim !fatal ke semua koneksi lalu tutup, seperti router yang reboot. */
  sendFatal(message: string): void {
    for (const conn of this.#connections) conn.fatal(message);
  }

  // ---------------------------------------------------------------------------
  // Server & protokol
  // ---------------------------------------------------------------------------

  async #listen(): Promise<void> {
    const accept = (socket: Socket) => {
      const conn = new SimConnection(
        this.#nextConnection++,
        socket,
        this.#options.fragmentReplies === true,
        (c, words) => this.#onSentence(c, words),
        (c) => this.#connections.delete(c),
      );
      this.#connections.add(conn);
    };
    const tls = this.#options.tls;
    const server = tls ? createTlsServer({ key: tls.key, cert: tls.cert }, accept) : createNetServer(accept);
    // Klien yang menolak sertifikat memutus handshake: bukan error simulator.
    server.on("tlsClientError", () => {});
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.#options.port ?? 0, this.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.#server = server;
  }

  #onSentence(conn: SimConnection, words: string[]): void {
    const cmd = parseIncoming(words);
    this.received.push({ connection: conn.id, words: [...words] });
    try {
      this.#handle(conn, cmd);
    } catch (error) {
      conn.reply(cmd.tag, trap(`simulator: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  #handle(conn: SimConnection, cmd: IncomingCommand): void {
    const { tag } = cmd;
    if (cmd.path === "/login") return conn.reply(tag, this.#login(conn, cmd));
    if (cmd.path === "/quit") return conn.fatal("session terminated on request");
    if (cmd.path === "/cancel") return conn.reply(tag, this.#cancel(conn, cmd));
    if (!conn.loggedIn) return conn.reply(tag, trap("not logged in"));

    if (this.#hangs.has(cmd.path)) {
      conn.track(tag, () => {});
      return;
    }
    const failure = this.#failures.get(cmd.path)?.shift();
    const run = () => {
      conn.untrack(tag);
      conn.reply(tag, failure ? trap(failure.message, failure.category) : this.#execute(cmd));
    };
    const delay = this.#latency.get(cmd.path) ?? 0;
    if (delay > 0) {
      const timer = setTimeout(run, delay);
      conn.track(tag, () => clearTimeout(timer));
    } else {
      run();
    }
  }

  #login(conn: SimConnection, cmd: IncomingCommand): ReplySentence[] {
    // Router < 6.43: abaikan password, balas challenge MD5 (yang sengaja tidak didukung klien).
    if (this.#options.legacyLogin) return [["!done", "=ret=0123456789abcdef0123456789abcdef"]];
    const ok = this.#users.some((u) => u.name === cmd.attrs.name && u.password === cmd.attrs.password);
    if (!ok) return trap("invalid user name or password (6)");
    conn.loggedIn = true;
    return [["!done"]];
  }

  #cancel(conn: SimConnection, cmd: IncomingCommand): ReplySentence[] {
    const target = cmd.attrs.tag;
    for (const tag of target === undefined ? conn.runningTags() : [target]) {
      if (conn.cancel(tag)) conn.reply(tag, trap("interrupted", 2));
    }
    return [["!done"]];
  }

  #execute(cmd: IncomingCommand): ReplySentence[] {
    try {
      switch (cmd.path) {
        case "/system/resource/print":
          return this.#printSingle(this.#resource, cmd);
        case "/system/identity/print":
          return this.#printSingle({ name: this.#identity }, cmd);
        case "/interface/monitor-traffic":
          return this.#monitorTraffic(cmd);
      }
      const slash = cmd.path.lastIndexOf("/");
      const menuPath = cmd.path.slice(0, slash);
      const action = cmd.path.slice(slash + 1);
      const spec = MENUS.get(menuPath);
      if (!spec) throw new SimTrap("no such command prefix");
      if (!spec.actions.has(action)) throw new SimTrap("no such command");
      const items = this.#items(menuPath);
      switch (action) {
        case "print":
        case "getall":
          return this.#print(items, cmd);
        case "add":
          return this.#add(menuPath, spec, items, cmd);
        case "set":
          return this.#set(menuPath, spec, items, cmd);
        case "remove":
          return this.#remove(menuPath, spec, items, cmd);
        case "enable":
        case "disable":
          return this.#setDisabled(spec, items, cmd, action === "disable");
        default:
          throw new SimTrap("no such command");
      }
    } catch (error) {
      if (error instanceof SimTrap) return trap(error.message, error.category);
      throw error;
    }
  }

  #proplist(cmd: IncomingCommand): string[] | undefined {
    const raw = cmd.attrs[".proplist"];
    return raw === undefined ? undefined : raw.split(",").filter((p) => p !== "");
  }

  #print(items: readonly SimulatorItem[], cmd: IncomingCommand): ReplySentence[] {
    const proplist = this.#proplist(cmd);
    const out: ReplySentence[] = items.filter((item) => matches(item, cmd.queries)).map((item) => ["!re", ...itemWords(item, proplist)]);
    if (out.length === 0 && this.#options.emptyReplies) out.push(["!empty"]);
    out.push(["!done"]);
    return out;
  }

  #printSingle(record: SimulatorItem, cmd: IncomingCommand): ReplySentence[] {
    return [["!re", ...itemWords(record, this.#proplist(cmd))], ["!done"]];
  }

  #monitorTraffic(cmd: IncomingCommand): ReplySentence[] {
    if (!Object.hasOwn(cmd.attrs, "once")) throw new SimTrap("simulator: monitor-traffic hanya mendukung =once=");
    const out: ReplySentence[] = [];
    for (const name of (cmd.attrs.interface ?? "").split(",")) {
      if (!this.#items("/interface").some((i) => i.name === name)) {
        throw new SimTrap("input does not match any value of interface");
      }
      const t = this.#traffic.get(name) ?? { rxBps: 0, txBps: 0, rxPps: 0, txPps: 0 };
      out.push([
        "!re",
        `=name=${name}`,
        `=rx-packets-per-second=${t.rxPps}`,
        `=rx-bits-per-second=${t.rxBps}`,
        `=tx-packets-per-second=${t.txPps}`,
        `=tx-bits-per-second=${t.txBps}`,
      ]);
    }
    out.push(["!done"]);
    return out;
  }

  #writable(spec: MenuSpec, attrs: SimulatorItem): SimulatorItem {
    const out: SimulatorItem = {};
    for (const [key, value] of Object.entries(attrs)) {
      if (key === ".id" || key === "numbers" || key === ".proplist") continue;
      if (!spec.writable.has(key)) throw new SimTrap(`unknown parameter ${key}`);
      out[key] = BOOLEAN_KEYS.has(key) ? normalizeBool(key, value) : value;
    }
    return out;
  }

  #add(menuPath: string, spec: MenuSpec, items: SimulatorItem[], cmd: IncomingCommand): ReplySentence[] {
    const changes = this.#writable(spec, cmd.attrs);
    for (const key of spec.required ?? []) {
      if (!changes[key]) throw new SimTrap(`missing value of argument ${key}`);
    }
    const item: SimulatorItem = { ".id": this.#allocateId(), ...changes };
    for (const [key, value] of Object.entries(spec.defaults ?? {})) {
      if (!Object.hasOwn(item, key)) item[key] = value;
    }
    this.#validate(menuPath, spec, items, item, undefined);
    items.push(item);
    return [["!done", `=ret=${item[".id"]}`]];
  }

  #set(menuPath: string, spec: MenuSpec, items: SimulatorItem[], cmd: IncomingCommand): ReplySentence[] {
    const targets = this.#resolve(spec, items, cmd);
    const changes = this.#writable(spec, cmd.attrs);
    for (const target of targets) this.#validate(menuPath, spec, items, { ...target, ...changes }, target);
    for (const target of targets) Object.assign(target, changes);
    return [["!done"]];
  }

  #remove(menuPath: string, spec: MenuSpec, items: SimulatorItem[], cmd: IncomingCommand): ReplySentence[] {
    const targets = this.#resolve(spec, items, cmd);
    for (const target of targets) items.splice(items.indexOf(target), 1);
    if (menuPath === "/ppp/active") for (const session of targets) this.#afterSessionRemoved(session);
    return [["!done"]];
  }

  #setDisabled(spec: MenuSpec, items: SimulatorItem[], cmd: IncomingCommand, disabled: boolean): ReplySentence[] {
    for (const target of this.#resolve(spec, items, cmd)) target.disabled = disabled ? "true" : "false";
    return [["!done"]];
  }

  /** Target lewat =.id= (daftar .id dipisah koma) atau =numbers= (.id ATAU nama, dipisah koma). */
  #resolve(spec: MenuSpec, items: SimulatorItem[], cmd: IncomingCommand): SimulatorItem[] {
    const byId = cmd.attrs[".id"];
    const ref = byId ?? cmd.attrs.numbers;
    if (ref === undefined || ref === "") throw new SimTrap("missing value of argument numbers");
    const result: SimulatorItem[] = [];
    for (const part of ref.split(",")) {
      const unique = spec.unique;
      const item =
        items.find((it) => it[".id"] === part) ??
        (byId === undefined && unique !== undefined ? items.find((it) => it[unique] === part) : undefined);
      if (!item) throw new SimTrap("no such item");
      if (!result.includes(item)) result.push(item);
    }
    return result;
  }

  #validate(menuPath: string, spec: MenuSpec, items: readonly SimulatorItem[], item: SimulatorItem, existing: SimulatorItem | undefined): void {
    const unique = spec.unique;
    if (unique !== undefined) {
      const scope = spec.uniqueScope ?? [];
      const isDuplicate = (other: SimulatorItem) =>
        other !== existing && other[unique] === item[unique] && scope.every((key) => other[key] === item[key]);
      if (items.some(isDuplicate)) throw new SimTrap(spec.duplicateMessage ?? "failure: item with the same name already exists");
    }
    if (menuPath === "/ppp/secret") {
      if (item.profile !== undefined && !this.#items("/ppp/profile").some((p) => p.name === item.profile)) {
        throw new SimTrap("input does not match any value of profile");
      }
      if (item.service !== undefined && !PPP_SERVICES.has(item.service)) {
        throw new SimTrap("input does not match any value of service");
      }
    }
  }

  #afterSessionRemoved(session: SimulatorItem): void {
    const name = session.name ?? "";
    const id = session[".id"] ?? "";
    const ifaceName = this.#sessionInterfaces.get(id) ?? `<pppoe-${name}>`;
    this.#sessionProfiles.delete(id);
    this.#sessionInterfaces.delete(id);
    const ifaces = this.#items("/interface");
    const index = ifaces.findIndex((i) => i.name === ifaceName);
    if (index >= 0) ifaces.splice(index, 1);
    this.#traffic.delete(ifaceName);
    if (this.#options.autoReconnect) {
      const secret = this.#items("/ppp/secret").find((s) => s.name === name);
      if (secret && secret.disabled !== "true") {
        this.connectSession(name, {
          ...(session.address !== undefined ? { address: session.address } : {}),
          ...(session["caller-id"] !== undefined ? { callerId: session["caller-id"] } : {}),
        });
      }
    }
  }

  #items(menuPath: string): SimulatorItem[] {
    const items = this.#menus.get(menuPath);
    if (!items) throw new Error(`Simulator: menu ${menuPath} tidak dikenal`);
    return items;
  }

  #allocateId(): string {
    return `*${(this.#nextId++).toString(16).toUpperCase()}`;
  }

  /** Sisipkan item dari kode tes (validasi sama dengan perintah add). */
  #insert(menuPath: string, values: SimulatorItem, skipValidation = false): string {
    const spec = MENUS.get(menuPath)!;
    const items = this.#items(menuPath);
    const item: SimulatorItem = { ".id": this.#allocateId(), ...values };
    try {
      if (!skipValidation) this.#validate(menuPath, spec, items, item, undefined);
    } catch (error) {
      throw new Error(`Simulator: ${error instanceof Error ? error.message : String(error)}`);
    }
    items.push(item);
    return item[".id"]!;
  }
}
