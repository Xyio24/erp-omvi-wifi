/**
 * Penautan baris buku kas (uang masuk "payment") ke pembayaran hasil migrasi LOG Payment.
 * Fungsi murni: baris & pembayaran diberikan pemanggil, hasilnya peta alamat sel -> tautan.
 *
 * Syarat tautan: pelanggan termasuk kandidat baris, nominal sama persis, akun kas sama, dan tanggal
 * buku kas = tanggal bayar atau tanggal bukti transfer. Di sheet lama tanggal buku kas sering selisih
 * 1–4 hari dengan tanggal kasir, jadi baris yang belum tertaut dicocokkan lagi dengan toleransi
 * DATE_TOLERANCE_DAYS: pasangan dengan selisih terkecil dipilih lebih dulu (pembayaran bulanan berjarak
 * ~30 hari, jadi bulan sebelah tidak ikut terambil). Satu pembayaran hanya untuk satu baris.
 *
 * Kandidat pelanggan boleh lebih dari satu (nama ambigu/lemah): tautan dibuat hanya bila pembayaran
 * terdekat milik tepat satu pelanggan, sehingga pembayaran sekaligus memastikan pelanggannya.
 */
import { diffDays, type LocalDate } from "@omvi/core";

/** Selisih hari maksimum antara tanggal buku kas dan tanggal bayar / bukti transfer. */
export const DATE_TOLERANCE_DAYS = 7;

export interface LinkRow {
  /** Alamat sel (kunci hasil). */
  at: string;
  date: LocalDate;
  amount: number;
  accountName: string;
  /** ID pelanggan kandidat (hasil pencocokan nama/kode). */
  customerIds: readonly string[];
}

export interface LinkPayment {
  id: string;
  code: string;
  customerId: string;
  amount: number;
  paidOn: LocalDate;
  proofDate: LocalDate | null;
  /** Nama akun kas pembayaran (null bila metode tidak dikenali). */
  accountName: string | null;
}

export type LinkOutcome =
  /** dateOffset = tanggal bayar − tanggal buku kas (hari); 0 bila persis. */
  | { kind: "linked"; payment: LinkPayment; dateOffset: number }
  /** Ada pembayaran dengan tanggal & nominal sama tetapi akunnya berbeda: tidak ditautkan, perlu ditinjau. */
  | { kind: "account_mismatch"; payment: LinkPayment }
  /** Pembayaran yang cocok milik lebih dari satu kandidat pelanggan. */
  | { kind: "ambiguous"; payments: LinkPayment[] }
  | { kind: "none" };

const sameAccount = (p: LinkPayment, name: string) => (p.accountName ?? "").toLowerCase() === name.toLowerCase();

/** Selisih hari terkecil antara tanggal baris dan tanggal bayar / bukti transfer (bertanda: positif = bayar setelah buku kas). */
function offset(p: LinkPayment, date: LocalDate): number {
  const a = diffDays(date, p.paidOn);
  if (!p.proofDate) return a;
  const b = diffDays(date, p.proofDate);
  return Math.abs(b) < Math.abs(a) ? b : a;
}

/**
 * Tautkan baris ke pembayaran. `used` berisi ID pembayaran yang sudah tertaut ke baris lain
 * (mis. dari migrasi sebelumnya) dan ikut diperbarui.
 */
export function linkPayments(
  rows: readonly LinkRow[],
  payments: readonly LinkPayment[],
  used: Set<string> = new Set(),
  toleranceDays = DATE_TOLERANCE_DAYS,
): Map<string, LinkOutcome> {
  const out = new Map<string, LinkOutcome>();
  const ordered = [...payments].sort((a, b) => (a.paidOn < b.paidOn ? -1 : a.paidOn > b.paidOn ? 1 : a.code < b.code ? -1 : 1));
  const candidatesOf = (row: LinkRow) => {
    const ids = new Set(row.customerIds);
    return ordered.filter((p) => !used.has(p.id) && ids.has(p.customerId) && p.amount === row.amount);
  };

  // ----- Tahap 1: tanggal persis -----
  for (const row of rows) {
    const pool = candidatesOf(row).filter((p) => offset(p, row.date) === 0);
    if (!pool.length) continue;
    const matching = pool.filter((p) => sameAccount(p, row.accountName));
    if (!matching.length) {
      out.set(row.at, { kind: "account_mismatch", payment: pool[0]! });
      continue;
    }
    if (new Set(matching.map((p) => p.customerId)).size > 1) {
      out.set(row.at, { kind: "ambiguous", payments: matching });
      continue;
    }
    // Tanggal bayar persis lebih diutamakan daripada tanggal bukti transfer
    const chosen = matching.find((p) => p.paidOn === row.date) ?? matching[0]!;
    used.add(chosen.id);
    out.set(row.at, { kind: "linked", payment: chosen, dateOffset: 0 });
  }

  // ----- Tahap 2: toleransi tanggal, selisih terkecil lebih dulu -----
  const open = rows.filter((r) => !out.has(r.at));
  const pairs: { row: LinkRow; payment: LinkPayment; distance: number; order: number }[] = [];
  open.forEach((row, order) => {
    for (const p of candidatesOf(row)) {
      const d = Math.abs(offset(p, row.date));
      if (d <= toleranceDays && sameAccount(p, row.accountName)) pairs.push({ row, payment: p, distance: d, order });
    }
  });
  pairs.sort((a, b) => a.distance - b.distance || a.order - b.order);
  for (const pair of pairs) {
    if (out.has(pair.row.at) || used.has(pair.payment.id)) continue;
    // Pembayaran lain (pelanggan berbeda) dengan selisih yang sama dekat: ambigu
    const rivals = pairs.filter(
      (q) => q.row === pair.row && q.distance === pair.distance && q.payment.customerId !== pair.payment.customerId && !used.has(q.payment.id),
    );
    if (rivals.length) {
      out.set(pair.row.at, { kind: "ambiguous", payments: [pair.payment, ...rivals.map((q) => q.payment)] });
      continue;
    }
    used.add(pair.payment.id);
    out.set(pair.row.at, { kind: "linked", payment: pair.payment, dateOffset: offset(pair.payment, pair.row.date) });
  }

  for (const row of rows) if (!out.has(row.at)) out.set(row.at, { kind: "none" });
  return out;
}
