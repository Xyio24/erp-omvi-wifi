/**
 * Encoding protokol RouterOS API (dokumentasi resmi MikroTik: "API", bagian Protocol).
 *
 * - Word = prefix panjang (1-5 byte) + isi. Sentence = deretan word diakhiri word kosong (byte 0x00).
 * - Prefix panjang:
 *
 *     panjang                 byte   pola byte pertama
 *     0x00 .. 0x7F            1      0xxxxxxx
 *     0x80 .. 0x3FFF          2      10xxxxxx
 *     0x4000 .. 0x1FFFFF      3      110xxxxx
 *     0x200000 .. 0xFFFFFFF   4      1110xxxx
 *     0x10000000 ..           5      11110000 + 4 byte panjang
 *
 *   Byte pertama 0xF8..0xFF adalah "control byte" (dicadangkan) dan ditolak.
 *
 * Karena setiap word membawa panjangnya sendiri, isi word (mis. nama pelanggan) tidak perlu
 * di-escape: isinya tidak mungkin "pecah" menjadi word baru. Satu-satunya cara memotong sentence
 * adalah word kosong, dan itu ditolak oleh encodeSentence.
 */
import { RouterOsArgumentError, RouterOsProtocolError } from "./errors";

/** Panjang word terbesar yang bisa dikodekan (prefix 5 byte: 0xF0 + uint32). */
export const MAX_WORD_LENGTH = 0xffffffff;

/** Batas bawaan ukuran satu word dari router: melindungi memori dari data rusak/berbahaya. */
export const DEFAULT_MAX_WORD_BYTES = 16 * 1024 * 1024;

/**
 * Encoding teks di dalam word. RouterOS menyimpan byte apa adanya; "utf8" cocok bila data
 * dibuat lewat ERP/API, "latin1" untuk router yang datanya diisi lewat Winbox dengan huruf non-ASCII.
 */
export type WordEncoding = "utf8" | "latin1";

const EMPTY = Buffer.alloc(0);
const NON_LATIN1 = /[^\u0000-ÿ]/;

export function encodeLength(length: number): Buffer {
  if (!Number.isInteger(length) || length < 0 || length > MAX_WORD_LENGTH) {
    throw new RouterOsArgumentError(`Panjang word tidak valid: ${length}`);
  }
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x4000) return Buffer.from([0x80 | (length >>> 8), length & 0xff]);
  if (length < 0x200000) return Buffer.from([0xc0 | (length >>> 16), (length >>> 8) & 0xff, length & 0xff]);
  if (length < 0x10000000) {
    return Buffer.from([0xe0 | (length >>> 24), (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]);
  }
  return Buffer.from([0xf0, length >>> 24, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]);
}

export interface DecodedLength {
  /** Panjang isi word. */
  length: number;
  /** Jumlah byte prefix (1-5). */
  size: number;
}

/**
 * Baca prefix panjang mulai dari `offset`. Mengembalikan null bila byte prefix belum lengkap
 * (data TCP bisa terpotong di tengah prefix). Control byte (0xF8..0xFF) dianggap error protokol.
 */
export function decodeLength(buf: Uint8Array, offset = 0): DecodedLength | null {
  if (offset >= buf.length) return null;
  const b0 = buf[offset]!;
  if (b0 < 0x80) return { length: b0, size: 1 };

  let size: number;
  if (b0 < 0xc0) size = 2;
  else if (b0 < 0xe0) size = 3;
  else if (b0 < 0xf0) size = 4;
  else if (b0 < 0xf8) size = 5;
  else throw new RouterOsProtocolError(`Control byte 0x${b0.toString(16)} dari router tidak didukung`);

  if (offset + size > buf.length) return null;
  const b = (i: number) => buf[offset + i]!;
  switch (size) {
    case 2:
      return { length: ((b0 & 0x3f) << 8) | b(1), size };
    case 3:
      return { length: ((b0 & 0x1f) << 16) | (b(1) << 8) | b(2), size };
    case 4:
      return { length: (b0 & 0x0f) * 0x1000000 + ((b(1) << 16) | (b(2) << 8) | b(3)), size };
    default:
      return { length: b(1) * 0x1000000 + ((b(2) << 16) | (b(3) << 8) | b(4)), size };
  }
}

export function encodeWord(word: string, encoding: WordEncoding = "utf8"): Buffer {
  if (encoding === "latin1" && NON_LATIN1.test(word)) {
    // Node memotong karakter > U+00FF menjadi byte rendahnya (mis. U+010A -> 0x0A): tolak, jangan diam-diam berubah.
    throw new RouterOsArgumentError("Teks mengandung karakter di luar Latin-1, tidak bisa dikirim dengan encoding latin1");
  }
  const content = Buffer.from(word, encoding);
  return Buffer.concat([encodeLength(content.length), content]);
}

