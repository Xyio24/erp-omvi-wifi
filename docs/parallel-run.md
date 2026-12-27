# Parallel run: spreadsheet dan ERP berjalan berdampingan

Tujuan: sebelum spreadsheet lama dimatikan (cutover), jalankan **satu siklus tagihan penuh** (sekitar 30 hari) dengan
dua sistem berdampingan, lalu pastikan angkanya sama. Alat pembandingnya adalah perintah `compare` di `scripts/migrate-sheets`.
Perintah ini **hanya membaca**: tidak menulis ke database ERP (dijalankan di transaksi PostgreSQL berstatus read-only, jadi
database sendiri menolak tulisan) dan tidak mengubah spreadsheet.

## Prasyarat

1. Migrasi awal sudah diterapkan di database yang dibandingkan: `topology` dan `customers` (wajib), lalu `payments`, `cash`, `stock`
   (lihat `docs/migrasi.md`; langkah 5-7 butuh izin pemilik). Tanpa langkah ini hampir semua baris akan tampak "tidak ada di ERP".
2. Selama parallel run, **satu sumber kebenaran per jenis kerja** harus jelas. Usulan: kasir mencatat pembayaran di ERP, dan
   spreadsheet (LOG Payment + LOG UANG) tetap diisi dari ERP oleh admin, atau sebaliknya. Dua pencatat berbeda untuk hal yang
   sama adalah sumber selisih terbesar.
3. Mode isolir ERP masih **manual** (pengaturan `isolation.mode`). Sheet lama menghitung isolir otomatis dari kolom Expired,
   jadi pelanggan lewat jatuh tempo akan tampak "isolir di sheet, aktif di ERP" sampai admin menekan Isolir (atau ditunda).
   Itu selisih yang diharapkan, bukan kesalahan.

## Menjalankan perbandingan

1. Unduh export terbaru dari Google Sheets sebagai `.xlsx` ke `data/sheets/` (timpa file lama; folder ini di-ignore git):
   DATABASE ALL, DAS INPUT PELANGGAN, LOG UANG WIFI, STOCK BARANG. Export yang tidak ada hanya membuat bagiannya dilewati.
2. Jalankan:

   ```bash
   corepack pnpm migrate:sheets compare                                   # 7 hari terakhir sampai hari ini
   corepack pnpm migrate:sheets compare --from 2026-06-01 --to 2026-06-07 # periode tertentu
   corepack pnpm migrate:sheets compare --today 2026-06-07                # tanggal acuan status pelanggan
   corepack pnpm migrate:sheets compare --strict                          # kode keluar 2 bila ada selisih
   ```

   `--apply` dan `--update` tidak berlaku untuk `compare`. Tanggal selalu WIB.
3. Buka laporan `data/reports/perbandingan-parallel-run-<waktu>.md`. Laporan hanya memuat ID pelanggan, nominal, tanggal, SN, dan
   nama barang (tanpa nama, telepon, atau alamat pelanggan).

**Lewat web (owner atau super admin).** Bagian **Bandingkan dengan database** di **Sistem > Impor Data** menjalankan perbandingan yang sama tanpa terminal:
pilih export terbaru (nama tab yang dikenali, bukan nama berkas), isi **Dari**, **Sampai**, dan **Tanggal acuan** bila perlu (kosong berarti 7 hari terakhir sampai hari ini;
tanggal acuan kosong berarti hari ini), lalu tekan **Bandingkan dengan database**. Tidak ada kunci penyimpanan, cadangan, atau frasa karena bagian ini hanya membaca.
Hasilnya ringkasan selisih per bagian di halaman dan laporan `.md` yang sama dengan CLI, yang bisa diunduh selama sesi berkas masih hidup (idle 30 menit; unduh sebelum menutup halaman).
Web tidak punya `--strict`; nilai selisihnya dibaca dari ringkasan. Peran admin tidak melihat menu ini, jadi prosedur harian oleh admin tetap lewat CLI atau minta owner atau super admin menjalankannya.
Selesai memakai, tekan **Hapus semua berkas** supaya export tidak menetap di memori server.

## Yang dibandingkan

