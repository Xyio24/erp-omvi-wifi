/**
 * Negosiasi telnet minimal (RFC 854/855) untuk sesi CLI OLT:
 * - WILL ECHO & WILL SUPPRESS-GO-AHEAD dari server diterima (balas DO); opsi lain ditolak (DONT).
 * - DO dari server ditolak (WONT), kecuali SUPPRESS-GO-AHEAD (WILL).
 * - Subnegosiasi (IAC SB ... IAC SE) dibuang; IAC IAC = byte data 0xFF; perintah lain diabaikan.
 * - Balasan untuk pasangan perintah/opsi yang sama dibatasi supaya tidak terjadi loop negosiasi.
 * State disimpan antar-chunk, jadi urutan IAC yang terpotong di batas paket TCP tetap benar.
 */

export const IAC = 255;
export const DONT = 254;
export const DO = 253;
export const WONT = 252;
export const WILL = 251;
export const SB = 250;
export const SE = 240;

export const OPT_ECHO = 1;
export const OPT_SGA = 3;

const MAX_REPLIES_PER_OPTION = 3;

type ParserState = "data" | "iac" | "option" | "sb" | "sb-iac";

export interface TelnetFeedResult {
  /** Byte data aplikasi (tanpa negosiasi). */
  data: Uint8Array;
  /** Balasan negosiasi yang harus dikirim balik ke server (bisa kosong). */
  replies: Uint8Array;
}

export interface TelnetPolicy {
  /** Opsi yang boleh diaktifkan server (WILL -> DO). */
  remote: readonly number[];
  /** Opsi yang mau kita aktifkan saat diminta (DO -> WILL). */
  local: readonly number[];
}

export class TelnetNegotiator {
  private state: ParserState = "data";
  private verb = 0;
  private readonly remoteOn = new Set<number>();
  private readonly localOn = new Set<number>();
  private readonly replyCount = new Map<number, number>();

  constructor(private readonly policy: TelnetPolicy = { remote: [OPT_ECHO, OPT_SGA], local: [OPT_SGA] }) {}

  feed(chunk: Uint8Array): TelnetFeedResult {
    const data: number[] = [];
    const replies: number[] = [];
    for (const byte of chunk) {
      switch (this.state) {
        case "data":
          if (byte === IAC) this.state = "iac";
          else data.push(byte);
          break;
        case "iac":
          if (byte === IAC) {
            data.push(IAC);
            this.state = "data";
          } else if (byte === WILL || byte === WONT || byte === DO || byte === DONT) {
            this.verb = byte;
            this.state = "option";
          } else if (byte === SB) {
            this.state = "sb";
          } else {
            this.state = "data"; // NOP, GA, DM, AYT, dst.
          }
          break;
        case "option":
          this.negotiate(this.verb, byte, replies);
          this.state = "data";
          break;
        case "sb":
          if (byte === IAC) this.state = "sb-iac";
          break;
        case "sb-iac":
          this.state = byte === SE ? "data" : "sb";
          break;
      }
    }
    return { data: Uint8Array.from(data), replies: Uint8Array.from(replies) };
  }

  private negotiate(verb: number, opt: number, out: number[]): void {
    const reply = (v: number) => {
      const key = v * 256 + opt;
      const n = this.replyCount.get(key) ?? 0;
      if (n >= MAX_REPLIES_PER_OPTION) return;
      this.replyCount.set(key, n + 1);
      out.push(IAC, v, opt);
    };
    switch (verb) {
      case WILL:
        if (!this.policy.remote.includes(opt)) reply(DONT);
        else if (!this.remoteOn.has(opt)) {
          this.remoteOn.add(opt);
          reply(DO);
        }
        break;
      case WONT:
        if (this.remoteOn.delete(opt)) reply(DONT);
        break;
      case DO:
        if (!this.policy.local.includes(opt)) reply(WONT);
        else if (!this.localOn.has(opt)) {
          this.localOn.add(opt);
          reply(WILL);
        }
        break;
      case DONT:
        if (this.localOn.delete(opt)) reply(WONT);
        break;
    }
  }
}

/** Teks -> byte untuk dikirim lewat telnet (byte 0xFF digandakan menjadi IAC IAC). */
export function encodeTelnetText(text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.includes(IAC)) return bytes;
  const out: number[] = [];
  for (const b of bytes) {
    out.push(b);
    if (b === IAC) out.push(IAC);
  }
  return Uint8Array.from(out);
}
