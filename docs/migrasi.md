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

## Impor lewat web (menu Impor Data)

Menu Impor Data menjalankan langkah yang sama dengan CLI di atas, dari browser, memakai pustaka yang sama (`packages/sheet-import`;
`scripts/migrate-sheets` hanya lapisan tipis di atasnya). Bedanya: berkas diunggah ke **memori** server (tidak ditulis ke disk, tidak masuk
repo), setiap penyimpanan didahului simulasi, dan ada pagar tambahan karena yang menekan tombol tidak lagi memegang terminal server.
Bagian ini menjelaskan sisi server. Halaman webnya hanya memakai API di bawah; bentuk datanya ada di `packages/core/src/sheet-import.ts`
(`SHEET_IMPORT_API_BASE`, `ImportState`, `RunView`, `SimulateRequest`, `ApplyRequest`, `LockRequest`, `UploadResponse`, katalog langkah, batas,
dan kode galat). Satu-satunya sumber kebenaran: web tidak menyalin angka atau pesan dari dokumen ini.

### Alur

1. **Unggah** export `.xlsx` (maksimal 8 berkas per sesi, 5 MiB per berkas). Jenis berkas dikenali dari nama tab, bukan nama berkas; nama berkas dibersihkan dan tidak pernah masuk audit.
2. **Simulasi** satu langkah. Selalu di-rollback (tidak ada data impor yang tersimpan; yang bertambah hanya satu baris audit tanpa data). Hasilnya jumlah dibuat/diperbarui/dilewati, peringatan, tabel, dan, bila ada yang bisa disimpan, `reviewId` sekali pakai yang berlaku 30 menit.
3. **Buka kunci penyimpanan** (hanya owner, dengan login kurang dari 8 jam; super admin hanya melihat statusnya). Terkunci secara bawaan dan menutup sendiri setelah 4 jam. Simulasi tidak butuh kunci.
4. **Simpan** dengan `reviewId` dari simulasi terakhir. Satu transaksi: kunci dicek ulang di dalam transaksi, rencana dihitung ulang dan harus sama dengan yang disimulasikan (`plan_changed` bila isi database berubah), hasil tulis harus punya digest yang sama (`digest_changed`), baris audit ditulis di transaksi yang sama. Ada galat = tidak ada yang tersimpan.
5. **Laporan** markdown tiap run bisa diunduh (alamat sel dan hitungan; tidak memuat password). Menjalankan ulang langkah yang sama tanpa perubahan menghasilkan 0 tulisan, sehingga tidak ada yang bisa disimpan lagi.

Sesi impor hanya hidup di memori proses API: idle 30 menit, batas keras 2 jam, maksimal 2 sesi di server, 300.000 sel per sesi. Satu sesi per pengguna, terikat pada sesi login yang membukanya: login baru milik pengguna yang sama (keluar lalu masuk lagi, atau peramban lain) membuang sesi lama beserta berkasnya pada permintaan pertamanya, sehingga berkas harus diunggah ulang dan jatah dua sesi tidak habis oleh sesi yatim. Login yang lebih lama tidak pernah membuang sesi login yang lebih baru, dan sesi yang sedang menjalankan run tidak dibuang (unggah dari login baru dijawab `busy`). Menu Keluar di aplikasi juga menghapus sesi impor lebih dulu. Restart API menghapusnya; unggah ulang bila perlu.

### Prosedur di halaman

Halaman Impor Data ada di menu **Sistem > Impor Data** (hanya owner dan super admin yang melihat menunya; peran lain yang membuka alamatnya melihat "tidak punya akses"
dan tidak memicu satu pun permintaan ke API). Bentuk halamannya: kalimat "Langkah berikutnya" di atas, kunci penyimpanan, bagian **1. Berkas export**, daftar langkah bernomor, lalu **Bandingkan dengan database**.