| Bagian | Sumber sheet | Sumber ERP | Aturan |
|---|---|---|---|
| Pelanggan | DB Pelanggan Active + WO.Pasng Baru (kolom Expired, status) | layanan: status, fasum, jatuh tempo | status per kelas **aktif / isolir / fasum** (+ menunggu pasang, berhenti); jatuh tempo dibandingkan bila kedua sisi ditagih |
| Pembayaran | LOG Payment | pembayaran yang tidak dibatalkan | per pelanggan dalam periode: nominal sama dan tanggal bayar berselisih paling banyak 3 hari dianggap cocok; sisanya "hanya di sheet", "hanya di ERP", atau "nominal beda" |
| Kas per akun | CASH + TRANSFER (LOG UANG) | mutasi kas | total uang masuk dan keluar per akun dalam periode (saldo awal akun tidak ikut) |
| Stok barang | Stock Barang | saldo stok (`stock_balances`) | jumlah per barang (nama + merek) |
| Stok ONT | MASTER DB ONT | perangkat ONU | status per SN (stok / terpasang / rusak / ...) |

Tiap selisih diberi kolom **Kemungkinan penyebab**. Itu dugaan dari pola datanya, bukan kepastian: periksa baris aslinya sebelum memperbaiki.

## Prosedur harian (5-10 menit, oleh admin)

1. Pagi hari: unduh export terbaru, jalankan `compare --from <kemarin> --to <hari ini>`.
2. Selesaikan selisih **pembayaran** dan **kas** hari itu dulu (uang adalah yang paling mendesak): cari pembayarannya di kedua sisi,
   tentukan mana yang benar, lalu perbaiki sisi yang salah (lihat bagian berikutnya). Jangan membiarkan selisih kas menumpuk.
3. Catat selisih yang belum bisa dijelaskan di daftar kerja (ID, jenis, tindakan, siapa).
4. Hari yang sama tidak boleh ada koreksi di dua tempat sekaligus: perbaiki di satu sisi saja, lalu jalankan ulang `compare` untuk memastikan hilang.

## Prosedur mingguan (oleh admin + pemilik)

1. Jalankan `compare --from <7 hari lalu> --to <hari ini>` dan baca seluruh laporan, termasuk **status pelanggan**, **stok barang**, dan **stok ONT**.
2. Hitung jumlah selisih per bagian dan bandingkan dengan minggu lalu: trennya harus menurun. Selisih yang selalu muncul dengan penyebab yang sama
   berarti ada kebiasaan kerja yang perlu diubah (mis. kasir masih mencatat di sheet).
3. Cocokkan total kas per akun dengan saldo nyata (rekening koran / hitung uang tunai) minimal sekali seminggu.
4. Rapat singkat: keputusan untuk selisih yang belum jelas, dan apakah syarat cutover (di bawah) sudah terpenuhi.

## Apa yang dilakukan dengan selisih

| Selisih | Artinya | Tindakan |
|---|---|---|
| Pelanggan: **Tidak ada di ERP** | Pelanggan hanya ada di sheet | Pelanggan baru yang dicatat di sheet? Buat lewat Lead/WO PSB di ERP, bukan menyalin manual. ID salah ketik? Perbaiki di sheet |
| Pelanggan: **Tidak ada di sheet** | Dibuat di ERP (PSB baru) atau baris sheet dihapus | Wajar untuk PSB baru; selainnya cek riwayat pelanggan di ERP |
| Status **isolir (sheet) vs aktif (ERP)** | Mode isolir ERP manual, atau isolir ditunda | Putuskan lewat halaman Penagihan: isolir bila memang menunggak, atau biarkan (tunda) |
| Status **aktif (sheet) vs isolir (ERP)** | Pembayaran belum tercatat di ERP, atau isolir manual | Cari pembayarannya; bila sudah bayar, catat di ERP (layanan otomatis dibuka) |
| Jatuh tempo ERP lebih jauh | Pembayaran dicatat di ERP, belum di LOG Payment/Expired | Salin ke sheet bila sheet masih dipakai; di ERP tidak ada yang diubah |
| Jatuh tempo sheet lebih jauh | Pembayaran dicatat di sheet, belum di ERP | Catat di kasir ERP dengan tanggal bayar aslinya |
| Selisih bukan kelipatan siklus | Tanggal diubah manual, pembayaran sebagian, atau tanggal PSB dipakai saat migrasi | Periksa baris di kedua sisi; koreksi sisi yang salah |
| Pembayaran **hanya di sheet** | Belum dicatat di ERP | Catat di ERP (kasir) atau, bila pelanggannya tidak ada, perbaiki ID |
| Pembayaran **hanya di ERP** | Gateway, PSB, atau kasir ERP belum diketik di sheet | Normal bila sheet sudah tidak diisi; bila sheet masih dipakai, salin barisnya |
| Pembayaran **nominal beda** | Nominal manual/diskon di ERP, atau salah ketik | Lihat alasan override di ERP; samakan sisi yang salah. Pembayaran ERP **tidak diedit**: batalkan (void) lalu catat ulang |
| Kas: uang masuk/keluar beda | Mutasi hanya di salah satu sisi | Cocokkan dengan selisih pembayaran dan fee; transfer antar akun harus ada dua baris di kedua sisi |
| Stok barang beda | Pemakaian WO sudah mengurangi stok ERP, atau barang masuk belum dicatat | Hitung fisik gudang; koreksi di ERP lewat penyesuaian stok (admin, dengan alasan) |
| ONT status beda | ONU dipasang/dilepas di salah satu sisi saja | Pegangan: ERP benar bila WO divalidasi; perbarui MASTER DB ONT atau, bila fisik berbeda, ubah status perangkat di ERP |

