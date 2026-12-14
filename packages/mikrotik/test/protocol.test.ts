import { describe, expect, it } from "vitest";
import {
  buildCommandWords,
  decodeLength,
  encodeLength,
  encodeSentence,
  encodeWord,
  formatCommand,
  isReadOnlyCommand,
  parseDuration,
  parseReply,
  redactCommand,
  RouterOsArgumentError,
  RouterOsProtocolError,
  SentenceDecoder,
  type RouterOsCommand,
} from "../src";

/** Vektor dihitung manual dari tabel encoding di dokumentasi RouterOS API. */
const BOUNDARIES: Array<[number, number[]]> = [
  [0, [0x00]],
  [1, [0x01]],
  [0x7f, [0x7f]],
  [0x80, [0x80, 0x80]],
  [0x81, [0x80, 0x81]],
  [0x3fff, [0xbf, 0xff]],
  [0x4000, [0xc0, 0x40, 0x00]],
  [0x1fffff, [0xdf, 0xff, 0xff]],
  [0x200000, [0xe0, 0x20, 0x00, 0x00]],
  [0xfffffff, [0xef, 0xff, 0xff, 0xff]],
  [0x10000000, [0xf0, 0x10, 0x00, 0x00, 0x00]],
  [0xffffffff, [0xf0, 0xff, 0xff, 0xff, 0xff]],
];

describe("encoding panjang word", () => {
  it.each(BOUNDARIES)("panjang 0x%s dikodekan tepat", (length, bytes) => {
    expect([...encodeLength(length)]).toEqual(bytes);
  });

  it.each(BOUNDARIES)("panjang 0x%s didekode kembali (round trip)", (length, bytes) => {
    expect(decodeLength(Uint8Array.from(bytes))).toEqual({ length, size: bytes.length });
  });

  it("round trip di sekitar setiap batas (batas - 1, batas, batas + 1)", () => {
    for (const edge of [0x80, 0x4000, 0x200000, 0x10000000]) {
      for (const length of [edge - 1, edge, edge + 1]) {
        const encoded = encodeLength(length);
        expect(decodeLength(encoded)).toEqual({ length, size: encoded.length });
      }
    }
  });

  it("jumlah byte prefix naik tepat di batas", () => {
    expect(encodeLength(0x7f)).toHaveLength(1);
    expect(encodeLength(0x80)).toHaveLength(2);
    expect(encodeLength(0x3fff)).toHaveLength(2);
    expect(encodeLength(0x4000)).toHaveLength(3);
    expect(encodeLength(0x1fffff)).toHaveLength(3);
    expect(encodeLength(0x200000)).toHaveLength(4);
    expect(encodeLength(0xfffffff)).toHaveLength(4);
    expect(encodeLength(0x10000000)).toHaveLength(5);
  });

  it("prefix yang belum lengkap -> null (tunggu data berikutnya)", () => {
    for (const [, bytes] of BOUNDARIES) {
      for (let cut = 0; cut < bytes.length; cut++) {
        expect(decodeLength(Uint8Array.from(bytes.slice(0, cut)))).toBeNull();
      }
    }
  });

  it("membaca dari offset", () => {
    expect(decodeLength(Uint8Array.from([0xaa, 0xc0, 0x40, 0x00]), 1)).toEqual({ length: 0x4000, size: 3 });
  });

  it("control byte 0xF8..0xFF ditolak", () => {
    for (let b = 0xf8; b <= 0xff; b++) {
      expect(() => decodeLength(Uint8Array.from([b, 0, 0, 0, 0]))).toThrow(RouterOsProtocolError);
    }
  });

  it("panjang negatif, pecahan, atau > 0xFFFFFFFF ditolak", () => {
    for (const bad of [-1, 1.5, 0x100000000, Number.NaN]) {
      expect(() => encodeLength(bad)).toThrow(RouterOsArgumentError);
    }
  });
});

