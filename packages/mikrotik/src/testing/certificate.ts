/**
 * Sertifikat X.509 self-signed (ECDSA P-256) yang dibuat SAAT TES berjalan, tanpa dependensi.
 *
 * Kunci privat sengaja tidak pernah disimpan di repo (repo publik + gitleaks); setiap pemanggilan
 * membuat pasangan kunci baru di memori. Encoder DER di bawah hanya mencakup struktur yang dibutuhkan.
 */
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";

export interface TestCertificate {
  /** Kunci privat PKCS#8 (PEM). */
  key: string;
  /** Sertifikat (PEM). */
  cert: string;
  /** Sidik jari SHA-256, format "AB:CD:...". */
  fingerprint256: string;
}

export interface TestCertificateOptions {
  commonName?: string;
  dnsNames?: string[];
  /** Hanya IPv4. Default ["127.0.0.1"]. */
  ipAddresses?: string[];
  validDays?: number;
}

function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([tag, length]), content]);
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), content]);
}

const sequence = (...items: Buffer[]) => der(0x30, Buffer.concat(items));
const setOf = (...items: Buffer[]) => der(0x31, Buffer.concat(items));
const explicit = (n: number, content: Buffer) => der(0xa0 + n, content);
const boolTrue = () => der(0x01, Buffer.from([0xff]));

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    for (let v = Math.floor(value / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

/** INTEGER positif: buang nol di depan, tambah 0x00 bila bit tertinggi 1. */
function integer(value: Buffer): Buffer {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start++;
  let bytes = value.subarray(start);
  if ((bytes[0] ?? 0) & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return der(0x02, bytes);
}

/** UTCTime (sebelum 2050) atau GeneralizedTime. */
function time(date: Date): Buffer {
  const digits = date.toISOString().slice(0, 19).replace(/[-:T]/g, "");
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`, "ascii"))
    : der(0x18, Buffer.from(`${digits}Z`, "ascii"));
}

function distinguishedName(commonName: string): Buffer {
  return sequence(setOf(sequence(oid("2.5.4.3"), der(0x0c, Buffer.from(commonName, "utf8")))));
}

function ipv4(address: string): Buffer {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new Error(`Alamat IPv4 tidak valid: ${address}`);
  }
  return Buffer.from(parts);
}

function pem(label: string, body: Buffer): string {
  const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

/** Buat sertifikat self-signed baru untuk simulator TLS (default: localhost + 127.0.0.1). */
export function createTestCertificate(options: TestCertificateOptions = {}): TestCertificate {
  const commonName = options.commonName ?? "localhost";
  const dnsNames = options.dnsNames ?? ["localhost"];
  const ipAddresses = options.ipAddresses ?? ["127.0.0.1"];
  const validDays = options.validDays ?? 7;

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecdsaWithSha256 = sequence(oid("1.2.840.10045.4.3.2"));
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const now = Date.now();

  const subjectAltName = sequence(
    ...dnsNames.map((dns) => der(0x82, Buffer.from(dns, "ascii"))),
    ...ipAddresses.map((ip) => der(0x87, ipv4(ip))),
  );
  const extensions = sequence(
    // basicConstraints (kritis): CA:TRUE, supaya sertifikat ini juga bisa dipakai sebagai `ca` di klien.
    sequence(oid("2.5.29.19"), boolTrue(), der(0x04, sequence(boolTrue()))),
    sequence(oid("2.5.29.17"), der(0x04, subjectAltName)),
  );
  const tbsCertificate = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ecdsaWithSha256,
    distinguishedName(commonName),
    sequence(time(new Date(now - 60 * 60 * 1000)), time(new Date(now + validDays * 86_400_000))),
    distinguishedName(commonName),
    publicKey.export({ type: "spki", format: "der" }),
    explicit(3, extensions),
  );
  const signature = sign("sha256", tbsCertificate, privateKey);
  const certificate = sequence(tbsCertificate, ecdsaWithSha256, der(0x03, Buffer.concat([Buffer.from([0]), signature])));

  const cert = pem("CERTIFICATE", certificate);
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { key, cert, fingerprint256: new X509Certificate(cert).fingerprint256 };
}
