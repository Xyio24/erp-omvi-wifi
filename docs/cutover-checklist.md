# Checklist hari cutover OMVI ERP (cetak 1 halaman)

Tanggal go-live: ____ / ____ / ________   Pelaksana teknis: ______________   Pemilik: ______________   Rincian: [cutover.md](cutover.md)
**Jangan** menulis kata sandi/kunci di lembar ini. **Jangan lanjut** bila satu langkah gagal: laporkan ke pemilik. **[OK]** = persetujuan tertulis pemilik (paraf).

## A. Sebelum (H-1)

- [ ] Prasyarat [cutover.md bagian 2](cutover.md#2-prasyarat-sebelum-go-live) lengkap; halaman **Kesiapan Go-Live**: tidak ada "Belum" selain mode live router/OLT   ____
- [ ] UAT semua peran selesai; kegagalan punya solusi   ____
- [ ] Sheet dibekukan (hanya-baca) pukul ______; nota darurat disiapkan untuk transaksi sesudahnya
- [ ] Export akhir diunduh ke `data/sheets/` (di mesin yang membuka Impor Data, atau mesin pelaksana CLI); sidik jari dicatat; salinan arsip di NAS
- [ ] Jalur migrasi dipilih: [ ] web (Sistem > Impor Data)   [ ] CLI ([cutover.md bagian 7.2](cutover.md#72-lewat-cli-menyambungkan-ke-database-produksi))
- [ ] Backup penuh sukses (**Status Server**: kartu **Backup malam ke NAS** berstatus **Berhasil**), uji restore sukses (kartu **Uji restore mingguan** berstatus **Berhasil**); ID snapshot: ____________
- [ ] NAS belum aktif: cadangan manual `pg_dump` dibuat dan disimpan di luar server ([cutover.md bagian 7.1](cutover.md#71-lewat-web-menu-impor-data)); dibuat oleh ______________ pukul ______
- [ ] Pesan teknisi/kasir sudah dikirim; pemilik, pelaksana, NOC siaga

## B. Migrasi (H0 pagi): dry-run -> baca laporan -> [OK] -> `--apply`

| # | Perintah | Dry-run bersih | [OK] | Apply | Angka cocok sheet |
|---|---|---|---|---|---|
| 1 | `topology` | [ ] | ____ | [ ] | [ ] |
| 2 | `customers` | [ ] | ____ | [ ] | [ ] |
| 3 | `leads` | [ ] | ____ | [ ] | [ ] |
| 4 | `work-orders` | [ ] | ____ | [ ] | [ ] |
| 5 | `payments` | [ ] | ____ | [ ] | [ ] |
| 6 | `cash` | [ ] | ____ | [ ] | [ ] |
| 7 | `stock` | [ ] | ____ | [ ] | [ ] |

Perintah (CLI): `corepack pnpm migrate:sheets <nama>` lalu `... <nama> --apply`. Variabel rahasia hanya di sesi terminal, lalu `unset`.
Lewat web: **Sistem > Impor Data**, tombol **Simulasikan <nama>** lalu **Simpan** (owner membuka kunci penyimpanan dulu; langkah 5 sampai 7 meminta frasa dan catatan cadangan).
**Password PPPoE bersama** di Pengaturan diisi SEBELUM langkah 2 bila lewat web (lewat CLI: sesudahnya). Selesai: **Hapus semua berkas** dan tutup kunci penyimpanan.

## C. Verifikasi

- [ ] `corepack pnpm migrate:sheets compare --strict` (atau **Bandingkan dengan database** di Impor Data): selisih pembayaran 0, kas 0, status pelanggan sesuai, stok/ONT sesuai fisik
- [ ] 5 pelanggan acak cocok dengan sheet dan lapangan (nama, paket, jatuh tempo, ODP/port, SN ONT)
- [ ] Saldo kas ERP = uang/rekening nyata: Tunai Rp ________  Bank Rp ________
- [ ] Kesiapan Go-Live: item "Migrasi data spreadsheet" semua Siap   [OK] ____

## D. Mode live (satu per satu; tulis jam; hanya owner/super admin)

| Langkah | Uji | Jam | Hasil | Kembali jika gagal |
|---|---|---|---|---|
| Router 1: Tes koneksi, mode live ON, dry-run MikroTik OFF, lalu **adopsi ulang** secret 1 pelanggan (adopsi saat dry-run hanya simulasi) | Isolir lalu Buka isolir, cek di router | ____ | [ ] ok | dry-run MikroTik ON |
| Router 2 (bila ada): ulangi | idem | ____ | [ ] ok / N/A | idem |
| OLT: SNMP terverifikasi, poller ON | Halaman NOC masuk akal | ____ | [ ] ok | poller OFF |
| OLT: provisioning dry-run, lalu live ON pada OLT + dry-run ZTE OFF (satu-satunya saklar global OLT) | 1 ONU percobaan, cek di OLT (`write` tersimpan) | ____ | [ ] ok | dry-run ZTE ON; Matikan live |
| WAHA: QR dipindai, pesan percobaan ke nomor pemilik | Terkirim; webhook masuk | ____ | [ ] ok | tetap manual |
| Isolir otomatis | **TIDAK** hari ini (tetap manual) | | | |
| WhatsApp otomatis | **YA** sejak H0 untuk semua template, setelah pesan percobaan ke nomor uji berhasil (cutover.md 9.3); balasan otomatis kata kunci tetap MATI | | | matikan kembali Aktifkan kirim otomatis |

## E. Go-live (H0 sore)

- [ ] Kasir mulai mencatat di **Kasir**; pembayaran dari nota darurat dimasukkan; setoran hari ini cocok dengan uang fisik
- [ ] Teknisi memakai **Aplikasi Teknisi (HP)**; satu WO percobaan dikirim dan masuk **Menunggu Validasi**
- [ ] Pesan pelanggan dikirim manual (kelompok kecil)
- [ ] **Status Server**: backup malam terjadwal 02:00; tidak ada reboot tertunda yang mendesak
- [ ] Kontak siaga 48 jam: ______________ / ______________

## F. Pemantauan (centang tiap pemeriksaan)

| Waktu | Status Server | Kesiapan Go-Live | Kasir/Setoran | Pesan WA | Tiket/Inbox | Alarm | Log API |
|---|---|---|---|---|---|---|---|
| H0 sore | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| H0 malam | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| H+1 pagi (cek backup 02:00) | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| H+3 (rapat) | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| H+7 (rapat, keputusan lanjut/tahan/rollback) | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |

## G. Hentikan dan rollback bila

Pelanggan yang tidak menunggak terisolir | pembayaran ganda/hilang atau saldo kas tak cocok sehari | ERP mati > 30 menit jam kerja | backup gagal 2x | pesan WA salah kirim massal.

**Tindakan cepat:** dry-run MikroTik ON, dry-run ZTE ON, WhatsApp otomatis OFF, isolir manual, poller OFF (Pengaturan). Lalu hubungi pemilik: ______________

Keputusan rollback (tingkat A/B/C/D, [cutover.md bagian 10](cutover.md#10-rencana-rollback)): ____________  Jam: ______  Paraf pemilik: ______

Catatan: _______________________________________________________________________________
