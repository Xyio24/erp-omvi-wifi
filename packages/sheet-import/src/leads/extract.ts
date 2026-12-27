/**
 * Ekstraksi lead (calon pelanggan) dari export DAS INPUT PELANGGAN, tab "F. Pem Baru" (jawaban form sales/AE):
 *
 *   A Timestamp · B Closing BY · C Nama · D Alamat · E Nomor WhatsApp · F Titik koordinat · G Foto depan rumah ·
 *   H Foto KTP · I Minat paket · J Request tanggal pemasangan · K Program cashback
 *
 * Aturan:
 *   - Jawaban form selalu punya Timestamp; baris contoh ("Jangan di hapus", dst.) dan baris kosong dilewati.
 *   - Baris tanpa nama dilewati dengan peringatan (tidak ikut membuat perintah gagal).
 *   - Status awal dari data: "scheduled" bila ada Request Tanggal Pemasangan yang belum lewat (hari ini atau
 *     sesudahnya), selain itu "new". Status "converted" ditentukan saat apply, dari pelanggan hasil migrasi
 *     yang cocok (nomor telepon atau nama).
 *   - Foto rumah & KTP menjadi lampiran lead (jenis house / ktp; isi KTP hanya bisa dibuka role yang berhak).
 *
 * Fungsi ini murni (tanpa database). Pencocokan dengan pelanggan, paket & pegawai ada di apply.ts.
 */
import { compareDates, diffDays, type AttachmentKind, type LatLng, type LocalDate } from "@omvi/core";
import { customerLocation } from "../customers/extract";
import { at, type Issues } from "../issues";
import { chooseReference, type Reference } from "../reference";
import { isBlank, localDate, msisdn, text, urlList, wibInstant, yesNo } from "../values";
import { assertHeaders, cell, columnValues, type Workbook } from "../workbook";

export const SHEET_LEADS = "F. Pem Baru";
const FIRST_ROW = 2;

/** Request tanggal pemasangan lebih jauh dari ini ke depan dianggap salah ketik tahun. */
const MAX_REQUEST_AHEAD_DAYS = 366;

const HEADERS: Record<string, string> = {
  A: "Timestamp",
  B: "Closing",
  C: "Nama",
  D: "Alamat",
  E: "Nomer Whatsapp",
  F: "Titik Kordinat",
  G: "Foto Depan",
  H: "Foto KTP",
  I: "Minat",
  J: "Request Tanggal",
  K: "Apakah customer ikut program cashback",
};

export type PlannedLeadStatus = "new" | "scheduled";

export interface PlannedLeadPhoto {
  kind: Extract<AttachmentKind, "house" | "ktp">;
  url: string;
}

export interface PlannedLead {
  /** Alamat sel Timestamp (kunci baris di laporan). */
  at: string;
  row: number;
  submittedAt: Date;
  closingByLabel: string | null;
  name: string;
  phone: string | null;
  address: string | null;
  location: LatLng | null;
  locationRaw: string | null;
  /** Isi kolom minat paket apa adanya (dicocokkan ke tabel paket oleh apply). */
  packageText: string | null;
  requestedInstallDate: LocalDate | null;
  cashbackInfo: string | null;
  status: PlannedLeadStatus;
  photos: PlannedLeadPhoto[];
}

export interface LeadPlan {
  leads: PlannedLead[];
  /** Baris berisi jawaban form (punya Timestamp), termasuk yang dilewati. */
  answerRows: number;
  skippedRows: number;
  reference: Reference;
  today: LocalDate;
  file: string;
}

export interface LeadExtractOptions {
  today: LocalDate;
  /** Titik referensi Plus Code pendek (mis. dari VITE_MAP_CENTER). */
  reference?: LatLng | null;
  /** Nama sumber titik referensi di laporan (bawaan "VITE_MAP_CENTER"). */
  referenceLabel?: string;
}