/** Kodekan satu sentence lengkap (word-word + word kosong penutup). */
export function encodeSentence(words: readonly string[], encoding: WordEncoding = "utf8"): Buffer {
  if (words.length === 0) throw new RouterOsArgumentError("Sentence tanpa word");
  const parts: Buffer[] = [];
  for (const word of words) {
    // Word kosong = akhir sentence: bila lolos, sisa word akan terbaca sebagai perintah baru.
    if (word.length === 0) throw new RouterOsArgumentError("Word kosong tidak boleh ada di dalam sentence");
    parts.push(encodeWord(word, encoding));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

export interface SentenceDecoderOptions {
  encoding?: WordEncoding;
  /** Word lebih besar dari ini dianggap error protokol (default 16 MiB). */
  maxWordBytes?: number;
}

/**
 * Decoder streaming: terima potongan data TCP sembarang (bisa terpotong di tengah prefix,
 * di tengah word, atau di tengah karakter UTF-8) dan keluarkan sentence yang sudah lengkap.
 */
export class SentenceDecoder {
  private buffer: Buffer = EMPTY;
  private words: string[] = [];
  private readonly encoding: WordEncoding;
  private readonly maxWordBytes: number;

  constructor(options: SentenceDecoderOptions = {}) {
    this.encoding = options.encoding ?? "utf8";
    this.maxWordBytes = options.maxWordBytes ?? DEFAULT_MAX_WORD_BYTES;
  }

  /** Tambahkan potongan data; kembalikan sentence yang selesai (bisa nol, satu, atau banyak). */
  push(chunk: Uint8Array): string[][] {
    if (chunk.length === 0) return [];
    const incoming = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    this.buffer = this.buffer.length === 0 ? incoming : Buffer.concat([this.buffer, incoming]);

    const sentences: string[][] = [];
    let offset = 0;
    for (;;) {
      const prefix = decodeLength(this.buffer, offset);
      if (!prefix) break;
      if (prefix.length > this.maxWordBytes) {
        throw new RouterOsProtocolError(`Word dari router terlalu besar (${prefix.length} byte)`);
      }
      const start = offset + prefix.size;
      const end = start + prefix.length;
      if (end > this.buffer.length) break;
      offset = end;
      if (prefix.length === 0) {
        sentences.push(this.words);
        this.words = [];
      } else {
        this.words.push(this.buffer.toString(this.encoding, start, end));
      }
    }
    this.buffer = offset >= this.buffer.length ? EMPTY : this.buffer.subarray(offset);
    return sentences;
  }

  /** Masih ada sentence yang belum lengkap? */
  get hasPartial(): boolean {
    return this.buffer.length > 0 || this.words.length > 0;
  }
}

/** Balasan router yang sudah diurai. */
export interface RouterOsReply {
  /** Word pertama: "!re", "!done", "!trap", "!fatal", "!empty" (tipe baru diteruskan apa adanya). */
  type: string;
  /** Nilai ".tag" bila ada. */
  tag: string | undefined;
  /** Atribut "=nama=nilai" (dan atribut API ".nama=nilai" selain .tag). */
  attributes: Record<string, string>;
  /** Word lain tanpa awalan "=" / "." (mis. alasan pada !fatal). */
  extra: string[];
}

/** Objek tanpa prototype: kunci dari router (mis. "__proto__") tidak bisa mengganggu objek lain. */
export function emptyRecord(): Record<string, string> {
  return Object.create(null) as Record<string, string>;
}

export function parseReply(words: readonly string[]): RouterOsReply {
  const [type = "", ...rest] = words;
  const attributes = emptyRecord();
  const extra: string[] = [];
  let tag: string | undefined;
  for (const word of rest) {
    if (word.startsWith("=")) {
      const eq = word.indexOf("=", 1);
      if (eq === -1) attributes[word.slice(1)] = "";
      else attributes[word.slice(1, eq)] = word.slice(eq + 1);
    } else if (word.startsWith(".tag=")) {
      tag = word.slice(5);
    } else if (word.startsWith(".") && word.includes("=")) {
      const eq = word.indexOf("=");
      attributes[word.slice(0, eq)] = word.slice(eq + 1);
    } else {
      extra.push(word);
    }
  }
  return { type, tag, attributes, extra };
}