1. **Cadangan dulu.** Buat cadangan database dengan `pg_dump` sebelum menyimpan apa pun ([cutover.md](cutover.md) bagian 6). Halaman hanya mengingatkan (kotak kuning di bawah kunci); ia tidak bisa memeriksa bahwa cadangannya ada.
2. **Password PPPoE bersama** diisi di **Pengaturan > Password PPPoE** sebelum langkah Pelanggan. Bila belum, halaman menampilkan penahannya beserta tautan **Buka Pengaturan** (langsung ke blok itu), dan simulasi Pelanggan tidak bisa disimpan.
3. **Pilih berkas .xlsx** (boleh beberapa sekaligus; diunggah satu per satu). Tiap berkas ditampilkan dengan "Dikenali sebagai ..." (dari nama tab) dan daftar tab beserta jumlah barisnya. Berkas yang tidak memuat satu pun tab yang dipakai ditandai "Tidak ada tab yang dipakai impor". Dua berkas untuk satu jenis export ditandai **Berkas ganda** dan menahan simulasi sampai salah satunya dihapus.
4. **Jalankan langkah berurutan:** Topologi, Pelanggan, Lead, Work Order, Pembayaran, Kas, Stok. Langkah berikutnya terbuka sendiri; langkah yang belum berkas lengkapnya menampilkan tab mana yang belum ada. Lead dan Work Order boleh dilewati bila berkasnya memang tidak ada. Isi **Nama OLT** pada Topologi bila ada lebih dari satu OLT.
5. **Simulasi** (tombol "Simulasikan ..."): tidak menulis apa pun ke database. Baca hasilnya di bagian yang fokusnya pindah ke judul "Hasil simulasi ...":
   - **error** berarti simulasi tidak bisa disimpan. Perbaiki di spreadsheet (alamat sel ada di daftar dan di laporan), export ulang, unggah lagi (berkas bernama sama menggantikan yang lama), simulasikan lagi.
   - **peringatan** harus dibaca satu per satu sebelum menyimpan; dialog meminta pengakuan jumlahnya. Peringatan umum: nominal berbentuk teks, baris tanpa nama, koordinat dinormalisasi, titik bawaan untuk Plus Code.
   - **catatan** hanya informasi.
   - "Tidak ada perubahan" berarti isi export sudah ada di database (aman, tidak ada yang perlu disimpan).