describe("sentence & decoder streaming", () => {
  const words = ["/ppp/secret/print", "=.proplist=.id,name", "?name=Pelanggan Contoh ü", ".tag=7"];
  const sentence = encodeSentence(words);

  it("sentence diakhiri word kosong", () => {
    expect(sentence[sentence.length - 1]).toBe(0);
    expect(new SentenceDecoder().push(sentence)).toEqual([words]);
  });

  it("terpotong di SETIAP posisi byte (dua potongan)", () => {
    for (let cut = 0; cut <= sentence.length; cut++) {
      const decoder = new SentenceDecoder();
      const first = decoder.push(sentence.subarray(0, cut));
      const second = decoder.push(sentence.subarray(cut));
      expect([...first, ...second]).toEqual([words]);
      expect(decoder.hasPartial).toBe(false);
    }
  });

  it("dikirim per byte", () => {
    const decoder = new SentenceDecoder();
    const out: string[][] = [];
    for (const byte of sentence) out.push(...decoder.push(Uint8Array.of(byte)));
    expect(out).toEqual([words]);
  });

  it("word panjang (prefix 2 & 3 byte) terpotong di dalam prefix dan isi", () => {
    const long = [`=comment=${"a".repeat(0x80)}`, `=comment=${"b".repeat(0x4000)}`];
    const bytes = Buffer.concat([encodeSentence(["!re", long[0]!]), encodeSentence(["!re", long[1]!]), encodeSentence(["!done"])]);
    for (const cut of [1, 2, 3, 0x80, 0x90, 0x91, 0x92, 0x93, bytes.length - 1]) {
      const decoder = new SentenceDecoder();
      const out = [...decoder.push(bytes.subarray(0, cut)), ...decoder.push(bytes.subarray(cut))];
      expect(out).toEqual([["!re", long[0]], ["!re", long[1]], ["!done"]]);
    }
  });

  it("banyak sentence dalam satu potongan + sisa setengah", () => {
    const a = encodeSentence(["!re", "=name=satu"]);
    const b = encodeSentence(["!done"]);
    const decoder = new SentenceDecoder();
    expect(decoder.push(Buffer.concat([a, b, a.subarray(0, 4)]))).toEqual([["!re", "=name=satu"], ["!done"]]);
    expect(decoder.hasPartial).toBe(true);
    expect(decoder.push(a.subarray(4))).toEqual([["!re", "=name=satu"]]);
  });

  it("karakter UTF-8 multi-byte yang terpotong tetap utuh", () => {
    const bytes = encodeSentence(["=comment=Café ☕"]);
    const decoder = new SentenceDecoder();
    const splitInsideChar = bytes.indexOf(0xe2) + 1; // di tengah byte "☕"
    expect([...decoder.push(bytes.subarray(0, splitInsideChar)), ...decoder.push(bytes.subarray(splitInsideChar))]).toEqual([
      ["=comment=Café ☕"],
    ]);
  });

  it("word raksasa ditolak dari prefix-nya saja, sebelum datanya ditampung", () => {
    const decoder = new SentenceDecoder({ maxWordBytes: 1024 });
    expect(() => decoder.push(encodeLength(0x10000000))).toThrow(RouterOsProtocolError);
    expect(() => new SentenceDecoder({ maxWordBytes: 1024 }).push(encodeLength(1025))).toThrow(RouterOsProtocolError);
  });

  it("word kosong di tengah sentence ditolak (akan memotong sentence)", () => {
    expect(() => encodeSentence(["/ppp/secret/print", "", "/ppp/secret/remove"])).toThrow(RouterOsArgumentError);
    expect(() => encodeSentence([])).toThrow(RouterOsArgumentError);
  });

  it("latin1: karakter di luar Latin-1 ditolak, bukan diubah diam-diam", () => {
    expect([...encodeWord("é", "latin1")]).toEqual([1, 0xe9]);
    // U+010A akan menjadi byte 0x0A (baris baru) bila dibiarkan
    expect(() => encodeWord("PLGĊ", "latin1")).toThrow(RouterOsArgumentError);
  });
});