export function extractLeads(das: Workbook, issues: Issues, options: LeadExtractOptions): LeadPlan {
  const rows = das.sheets.get(SHEET_LEADS);
  if (!rows) throw new Error(`Tab "${SHEET_LEADS}" tidak ada di ${das.file}`);
  assertHeaders(rows, 1, HEADERS, SHEET_LEADS);

  const reference = chooseReference(options.reference ?? null, columnValues(rows.slice(FIRST_ROW - 1), ["F"]), options.referenceLabel);
  const leads: PlannedLead[] = [];
  const seen = new Map<string, string>();
  let answerRows = 0;
  let skippedRows = 0;

  for (let i = FIRST_ROW - 1; i < rows.length; i++) {
    const row = rows[i]!;
    const r = i + 1;
    const where = (col: string) => at(SHEET_LEADS, col, r);
    // Jawaban form selalu punya Timestamp; baris contoh/catatan di bawah header dilewati
    const submittedAt = wibInstant(cell(row, "A"));
    if (!submittedAt) continue;
    answerRows++;

    const name = text(cell(row, "C"));
    if (!name) {
      issues.warn(where("C"), "Nama pelanggan kosong; baris tidak diimpor");
      skippedRows++;
      continue;
    }
    const ref = where("A");

    const phoneCell = msisdn(cell(row, "E"));
    if (phoneCell.invalid) issues.warn(where("E"), "Nomor WhatsApp tidak valid; dikosongkan");
    else if (!phoneCell.value) issues.warn(where("E"), "Nomor WhatsApp kosong");
    const phone = phoneCell.value;

    const key = `${submittedAt.toISOString()}|${name.toLowerCase()}|${phone ?? ""}`;
    const dup = seen.get(key);
    if (dup) {
      issues.warn(ref, `Baris ini sama persis dengan ${dup} (timestamp, nama, nomor); tidak diimpor dua kali`);
      skippedRows++;
      continue;
    }
    seen.set(key, ref);

    const { location, locationRaw } = customerLocation(cell(row, "F"), { issues, reference: reference.point }, where("F"), ref, "calon pelanggan");

    // Tanggal request pemasangan
    const requestCell = cell(row, "J");
    let requestedInstallDate = localDate(requestCell);
    if (!isBlank(requestCell) && !requestedInstallDate) {
      issues.warn(where("J"), "Request tanggal pemasangan tidak terbaca; dikosongkan");
    }
    const submittedOn = new Date(submittedAt.getTime() + 7 * 3600_000).toISOString().slice(0, 10); // tanggal WIB
    if (requestedInstallDate && diffDays(options.today, requestedInstallDate) > MAX_REQUEST_AHEAD_DAYS) {
      issues.warn(where("J"), `Request tanggal pemasangan ${requestedInstallDate} terlalu jauh ke depan (salah ketik tahun?); dikosongkan`);
      requestedInstallDate = null;
    } else if (requestedInstallDate && compareDates(requestedInstallDate, submittedOn) < 0) {
      issues.warn(where("J"), `Request tanggal pemasangan ${requestedInstallDate} lebih awal dari tanggal pengisian form ${submittedOn}`);
    }

    // Program cashback: jawaban "Tidak" atau kosong berarti tidak ikut
    const cashbackAnswer = text(cell(row, "K"));
    const cashbackInfo = cashbackAnswer && yesNo(cashbackAnswer) !== false ? cashbackAnswer : null;

    const photos: PlannedLeadPhoto[] = [];
    for (const [col, kind, label] of [
      ["G", "house", "Foto depan rumah"],
      ["H", "ktp", "Foto KTP"],
    ] as const) {
      const list = urlList(cell(row, col));
      for (const u of list.urls) photos.push({ kind, url: u });
      if (list.invalid) issues.warn(where(col), `${label} bukan tautan yang valid (${list.invalid} bagian); tidak dimigrasi`);
    }

    const status: PlannedLeadStatus = requestedInstallDate && compareDates(requestedInstallDate, options.today) >= 0 ? "scheduled" : "new";
    leads.push({
      at: ref,
      row: r,
      submittedAt,
      closingByLabel: text(cell(row, "B")),
      name,
      phone,
      address: text(cell(row, "D")),
      location,
      locationRaw,
      packageText: text(cell(row, "I")),
      requestedInstallDate,
      cashbackInfo,
      status,
      photos,
    });
  }
  return { leads, answerRows, skippedRows, reference, today: options.today, file: das.file };
}