6. **Buka kunci penyimpanan** (hanya owner dengan login kurang dari 8 jam; super admin melihat statusnya saja). Kunci menutup sendiri setelah 4 jam dan sebaiknya ditutup lagi begitu selesai. Bila login sudah lebih dari 8 jam, kunci tidak bisa dibuka dengan login itu: keluar lalu masuk lagi sebelum mengunggah berkas, karena masuk lagi membuang berkas yang sudah diunggah.
7. **Simpan** (tombol di bawah hasil simulasi) membuka dialog sesuai tingkat langkah ([Pagar per tingkat](#pagar-per-tingkat)): dialog memuat ringkasan baris yang akan ditulis, angka rupiah dan total per akun untuk langkah keuangan, dan yang masih kurang sebelum tombol simpan aktif. Tidak ada yang tertulis sampai tombol di dalam dialog ditekan; Escape atau Batal menutup tanpa menulis.
8. **Sesudahnya:** hasil penyimpanan menampilkan "Tersimpan. n baris ditulis." dan kalimat "Berikutnya: ...". Unduh laporan (.md) bila perlu; laporan hilang saat sesi berakhir. Setelah semua langkah wajib tersimpan, jalankan **Bandingkan dengan database** (isi Dari, Sampai, dan Tanggal acuan bila perlu), lalu **Hapus semua berkas** dan tutup kunci.

Bila **hasil tidak sampai ke layar** (jaringan putus, proxy kehabisan waktu), jangan menekan Simpan lagi. Halaman menyatakan hasilnya belum diketahui, lalu memeriksa status server dan memberi tahu salah satu dari tiga hal: masih berjalan (menunggu), tercatat selesai (beserta jumlah baris dan tautan laporan), atau tidak ada jejak sama sekali. Yang dipercaya hanya status yang diambil sesudah jawaban hilang.

Pesan yang paling sering muncul dan tindakannya:

| Pesan | Artinya | Tindakan |
|---|---|---|
| Berkas belum lengkap. Tab yang belum ada: ... | Export untuk langkah itu belum terunggah | Unggah export yang memuat tab itu |
| Berkas ganda | Dua berkas memenuhi satu sumber | Hapus salah satu |
| Penyimpanan dikunci | Kunci tutup (bawaan) | Owner membuka kunci |
| Simulasi sudah kedaluwarsa, atau sudah tidak berlaku | Izin simpan berlaku 30 menit dan sekali pakai | Simulasikan lagi |
| Isi database berubah sejak simulasi, atau pengaturan atau data sumber berubah | Ada yang menulis ke database di antara simulasi dan simpan | Simulasikan lagi dan baca hasil barunya |
| Dua sesi impor sedang aktif | Server hanya melayani dua sesi impor sekaligus (satu per pengguna) | Tunggu atau minta rekan menghapus sesinya |
| Hanya owner yang bisa melakukan ini | Super admin mencoba mengubah kunci, atau menyimpan langkah keuangan atau mode timpa | Minta owner |
| Terlalu banyak percobaan | Batas laju per 10 menit | Tunggu beberapa menit |
| Sesi login Anda sudah lebih dari 8 jam | Membuka kunci, langkah keuangan, dan mode timpa meminta login baru | Keluar, masuk lagi (berkas yang sudah diunggah ikut hilang), unggah dan simulasikan lagi |
| Sesi berkas berakhir | Idle 30 menit atau batas keras 2 jam | Unggah berkas lagi |

### Pagar per tingkat

| Tingkat | Langkah | Siapa yang boleh menyimpan | Syarat tambahan |
|---|---|---|---|
| standar | topologi, pelanggan, lead, work order | owner atau super admin | jumlah peringatan harus diakui bila ada (`warningsAcknowledged`) |
| keuangan | pembayaran, buku kas, stok (keputusan #37) | hanya owner (super admin dijawab 403 `owner_only`) | frasa `SIMPAN n PEMBAYARAN` / `SIMPAN n TRANSAKSI KAS` / `SIMPAN n DATA STOK` (n dihitung server, huruf besar dan spasi ganda dinormalkan), catatan cadangan (`backup.confirmed` dan catatan 3 sampai 80 karakter), login tidak lebih tua dari 8 jam |
| timpa (`update`) | topologi dan lead saja | hanya owner | frasa `TIMPA n DATA TOPOLOGI` / `TIMPA n LEAD` dan semua syarat tingkat keuangan |

`compare` hanya membaca dan tidak pernah menawarkan penyimpanan. Mode timpa untuk pelanggan, pembayaran, kas, stok, dan work order tidak ditawarkan lewat web (hanya CLI).
Langkah pelanggan ditolak (`pppoe_password_required`) bila password PPPoE bersama di Pengaturan belum diisi: password itu dienkripsi per layanan dan tidak pernah ditampilkan atau dimasukkan ke laporan.
Cadangan database (`pg_dump`) tetap manual dan di luar fitur ini: catatan cadangan hanya pengakuan bahwa pemilik sudah membuatnya.

### API

Semua route ada di bawah `/api/sheet-import`, hanya untuk owner dan super admin (peran lain 403, tanpa login 401). Galat memakai bentuk
`{ "error": "<kalimat>", "code": "<kode>" }`; badan yang salah bentuk memakai bentuk validasi biasa (`400 { error: "Data tidak valid", issues }`).
Badan JSON dibatasi 16 KiB dan kolom asing ditolak.

| Route | Fungsi | Badan | Jawaban |
|---|---|---|---|
| `GET /state` | keadaan menu: kunci, sesi, berkas, run terakhir, status tiap langkah (isi database, sumber yang cocok, penghalang) | | `ImportState` |
| `POST /files` | unggah satu berkas (multipart, kolom `file`); nama sama menggantikan berkas lama | `.xlsx` | `201 UploadResponse` |
| `DELETE /files/:id` | hapus satu berkas dari sesi | | `ImportState` |
| `DELETE /session` | akhiri sesi dan buang semua berkas | | `ImportState` |
| `POST /session/extend` | perpanjang batas idle (bukan batas keras) | `{}` | `ImportState` |
| `POST /simulate` | simulasi satu langkah | `SimulateRequest` | `RunView` |
| `POST /apply` | simpan hasil simulasi | `ApplyRequest` | `RunView` |
| `GET /runs/:id/report` | laporan markdown run di sesi ini | | `text/markdown` (unduhan) |
| `PUT /lock` | buka atau tutup kunci penyimpanan; hanya owner (super admin `403 owner_only`), dan membuka butuh login kurang dari 8 jam (`403 reauth_required`); menutup tidak butuh login baru. Badan divalidasi lebih dulu, jadi badan salah dijawab `400` untuk siapa pun | `{ applyEnabled }` | `LockState` |

Batas laju per pengguna per 10 menit: unggah 10, simulasi 20, simpan 10, kunci 10, sesi (hapus/perpanjang) 30. Lewat batas dijawab `429 rate_limited` dengan `Retry-After`.
Kunci penyimpanan disimpan sebagai pengaturan tersembunyi `sheet_import_lock`: tidak muncul di `GET /api/settings` dan tidak bisa ditulis lewat `PUT /api/settings/:key`.

Kode galat (status dari `SHEET_IMPORT_ERRORS` di `@omvi/core`):

| Kelompok | Kode |
|---|---|
| berkas | `file_too_large` 413, `body_too_large` 413, `not_xlsx` 415, `bad_zip` 422, `zip_suspicious` 422, `sheet_limits` 422, `macro_not_allowed` 422, `parse_aborted` 422, `file_not_found` 404 |
| sesi | `too_many_files` 422, `session_budget` 422, `too_many_sessions` 409, `session_superseded` 409, `no_session` 409 |
| sumber dan simulasi | `source_incomplete` 422, `ambiguous_source` 422, `too_many_rows` 422, `busy` 409, `run_not_found` 404 |
| simpan | `review_missing` 409, `review_mismatch` 409, `review_cannot_apply` 409, `plan_changed` 409, `digest_changed` 409, `pppoe_password_required` 409, `lock_closed` 423, `phrase_mismatch` 400, `backup_required` 400, `warnings_not_acknowledged` 400, `update_not_allowed` 400, `owner_only` 403, `reauth_required` 403 |
| umum | `rate_limited` 429, `internal` 500 (hanya nomor permintaan di jawaban; pesan database mentah tidak pernah dikirim) |

Jumlah baris rencana per run dibatasi (topologi 1.000, pelanggan 1.000, lead 2.000, work order 500, pembayaran 5.000, kas 2.000, stok 3.000): lebih dari itu dijawab `too_many_rows` dan harus lewat CLI.
Aksi penting dicatat di audit (`sheet_import.upload`, `file_delete`, `session_end`, `simulate`, `apply`, `apply_rejected`, `lock`, `lock_rejected`) hanya dengan hitungan, kode, digest, dan 8 karakter pertama hash berkas: tanpa nama berkas, nama pelanggan, atau isi sel.
Penyimpanan lewat web memakai pelaku audit yang sama dengan CLI, sehingga jumlah impor di Go-Live ikut bertambah.

### Ukuran, memori, dan waktu

Diukur pada bundel produksi (`apps/api/dist`, Node 24, Windows) dengan berkas sintetis acak, bukan data nyata. Angka di Linux bisa berbeda; ukur ulang di server sebelum mengubah batas.

| Keadaan | Hasil |
|---|---|
| API diam setelah mulai | sekitar 100 MB |
| Dua sesi penuh (masing-masing 3 berkas, 300.000 sel; satu berkas 4,78 MiB dan dua 1,12 MiB) | sekitar 178 MB (tambahan sekitar 78 MB), puncak proses API 213 MB |
| Proses anak pembaca berkas (satu per satu, heap dibatasi 160 MB) | puncak 124 MB, membaca berkas 100.000 sel dalam 0,9 sampai 1,2 detik |
| Batas container API di compose produksi | 768 MB (`API_MEM_LIMIT`), jadi API + satu pembaca di bawah 350 MB |
| Export nyata saat ini (4 berkas, kurang dari 100 KB, paling banyak 1.989 sel, 93 baris, 40 kolom) | semua langkah simulasi di bawah 1 detik; hasil CLI dan web identik per langkah |

Berkas dibaca di proses anak terpisah (`dist/sheet-parse-child.mjs`, dibangun bersama API): heap dibatasi, dihentikan paksa setelah 20 detik, tanpa `DATABASE_URL` atau kunci enkripsi di lingkungannya, satu pembacaan pada satu waktu. Berkas yang rumit atau jahat hanya bisa menghabiskan proses anak itu.
Pembaca juga menolak berkas yang melewati batas zip dan XML (rasio kompresi, jumlah entri, DOCTYPE/ENTITY, makro, jumlah baris/kolom/sel) sebelum parser sebenarnya dijalankan.
Koordinat Plus Code pendek (lead dan work order) diselesaikan terhadap `VITE_MAP_CENTER` di server (dibaca dari `.env.production`); kosong berarti titik bawaan dan peringatan "titik bawaan" muncul di hasil.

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
