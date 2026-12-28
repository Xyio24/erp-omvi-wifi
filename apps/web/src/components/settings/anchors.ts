/**
 * Bagian halaman Pengaturan (Q3b, disetujui owner 18 Des 2026) dan jangkar tautan langsung. Modul murni (diuji):
 * dipakai halaman Pengaturan dan Kesiapan Go-Live (tautan "Pengaturan > ..." langsung ke blok yang dimaksud).
 */
import { waGroupBlockKey } from "./wa-group-form";

export const SETTINGS_SECTIONS = [
  { id: "perusahaan", title: "Perusahaan & merek", description: "Nama, kontak, alamat, logo, dan format ID pelanggan." },
  { id: "tagihan", title: "Tagihan & isolir", description: "Siklus tagihan, cara isolir, reminder jatuh tempo, dan job harian penagihan." },
  { id: "paket", title: "Paket layanan", description: "Paket internet yang bisa dipilih untuk pelanggan dan profilnya di MikroTik." },
  {
    id: "jaringan",
    title: "Jaringan & pengaman",
    description: "Router, OLT, pemantauan NOC, password PPPoE, pekerjaan lapangan, dan saklar yang menentukan apakah perangkat diubah sungguhan.",
  },
  { id: "whatsapp", title: "WhatsApp", description: "Pengiriman pesan lewat WAHA, kotak masuk, dan batas waktu tiket pelanggan." },
  { id: "pembayaran", title: "Pembayaran", description: "Cara bayar di halaman publik, pembayaran online, serta fee dan cashback." },
  { id: "inventaris", title: "Inventaris", description: "Batas persetujuan RAB oleh admin." },
  { id: "portal", title: "Portal", description: "Halaman /portal untuk pelanggan." },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export const sectionDomId = (id: SettingsSectionId) => `bagian-${id}`;
/** Id DOM satu blok pengaturan (kunci = kunci setting di API, mis. "isolation", atau nama blok khusus). */
export const blockDomId = (key: string) => `blok-${key.replace(/[^a-z0-9_-]/gi, "-")}`;

/** Zona saklar live (dry-run MikroTik, dry-run OLT, tulis ACS). */
export const DANGER_ZONE_ID = blockDomId("zona-live");

/**
 * Label tautan Kesiapan Go-Live ("Pengaturan > Isolir") ke id DOM blok di halaman Pengaturan. Bagian setelah
 * "Pengaturan > " dicocokkan; label yang tidak dikenal jatuh ke bagian berdasarkan kata kunci, atau undefined
 * (tautan tetap ke /settings tanpa jangkar).
 */
const LABEL_TO_ANCHOR: Readonly<Record<string, string>> = {
  perusahaan: blockDomId("company"),
  "cara pembayaran (halaman publik)": blockDomId("payment_instructions"),
  "fee & cashback": blockDomId("commissions"),
  "mikrotik (aksi jaringan)": DANGER_ZONE_ID,
  isolir: blockDomId("isolation"),
  "password pppoe": blockDomId("pppoe"),
  "poller noc": blockDomId("noc"),
  "whatsapp (waha)": blockDomId("whatsapp"),
  "grup whatsapp noc": blockDomId(waGroupBlockKey("noc_group")),
  "grup whatsapp teknisi": blockDomId(waGroupBlockKey("technician_group")),
  "portal pelanggan": sectionDomId("portal"),
};

export function settingsAnchorFor(label: string): string | undefined {
  const m = /^Pengaturan\s*>\s*(.+)$/i.exec(label.trim());
  if (!m) return undefined;
  return LABEL_TO_ANCHOR[m[1]!.trim().toLowerCase()];
}