describe("parseReply", () => {
  it("atribut, .tag, dan nilai berisi '='", () => {
    expect(parseReply(["!re", "=.id=*1", "=comment=a=b=c", "=empty=", ".tag=5"])).toEqual({
      type: "!re",
      tag: "5",
      attributes: { ".id": "*1", comment: "a=b=c", empty: "" },
      extra: [],
    });
  });

  it("!fatal membawa alasan sebagai word biasa", () => {
    const reply = parseReply(["!fatal", "session terminated on request"]);
    expect(reply.type).toBe("!fatal");
    expect(reply.extra).toEqual(["session terminated on request"]);
  });

  it("kunci '__proto__' dari router tidak mengubah prototype", () => {
    const reply = parseReply(["!re", "=__proto__=x", "=constructor=y"]);
    expect(reply.attributes.__proto__).toBe("x");
    expect(Object.getPrototypeOf(reply.attributes)).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("buildCommandWords: tidak ada word yang bisa disisipkan", () => {
  it("menyusun atribut, proplist, dan filter", () => {
    expect(
      buildCommandWords({
        command: "/ppp/secret/print",
        attrs: { ".id": "*1" },
        proplist: [".id", "name"],
        where: { name: "PLG-001" },
      }),
    ).toEqual(["/ppp/secret/print", "=.id=*1", "=.proplist=.id,name", "?name=PLG-001"]);
  });

  it("nilai berisi '=', '?', spasi, atau koma tetap SATU word", () => {
    const value = "x =disabled=yes ?name=PLG-002,PLG-003";
    const words = buildCommandWords({ command: "/ppp/secret/print", where: { name: value } });
    expect(words).toEqual(["/ppp/secret/print", `?name=${value}`]);
    const decoded = new SentenceDecoder().push(encodeSentence(words));
    expect(decoded).toEqual([words]);
  });

  it("karakter kontrol (NUL, baris baru) di nilai ditolak", () => {
    for (const bad of ["PLG\u0000", "PLG\n?name=admin", "PLG\r", "\u007f"]) {
      expect(() => buildCommandWords({ command: "/ppp/secret/print", where: { name: bad } })).toThrow(RouterOsArgumentError);
      expect(() => buildCommandWords({ command: "/ppp/secret/set", attrs: { comment: bad } })).toThrow(RouterOsArgumentError);
    }
  });

  it("nama atribut/filter/path yang tidak valid ditolak", () => {
    const bad: RouterOsCommand[] = [
      { command: "ppp/secret/print" },
      { command: "/ppp/secret/print /quit" },
      { command: "/PPP/secret" },
      { command: "/ppp/secret/set", attrs: { "na=me": "x" } },
      { command: "/ppp/secret/set", attrs: { ".tag": "1" } },
      { command: "/ppp/secret/print", where: { "#|": "x" } },
      { command: "/ppp/secret/print", proplist: ["name,password"] },
    ];
    for (const cmd of bad) expect(() => buildCommandWords(cmd)).toThrow(RouterOsArgumentError);
  });

  it("nilai non-string ditolak", () => {
    expect(() => buildCommandWords({ command: "/ppp/secret/set", attrs: { disabled: true as unknown as string } })).toThrow(
      RouterOsArgumentError,
    );
  });
});

describe("format, redaksi & klasifikasi perintah", () => {
  it("password disamarkan di rekaman & pratinjau", () => {
    const cmd = { command: "/ppp/secret/add", attrs: { name: "PLG-001", password: "sandi-pelanggan", comment: "Pelanggan Contoh" } };
    expect(redactCommand(cmd).attrs).toEqual({ name: "PLG-001", password: "***", comment: "Pelanggan Contoh" });
    const text = formatCommand(cmd);
    expect(text).toBe('/ppp/secret/add =name=PLG-001 =password=*** =comment="Pelanggan Contoh"');
    expect(text).not.toContain("sandi-pelanggan");
  });

  it("hanya baca sekali jalan yang dianggap read", () => {
    expect(isReadOnlyCommand({ command: "/ppp/secret/print" })).toBe(true);
    expect(isReadOnlyCommand({ command: "/ppp/secret/getall" })).toBe(true);
    expect(isReadOnlyCommand({ command: "/interface/monitor-traffic", attrs: { interface: "ether1", once: "" } })).toBe(true);
    expect(isReadOnlyCommand({ command: "/ppp/secret/print", attrs: { file: "bocor" } })).toBe(false);
    expect(isReadOnlyCommand({ command: "/ppp/active/print", attrs: { "follow-only": "" } })).toBe(false);
    expect(isReadOnlyCommand({ command: "/interface/monitor-traffic", attrs: { interface: "ether1" } })).toBe(false);
    expect(isReadOnlyCommand({ command: "/ppp/secret/set" })).toBe(false);
    expect(isReadOnlyCommand({ command: "/system/reboot" })).toBe(false);
  });
});

describe("parseDuration", () => {
  it.each([
    ["1w2d3h4m5s", 604_800 + 2 * 86_400 + 3 * 3_600 + 4 * 60 + 5],
    ["45s", 45],
    ["0s", 0],
    ["4m5s300ms", 245.3],
    ["1d", 86_400],
    ["1w2d03:04:05", 604_800 + 2 * 86_400 + 3 * 3_600 + 4 * 60 + 5],
    ["03:04:05", 3 * 3_600 + 4 * 60 + 5],
  ])("%s -> %s detik", (text, seconds) => {
    expect(parseDuration(text)).toBeCloseTo(seconds, 6);
  });

  it("format tidak dikenal -> null", () => {
    for (const bad of [undefined, "", "abc", "5x", "1h junk"]) expect(parseDuration(bad)).toBeNull();
  });
});