Aturan umum: **jangan mengedit atau menghapus catatan keuangan di ERP untuk menyamakan angka**. Pembayaran dibatalkan (void) dan
dicatat ulang, kas dikoreksi dengan baris pembalik; semuanya tercatat di audit.

## Daftar periksa cutover

Cutover (spreadsheet berhenti dipakai) hanya bila **semua** berikut terpenuhi:

- [ ] Satu siklus tagihan penuh sudah dijalankan berdampingan (jatuh tempo, pengingat, isolir, dan pembayaran semuanya terjadi minimal sekali).
- [ ] Laporan mingguan terakhir: selisih **pembayaran** dan **kas** nol, atau semuanya sudah dijelaskan dan disetujui pemilik.
- [ ] Selisih status dan jatuh tempo pelanggan nol, atau tersisa hanya yang disengaja (isolir manual/ditunda) dan tercatat.
- [ ] Stok barang dan ONT cocok dengan hitung fisik gudang, bukan hanya cocok dengan sheet.
- [ ] Total kas per akun cocok dengan saldo nyata (rekening koran, uang tunai).
- [ ] Semua pegawai yang mencatat sudah memakai ERP: kasir (Kasir), admin (Pelanggan, Tiket, WO), teknisi (Aplikasi Teknisi), NOC.
- [ ] Backup malam ke NAS berjalan dan satu pemulihan percobaan berhasil (`docs/deploy.md`).
- [ ] Router MikroTik dan OLT: mode live sudah diputuskan pemilik (isolir manual tetap OK); dry-run bukan penghalang cutover.
- [ ] Pesan WhatsApp: mode (manual/otomatis) sudah diputuskan pemilik.
- [ ] Export terakhir spreadsheet diarsipkan (read-only) di tempat aman, di luar repositori; spreadsheet diubah menjadi hanya-baca.
- [ ] Pemilik menyetujui tanggal cutover secara tertulis.

Setelah cutover: jalankan `compare` sekali lagi pada hari pertama untuk memastikan tidak ada yang tertinggal, lalu hentikan
pengisian sheet. Jangan menghapus spreadsheet; simpan minimal satu siklus tagihan sebagai bahan rujukan bila ada sengketa.

## Keterbatasan

- Sheet lama tidak punya konsep "dibatalkan": pembayaran yang dibatalkan di ERP tidak dihitung, jadi tampil "hanya di sheet" sampai barisnya dihapus di sheet.
- Pembayaran yang dibayar lewat payment gateway tidak pernah ada di LOG Payment.
- Jumlah stok sheet yang kosong tidak dibandingkan; SN ONT yang formatnya tidak valid tetap dibandingkan apa adanya.
- Periode kas memakai tanggal mutasi (`tx_date`) di ERP dan tanggal baris di sheet; transaksi yang tercatat dengan tanggal berbeda akan tampak di periode yang berbeda.
- Hanya ID pelanggan yang dipakai untuk mencocokkan; ID yang salah ketik di sheet tampil sebagai dua selisih (tidak ada di ERP dan tidak ada di sheet).
