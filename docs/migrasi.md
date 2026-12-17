# Migrasi data dari spreadsheet

Skrip `scripts/migrate-sheets` memindahkan data dari export `.xlsx` spreadsheet lama ke database ERP.
Export berisi data pribadi: simpan hanya di `data/sheets/` (di-ignore git). Nama file bebas; workbook dikenali dari nama tab-nya.

```bash
corepack pnpm migrate:sheets <perintah>            # dry-run: periksa data + simulasi, tidak menyimpan
corepack pnpm migrate:sheets <perintah> --apply    # simpan (satu transaksi; ada error = tidak ada yang tersimpan)
```

Opsi: `--dir <folder>` (lokasi export, default `data/sheets`), `--update` (timpa data yang sudah ada dengan nilai sheet),
`--olt "<nama>"` (khusus `topology`). Setiap perintah menulis laporan markdown ke `data/reports/` (alamat sel, tanpa nama/telepon
bila memungkinkan; folder ini juga di-ignore git).

## Urutan dan status

Jalankan berurutan. Tiap langkah memeriksa isi database hasil langkah sebelumnya, dan aman diulang (data yang sudah ada dilewati).

| # | Perintah | Sumber (tab) | Syarat | Status |
|---|---|---|---|---|
| 1 | `topology` | DAS INPUT PELANGGAN: DAS AREA; DATABASE ALL: DB RK, DB ODP, form instalasi | - | Diterapkan ke database lokal |
| 2 | `customers` | DATABASE ALL: DB Pelanggan Active, DB ODP, LOG Payment, Daftar paket; DAS: WO.Pasng Baru, Registrasi Customer PSB, Bank Name, F. Pem Baru; STOCK BARANG: MASTER DB ONT, INPUT DATA ONT | 1 | Diterapkan ke database lokal (migrasi ulang 14 Des 2026) |
| 3 | `leads` | DAS INPUT PELANGGAN: F. Pem Baru | 2 (untuk menautkan lead ke pelanggan) | Siap (dry-run & `--apply` sudah diuji di database terpisah); jalankan di database lokal setelah digabung |
| 4 | `work-orders` | DAS INPUT PELANGGAN: Shet Wo RK, Shet Wo ODP | 1 | Siap, sama seperti #3. Export saat ini tidak berisi WO terbuka (hanya baris placeholder), jadi hasilnya kosong |
| 5 | `payments` | DATABASE ALL: LOG Payment | 2 | Dry-run siap, `--apply` menunggu izin pemilik |
| 6 | `cash` | LOG UANG WIFI: CASH, TRANSFER, TOTAL UANG | 5 | Dry-run siap, `--apply` menunggu izin pemilik |
| 7 | `stock` | STOCK BARANG: MASTER DB ONT, Bank, Stock Barang, barang keluar, RAB | 2 | Dry-run siap, `--apply` menunggu izin pemilik |

Langkah 5-7 mengubah angka keuangan dan stok, jadi tidak dijalankan `--apply` sebelum pemilik menyetujui (pertanyaan #37 di `ROADMAP.md`).

## Parallel run (`compare`)

Setelah migrasi diterapkan, perintah `compare` membandingkan export terbaru dengan database ERP (status & jatuh tempo pelanggan, pembayaran per periode,
total kas per akun, stok barang dan ONT) dan menulis laporan selisih beserta dugaan penyebab ke `data/reports/`. Perintah ini hanya membaca (tanpa `--apply`).
Prosedur harian/mingguan dan daftar periksa cutover ada di [parallel-run.md](parallel-run.md).

## Pelanggan (`customers`): redaman sheet bukan baseline

Redaman ONU (TX/RX) dari sheet disimpan di `power_readings` dengan sumber **`migration`**, bukan `install`. Semua query baseline NOC
(halaman ONU bermasalah, riwayat redaman, mesin alarm) hanya memakai pengukuran `install` (validasi work order) dan `technician`, jadi angka sheet
tidak pernah dipakai sebagai pembanding "turun dari baseline" (keputusan owner #102). Angka itu tetap tersimpan sebagai riwayat.

Database yang dimigrasi dengan versi lama masih punya redaman sheet berlabel `install`. Labeli ulang dengan menjalankan migrasi pelanggan sekali lagi dengan `--update`
(dry-run dulu, lalu `--apply`; ringkasan menampilkan "N baris lama dilabeli ulang dari install ke migration"):

```bash
corepack pnpm migrate:sheets customers --update           # dry-run: lihat jumlah baris yang akan dilabeli ulang
corepack pnpm migrate:sheets customers --apply --update   # simpan
```

Hanya baris `install` **tanpa work order** milik layanan yang diproses migrasi yang dilabeli ulang; pengukuran instalasi sungguhan dari validasi WO
(selalu punya work order) tidak disentuh. Menjalankannya berulang aman. Redaman RK/ODP dari `topology` tidak dipakai sebagai baseline ONU dan tidak berubah.

## Lead (`leads`)

Sumber: tab **F. Pem Baru** (jawaban form sales/AE). Baris contoh ("Jangan di hapus") dan baris tanpa Timestamp dilewati;
baris tanpa nama dilewati dengan peringatan.

- Sumber lead = `migration`. Satu lead dikenali ulang dari waktu pengisian form + nama + nomor telepon, jadi menjalankan ulang tidak menggandakan.
- Status awal: **Dijadwalkan** bila ada Request Tanggal Pemasangan yang belum lewat (hari ini atau sesudahnya), selain itu **Baru**.
- **Jadi pelanggan** (+ tautan ke pelanggan hasil migrasi) hanya bila kecocokannya yakin: nomor telepon sama dengan tepat satu pelanggan dan
  namanya mirip, atau nama persis sama (minimal dua kata) dengan tepat satu pelanggan. Status ini final dan tidak bisa diubah manual di
  aplikasi, jadi kecocokan yang meragukan (nomor sama tetapi nama berbeda, nama mirip, nama ganda) tidak ditautkan dan diberi peringatan.
- Foto depan rumah dan foto KTP menjadi lampiran lead (jenis `house` dan `ktp`; isi KTP hanya bisa dibuka owner, super admin, admin dan kasir).
  Satu sel boleh berisi beberapa tautan.
- Koordinat dinormalisasi dengan fungsi yang sama dengan migrasi pelanggan (Plus Code pendek, tanda minus yang terlupa, di luar Indonesia).
- `--update` memperbarui isi lead, tetapi status final di database (jadi pelanggan, ditolak, dibatalkan) tidak pernah diturunkan.

## Work order RK/ODP terbuka (`work-orders`)

Sumber: **Shet Wo RK** (judul baris 3) dan **Shet Wo ODP** (judul baris 7). WO yang selesai dihapus dari sheet, jadi baris yang masih ada
dianggap terbuka; baris placeholder rumus (`##`) dilewati. Tab **Jadwal New** bukan sumber data (pembuat pesan dispatch WhatsApp) dan tidak dimigrasi.

- RK/ODP yang sudah ada di topologi database dianggap sudah dibangun: dilewati dengan catatan info, tanpa WO.
- Selain itu dibuat WO `build_rk` / `build_odp`. Payload dipetakan lewat skema core (`WO_PAYLOAD_SCHEMAS`), nomor WO lewat counter yang sama
  dengan API (`WO-RK-<YYMM>-NNNN`, `WO-ODP-<YYMM>-NNNN`), lengkap dengan timeline dan audit (`migrasi-spreadsheet`). Tanggal input WO menjadi tanggal dibuat.
- Status **Ditugaskan** bila minimal satu PJ teknisi dikenal (pegawai aktif ber-role Teknisi, nama persis sama); selain itu **Draft**. Nama yang tidak
  dikenal dicatat di catatan WO. Foto lokasi menjadi lampiran WO (jenis `wo_location`).
- Area harus sudah ada (migrasi topologi dulu). WO ODP untuk RK yang belum dibangun dilewati dengan peringatan sampai RK-nya ada.
- Migrasi tidak mengirim atau mengantrekan pesan WhatsApp; dispatch dilakukan dari menu Work Order.
- WO yang sudah ada (status apa pun, termasuk dibatalkan) tidak dibuat ulang dan tidak diubah, juga dengan `--update`.

## Verifikasi total buku kas (`cash`)

Spreadsheet menjumlahkan hanya sel bernilai angka; nominal yang diketik sebagai teks (mis. `Rp75.000`) diabaikan `SUM`, tetapi tetap diimpor.
Laporan memisahkannya supaya selisihnya terlihat:

1. **Total sheet** dihitung persis seperti spreadsheet (sel angka saja) dan harus sama dengan sel total tiap tab (`C2`) dan tab TOTAL UANG.
2. **Nominal teks** didaftar per sel (alamat sel, kolom masuk/keluar, nilai terbaca, dicatat sebagai masuk/keluar).
3. **Total sheet + teks = total impor** dicek per tab dan gabungan. Selisih karena sebab lain (mis. baris hilang saat dibaca) = error; tidak ada yang disimpan.
4. Setelah menulis, total per akun di database dibandingkan lagi dengan baris sumber; selisih = error dan semuanya di-rollback.

Teks yang tidak terbaca sebagai nominal tidak diimpor (sama seperti `SUM`) dan dicantumkan alamat selnya di laporan.
