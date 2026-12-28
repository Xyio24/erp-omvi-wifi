# Roadmap & Progres OMVI ERP

Dokumen ini diperbarui setiap kali satu tugas selesai, jadi progres bisa dipantau dari sini atau dari
[riwayat commit](https://github.com/Xyio24/erp-omvi-wifi/commits/main).

**Terakhir diperbarui:** 25 Desember 2026

Keterangan: ✅ selesai · 🔄 sedang dikerjakan · ⬜ belum dimulai

## Ringkasan

| Fase | Fokus | Progres | |
|---|---|---|---|
| 0 | Fondasi | ██████████ 100% | 8/8 ✅ |
| 1 | Topologi & peta | ██████████ 100% | 8/8 ✅ |
| 2 | Operasional PSB | ██████████ 100% | 11/11 ✅ |
| 3 | Billing & isolir (cutover dari spreadsheet) | █████████░ 90% | 9/10 🔄 |
| 4 | Inventaris & aset ONT | ██████████ 100% | 5/5 ✅ |
| 5 | NOC (MikroTik, OLT ZTE, ONT) | ██████████ 100% | 9/9 ✅ |
| 6 | Fitur lanjutan | ██████████ 100% | 7/7 ✅ |
| 7 | Kualitas & kesiapan go-live | ██████████ 100% | 7/7 ✅ |
| – | Deploy & operasional | █████░░░░░ 50% | 3/6 |
| | **Total** | █████████░ **94%** | **67/71** |

## Sedang dikerjakan

**Gelombang 7 (tampilan baru): gerbang akhir lulus dengan satu pengecualian owner, digabung ke `main` 25 Des 2026.**
Semua paket tampilan (7a fondasi, 7b-1, 7b-2) terintegrasi dan penutupan sapuan tombol (R-35) lengkap: 909 entri
peta, 0 tanpa pemetaan. Laporan lengkap per butir: [docs/redesign-delivery-gate.md](docs/redesign-delivery-gate.md).
Tiga butir yang GAGAL pada pemeriksaan agen sudah ditutup:

1. Blok 1 R-40, bobot jalur publik (JS +9,3% sampai +11,3%, CSS +20,1%, batas +5%): diterima owner sebagai
   pengecualian (#175). Angkanya tidak berubah dan tetap melewati batas.
2. Blok 3, keluaran konsisten dengan dial: klaim "alarm baru berlabel Baru" dihapus dari `docs/design-system.md`.
3. Dokumen (rencana 9.6): lima ketidakcocokan kecil (V4-19 sampai V4-23) disunting. Butir 2 dan 3 belum diverifikasi
   ulang oleh agen, hanya oleh tes web dan CI.

**Deploy ke server produksi: berjalan dan bisa dibuka lewat domain sementara sejak 27 Des 2026; menu Impor Data terpasang 28 Des 2026.**
Server (container LXC di Proxmox) dipersiapkan dengan `infra/server/setup.sh`. Aplikasi ada di `/var/www/html/omvi`
(tautan `/opt/omvi` supaya unit systemd berlaku apa adanya), image dibangun dari `main`, semua service sehat dan
migrasi selesai. Lewat Nginx Proxy Manager dan Cloudflare, domain sementara menjawab 200 dengan TLS valid; listener NPM
menolak sumber selain NPM dengan 403. Pemantau reboot sudah terpasang dan kunci SSH backup sudah dibuat. Data awal
(seed) sudah dijalankan dan dua akun owner sudah dibuat. Preflight: yang tersisa hanya backup ke NAS (host, user, dan
folder SFTP belum ada), jadi sebelum tiap update dan sebelum impor dipakai `pg_dump` manual. Tiga cacat infra
ditemukan dan diperbaiki saat deploy: `setup.sh` berhenti di container LXC, `reboot-watch.sh` tidak berbit eksekusi,
dan listener halaman isolir menjawab 200 kosong untuk path selain `/isolir` (sekarang mengalihkan 302). Ketiganya
kini dijaga tes, yang terakhir juga di smoke test CI.

**Menu Impor Data (PR #9, terpasang 28 Des 2026).** Owner bisa memasukkan export spreadsheet lama langsung dari
aplikasi: unggah `.xlsx`, simulasi per langkah, simpan dengan konfirmasi bertingkat, dan Bandingkan (hanya baca).
Kunci penyimpanan bawaan terkunci, jadi terpasangnya menu tidak mengubah data apa pun. Logika impor dipakai ulang
dari CLI lewat paket `@omvi/sheet-import` (CLI tidak berubah, dijaga tes golden). Cara memakainya: [docs/migrasi.md](docs/migrasi.md)
bagian Impor lewat web dan [docs/cutover.md](docs/cutover.md) bagian 7. Dalam pekerjaan ini ditemukan dan diperbaiki
satu cacat lama: image web produksi memuat halaman Bantuan tanpa teks panduan karena `.dockerignore` membuang
`docs/panduan` (kini dikecualikan dan dijaga tes). Bug visual saat scroll di Pengaturan (PR #8) juga sudah diperbaiki
dan dikonfirmasi owner hilang. Bug lain yang dilaporkan owner juga sudah diperbaiki dan terpasang (PR #11): tulisan
"Perubahan belum disimpan" di Pengaturan kini hilang setelah simpan berhasil.

Daftar UAT manual untuk owner ada di bagian 13 laporan gerbang. Pertanyaan owner yang masih terbuka: #46 (host dan
folder NAS), #94 (OLT dan ONU uji) dan #187 (ditampung sampai GenieACS diriset). Langkah berikutnya, berurutan:

1. Owner mengisi Password PPPoE bersama di Pengaturan, lalu mengimpor data pelanggan lewat menu Impor Data (ambil
   `pg_dump` manual dulu; langkah pembayaran, kas, dan stok mengubah angka keuangan dan butuh persetujuan per langkah, #37).
   Host, user, dan folder NAS SFTP menyusul.
2. Owner mengatur `vm.overcommit_memory=1` di host Proxmox (container tidak bisa mengaturnya).
3. Tes sintaks ZTE di 1 ONU uji setelah OLT terdaftar di ERP produksi dan impor pelanggan selesai (#94).
4. Baca daftar UAT manual gelombang 7 (perangkat nyata: scanner kamera, GPS, cetak 58 mm dan A5, PWA, kaca di Android lemah).
5. Parallel run 1 siklus tagihan ([docs/parallel-run.md](docs/parallel-run.md)).
6. UAT per peran ([docs/uat/](docs/uat/README.md)), termasuk daftar UAT tampilan baru dari laporan gerbang.
7. Cutover mengikuti [docs/cutover.md](docs/cutover.md).

Ringkasan gelombang yang sudah selesai ada di [Log progres](#log-progres).

## Butuh keputusan Anda

Pertanyaan yang muncul selama pengerjaan dikumpulkan di sini. Selama belum diputuskan,
dipakai pilihan paling aman (fitur nonaktif / dry-run).

| # | Pertanyaan | Sementara dipakai |
|---|---|---|
| 46 | Jenis NAS sudah diputuskan: SFTP lewat SSH (27 Des 2026). Masih dibutuhkan: host atau IP NAS, user, folder tujuan, dan kunci SSH untuk user itu. | Belum ada yang aktif; `/etc/omvi/backup.env` belum diisi dan preflight melaporkannya GAGAL |
| 94 | Owner mengizinkan tes sintaks CLI ZTE (ganti WiFi, reboot ONU, `show onu running config`) di 1 ONU uji secepatnya (27 Des 2026). Masih dibutuhkan: OLT C320 mana, ONU ujinya (serial atau port), dan OLT itu sudah terdaftar di ERP produksi. | Dry-run saja; live OFF di semua OLT sampai ONU uji ditentukan dan OLT terdaftar |
| 157 | Menu Pegawai & Akses, Template Pesan, dan Pengaturan: apakah NOC memang tetap boleh melihatnya (hanya baca)? Keputusan #130 hanya menyebut kasir/sales/teknisi. | NOC tetap melihat ketiga menu dan `GET /api/settings` (hanya baca); `GET /api/staff` untuk NOC hanya id, nama, role |
| 158 | Kasir tidak punya menu Work Order. Bolehkah kasir membuka detail WO yang baru ia buat dari tiket? | Tidak: kode WO tampil sebagai teks di tiket, detailnya dibuka admin, NOC, atau teknisi |
| 159 | Mengubah password bersama di Pengaturan hanya berlaku untuk layanan baru (router & ONU lama tidak diubah otomatis). Perlu aksi massal untuk menyamakan layanan lama? | Tidak ada aksi massal; layanan lama memakai password tersimpannya dan Kesiapan Go-Live menampilkan peringatan jumlahnya |
| 160 | Layanan hasil migrasi tanpa password tersimpan di ERP: perlu tombol "selaraskan ke password bersama" per layanan, atau cukup manual oleh owner/super admin? | Cukup manual oleh owner/super admin dari profil pelanggan; Kesiapan Go-Live memberi peringatan jumlahnya |
| 161 | `only-one=yes` dipasang manual di router (ERP tidak menulis profil PPP). Perlu pemeriksaan baca-saja di Rekonsiliasi MikroTik untuk profil tanpa `only-one=yes`? | Belum ada; hanya dianjurkan di docs/mikrotik.md bagian 3.3 |
| 162 | Haruskah alamat dan logo perusahaan juga tampil di kuitansi/riwayat pembayaran portal pelanggan? | Tidak; hanya kuitansi staf (A5 dan 58 mm) |
| 163 | Perlukah Kesiapan Go-Live mensyaratkan alamat dan logo perusahaan terisi? | Tidak; keduanya opsional, bagian kosong tidak dicetak |
| 164 | Batas koreksi jatuh tempo 3 tahun ke belakang dan 2 tahun ke depan cukup? | Ya, memakai batas itu |
| 165 | Berapa batas nominal persetujuan RAB untuk admin (Pengaturan > Inventaris)? | Rp0: admin belum boleh menyetujui RAB sampai owner mengisi batas |
| 166 | Pesan Ditahan yang basi saat kirim otomatis menyala cukup dibatalkan dengan tiga aturan (lebih dari 24 jam, reminder sudah dibayar, ISOLIR tidak lagi terisolir)? | Ya, hanya tiga aturan itu; pesan segar dikirim worker seperti biasa |
| 167 | Setelah "Jadikan kasbon" atau "Tautkan pengembalian", tanda "Perlu dicek" pada baris kas dihapus otomatis? | Tidak; admin menghapusnya sendiri (sesuai #62 tanpa tenggat) |
| 168 | Redaman RK/ODP dari migrasi topologi (sumber install, tanpa WO) juga dilabeli "migration"? | Tidak diubah: tetap "install"; hanya redaman ONU dari migrasi pelanggan yang menjadi "migration" |
| 169 | Aksi OLT yang berjalan sah lebih dari 5 menit ikut disapu sebagai macet (tanpa heartbeat). Perlu heartbeat selama aksi berjalan? | Tidak ditambah; batas 5 menit dipakai apa adanya |
| 170 | Tombol Panduan di aplikasi teknisi membuka Bantuan aplikasi lengkap tanpa tombol kembali ke /teknisi selain tombol Kembali browser. Perlu halaman panduan khusus? | Tidak; memakai halaman Bantuan yang ada (#150) |
| 171 | Di dialog tindakan berisiko, fokus awal di tombol setuju (Enter menyetujui). Mau fokus awal di Batal untuk tindakan destruktif? | Sejak gelombang 7: konfirmasi tindakan merusak (hapus, batalkan, tak bisa dibalik) memfokuskan Batal lebih dulu, jadi Enter tidak langsung menghapus; konfirmasi biasa tetap di tombol setuju |
| 172 | Versi image WAHA yang dikunci: versi dan digest diisi saat deploy dari `docker pull`. Perlu versi tertentu? | Default compose tetap `:latest` hanya untuk uji; docs mewajibkan `WAHA_IMAGE=devlikeapro/waha:<versi>@sha256:<digest>` saat deploy |
| 173 | Skrip host lama yang menulis dump ke dalam container Postgres perlu diubah (container kini read-only, /tmp tmpfs 64 MB)? | Semua skrip repo sudah memakai stdin/stdout; hanya langkah Restore darurat di deploy.md diubah ke stdin |
| 174 | Siapa pelaksana teknis dan kapan tanggal latihan restore pertama di produksi (H-14 s.d. H-7)? | Dicatat sebagai butir wajib di cutover dan tabel catatan latihan backup-restore.md; nama diisi tim |
| 176 | Alur provisioning dan topologi/area belum menampilkan Jalur serat penuh, dan pemilih port ODP memakai ringkasan teks, bukan strip port visual. Dikerjakan setelah go-live? | Ditunda; keputusan D-pathless di [docs/design-system.md](docs/design-system.md) bagian 5 |
| 187 | ACS (/noc/acs): "Lepas tautan" hanya mengubah data ERP dan tidak menulis ke ONT. Konfirmasinya tanpa akhiran mode dan chip mode. Sudah benar, atau perlu mode tulis GenieACS? | Ditampung (27 Des 2026): GenieACS belum siap dan belum diriset owner. Sementara konfirmasi merusak tanpa akhiran mode, teksnya menyebut ONT tidak diubah; dibahas lagi setelah riset GenieACS |
| 192 | Menu Impor Data: kunci penyimpanan bawaan TERKUNCI. Hanya owner (login kurang dari 8 jam) yang bisa membukanya, dan kunci menutup sendiri 4 jam kemudian. Simulasi dan Bandingkan tetap bisa saat terkunci. Cukup begini? | Ya, memakai aturan itu (pengaman setelah cutover) |
| 193 | Menu Impor Data: mode timpa (menimpa data yang sudah ada) hanya ditawarkan untuk topology dan leads, hanya owner, dengan frasa konfirmasi. Pelanggan, work order, pembayaran, kas, dan stok tidak bisa ditimpa lewat web (tetap lewat CLI). Cukup begini? | Ya, memakai aturan itu |
| 194 | Menu Impor Data: data besar dibatasi per langkah (topology 1.000, customers 1.000, leads 2.000, work-orders 500, payments 5.000, cash 2.000, stock 3.000 baris yang direncanakan); di atas itu ditolak dengan arahan memakai CLI. Cukup untuk data nyata? | Ya; dry-run data nyata saat ini jauh di bawah batas dan selesai kurang dari 1 detik per langkah |
| 195 | Menu Impor Data: berkas yang diunggah hanya di memori server dan dibuang saat keluar akun, masuk ulang, atau 30 menit tanpa aktivitas. Login lebih dari 8 jam harus keluar-masuk lalu unggah ulang sebelum membuka kunci. Perlu alur yang memindahkan sesi ke login baru? | Tidak; berkas tidak boleh tertinggal di memori setelah keluar |

Sembilan pertanyaan dari paket 7a dan 7b sudah terjawab oleh pekerjaan berikutnya dan tidak perlu keputusan: ikon aplikasi
dengan logo prototipe (A4), efek kaca Penuh sebagai bawaan (A2), bilah Proses kasir yang menempel di HP (commit 588db78),
keadaan Terlarang halaman Keuangan pada crawler (penanganan di `tools/qa/crawl.mjs` dan commit 47ffc4e), dial layar NOC
(bagian 9 `docs/design-system.md`), warna label kuitansi cetak (print-pdf tanpa isu di `ad1b69a`), tulisan penanda alarm
peta (diperiksa di pemeriksaan dokumen gerbang), bilah mode ACS saat GenieACS mati (c802e80), dan baris UAT teknisi
(masuk daftar UAT di laporan gerbang).

### Sudah diputuskan

| # | Keputusan | Tanggal |
|---|---|---|
| 1 | Pakai Valkey 9 (dev, produksi & CI); PR #1 Dependabot digantikan commit langsung | 14 Des 2026 |
| 2 | Migrasi pelanggan dijalankan (`--apply`) ke database lokal `omvi` | 14 Des 2026 |
| 3 | Password PPPoE unik dibuat sistem, bisa dilihat owner/super admin/NOC (diganti #40, 17 Des 2026: satu password PPPoE bersama untuk semua pelanggan) | 14 Des 2026 |
| 4 | WO pasang baru yang belum divalidasi = aktif sejak tanggal PSB | 14 Des 2026 |
| 5 | FASUM tetap FASUM | 14 Des 2026 |
| 6 | Fiberhome tidak dipakai (ZTE F609 V1-V3, F670L, F672Y & seri ZTE lain) | 14 Des 2026 |
| 7 | Link foto KTP ikut dimigrasi | 14 Des 2026 |
| 8 | Sales boleh membaca data pelanggan | 14 Des 2026 |
| 9 | Pohon topologi tetap menampilkan ID & nama | 14 Des 2026 |
| 10 | Isolir manual dulu, ada pilihan otomatis/manual + tunda isolir per pelanggan | 14 Des 2026 |
| 11 | Sales boleh membatalkan lead Baru miliknya | 14 Des 2026 |
| 12 | Radius coverage 250 m & 5 kandidat ODP sudah sesuai | 14 Des 2026 |
| 13 | Lead terjadwal tidak bisa dihapus, hanya dibatalkan/ditolak (setuju) | 14 Des 2026 |
| 14 | Isi KTP boleh dilihat kasir, tidak untuk teknisi & sales | 14 Des 2026 |
| 15 | Foto ikut terhapus bersama RK/ODP | 14 Des 2026 |
| 16 | Storage di disk lokal server, di-backup ke NAS | 14 Des 2026 |
| 17 | WhatsApp manual dulu, WAHA tetap disiapkan (mulai H0 cutover kirim otomatis WhatsApp menyala, #148) | 14 Des 2026 |
| 18 | Batas 200 pesan/hari & jeda 5-20 detik | 14 Des 2026 |
| 19 | ALARM_NOC hanya otomatis | 14 Des 2026 |
| 20 | Kelola grup tujuan WhatsApp: admin & NOC | 14 Des 2026 |
| 22 | Mode live MikroTik boleh, dengan verifikasi ketat di backend | 14 Des 2026 |
| 23 | Profil isolir bernama ISOLIR | 14 Des 2026 |
| 24 | Akun API khusus ERP di router | 14 Des 2026 |
| 25 | Verifikasi OID SNMP dijalankan NOC | 14 Des 2026 |
| 26 | Konfigurasi OLT otomatis di-write setelah provisioning | 14 Des 2026 |
| 27 | SSID OMVI-<nomor WA admin> | 14 Des 2026 |
| 28 | Telnet di jaringan lokal (VPN untuk akses luar) | 14 Des 2026 |
| 29 | Reboot kernel dengan notifikasi & konfirmasi NOC | 14 Des 2026 |
| 30 | Backup ke NAS kantor | 14 Des 2026 |
| 31 | NAS menyimpan semuanya, termasuk .env.production | 14 Des 2026 |
| 32 | Cloudflare -> IP publik -> Nginx Proxy Manager -> server lokal; 80/443 hanya ke NPM | 14 Des 2026 |
| 33 | Cloudflare Access tidak perlu | 14 Des 2026 |
| 34 | Login SSH dengan password belum dimatikan | 14 Des 2026 |
| 36 | Backup harian di jam malam | 14 Des 2026 |
| 70 | WAHA: 1 container per server, digabung dengan ERP masing-masing (tanpa WAHA bersama/multi-sesi) | 14 Des 2026 |
| 35/129 | WAHA dikunci ke versi + digest lewat `WAHA_IMAGE` di `.env.production` saat deploy; cloudflared tidak dipakai (NPM) (diterapkan gelombang 6) | 17 Des 2026 |
| 37 | Migrasi pembayaran, buku kas & stok di-apply ke database LOKAL `omvi` (bukan produksi) | 17 Des 2026 |
| 38 | Poller dinyalakan manual oleh owner setelah NOC memverifikasi OID, interval bawaan | 17 Des 2026 |
| 39 | Sales tetap tanpa riwayat tagihan, isolir, lampiran & audit | 17 Des 2026 |
| 40 | Password PPPoE bersama untuk semua pelanggan (#40a, mengganti #3); admin tetap tidak bisa melihat password, hanya owner/super admin/NOC dengan audit (#40b) (diterapkan gelombang 6) | 17 Des 2026 |
| 41 | Aturan tunda isolir sesuai (60 hari, alasan wajib, non-FASUM, batal saat status berubah; admin & kasir) | 17 Des 2026 |
| 42 | SSID hotspot tetap format `OMVI-62812...` | 17 Des 2026 |
| 43 | Toleransi isolir tetap 0 hari; diputuskan ulang saat isolir otomatis | 17 Des 2026 |
| 44 | IP NPM diisi saat deploy di `.env` server | 17 Des 2026 |
| 45 | NPM diatur saat deploy: daftar IP Cloudflare + real_ip_header, 80/443 hanya dari Cloudflare | 17 Des 2026 |
| 47/116 | Chat ID grup NOC dipilih dari daftar grup WAHA setelah WAHA aktif, uji 1 pesan | 17 Des 2026 |
| 48 | Jendela reboot 02:30 WIB selama 150 menit, tanpa penunda tambahan | 17 Des 2026 |
| 49 | Batal WO PSB: lead kembali Dijadwalkan | 17 Des 2026 |
| 50 | NOC boleh melihat & mengunggah foto WO; hapus tetap admin (diterapkan gelombang 6) | 17 Des 2026 |
| 51 | Usang: seed sekali saat pasang produksi (docs/deploy.md bagian 5), diulang hanya bila catatan pembaruan meminta | 17 Des 2026 |
| 52 | Satu akun Kas Tunai bersama, rekap setoran per kasir | 17 Des 2026 |
| 53 | Tambah koreksi jatuh tempo layanan (owner/super admin, alasan wajib, audit); void pembayaran migrasi tetap ditolak (diterapkan gelombang 6) | 17 Des 2026 |
| 54 | Kuitansi memuat alamat DAN logo perusahaan (diterapkan gelombang 6) | 17 Des 2026 |
| 55 | Adopsi secret satu per satu | 17 Des 2026 |
| 56 | Batas tulis router bisa diatur di Pengaturan (bawaan 60/menit) (diterapkan gelombang 6) | 17 Des 2026 |
| 57 | Terjawab #40a: password bersama sama di ERP & router, tidak ada rotasi (diterapkan gelombang 6) | 17 Des 2026 |
| 58 | Live MikroTik pertama di hari H siang sesuai cutover 9.1 dengan 1 pelanggan percobaan | 17 Des 2026 |
| 59 | Owner mengisi nominal fee PSB/AE/cashback sendiri di Pengaturan sebelum go-live | 17 Des 2026 |
| 60/100 | Kasir tidak melihat laba rugi, arus kas per kategori, dan laba kas dashboard (diterapkan gelombang 6) | 17 Des 2026 |
| 61 | Kasbon tetap piutang | 17 Des 2026 |
| 62 | Baris kas "Perlu dicek" dirapikan admin, tanpa tenggat | 17 Des 2026 |
| 63 | Semua kotak konfirmasi/prompt bawaan browser diganti dialog aplikasi seragam (diterapkan gelombang 6) | 17 Des 2026 |
| 64 | Admin boleh menyetujui RAB di bawah batas nominal yang ditentukan owner; di atasnya owner/super admin (diterapkan gelombang 6) | 17 Des 2026 |
| 65/146 | Penanda verifikasi SNMP tetap lewat API, dikerjakan sekali saat cutover | 17 Des 2026 |
| 66 | Poller mendukung pin sidik jari TLS router self-signed (diterapkan gelombang 6) | 17 Des 2026 |
| 67 | Jalur kabel tetap hanya admin & NOC | 17 Des 2026 |
| 68 | Web: pilih pegawai untuk baris fee/kasbon lama; "Jadikan kasbon"/"Tautkan pengembalian" dari baris Buku Kas tanpa baris kas baru (diterapkan gelombang 6) | 17 Des 2026 |
| 69 | Password superadmin ONT hasil migrasi dipakai apa adanya, tanpa rotasi | 17 Des 2026 |
| 71 | Migrasi leads & work-orders di-apply ke database LOKAL `omvi` | 17 Des 2026 |
| 72 | Live OLT setelah uji 1 ONU stok di hari H (cutover 9.2) | 17 Des 2026 |
| 73 | Admin juga boleh memvalidasi WO (diterapkan gelombang 6) | 17 Des 2026 |
| 74 | Tanggal pasang kosong memakai tanggal hasil kerja diterima server (submittedAt WIB), bukan tanggal validasi (diterapkan gelombang 6) | 17 Des 2026 |
| 75 | Pembayaran pertama PSB dicatat bertanggal pasang, jatuh tempo = pasang + siklus | 17 Des 2026 |
| 76 | SN ONT beda pada cabut tidak diblokir, ditandai | 17 Des 2026 |
| 77 | Foto WO tetap disalin | 17 Des 2026 |
| 78/85 | Saat kirim otomatis dinyalakan, pesan Ditahan yang sudah basi dibatalkan otomatis (tidak dikirim) (diterapkan gelombang 6) | 17 Des 2026 |
| 79 | Draf/foto HP teknisi dihapus manual saja | 17 Des 2026 |
| 80 | iPhone fitur penuh: pemindai barcode SN yang jalan di Safari iOS; Background Sync tidak ada di iOS, kiriman dikirim saat aplikasi dibuka (diterapkan gelombang 6) | 17 Des 2026 |
| 81 | Teknisi tidak bisa menarik kiriman; admin yang mengembalikan | 17 Des 2026 |
| 82 | Mode isolir Otomatis menunggu jadwal malam 00:10 (diterapkan gelombang 6) | 17 Des 2026 |
| 83 | Template REMINDER_H0 ("jatuh tempo hari ini") untuk offset 0 (diterapkan gelombang 6) | 17 Des 2026 |
| 84/125 | Tunggakan satu periode per layanan; sales tanpa menu Laporan | 17 Des 2026 |
| 86 | Rentang IP PPPoE & IP LAN halaman isolir diisi saat deploy (`ISOLIR_BIND`, `ISOLIR_ALLOWED_NETS`, `PUBLIC_ISOLIR_TRUSTED_NETS`) + dst-nat MikroTik | 17 Des 2026 |
| 87/135 | Owner/admin mengisi Cara pembayaran DAN Info rekening perusahaan sebelum go-live | 17 Des 2026 |
| 88 | Cek tagihan tetap terbuka untuk umum | 17 Des 2026 |
| 89 | Komentar "untuk pelanggan" di tiket hanya ditandai | 17 Des 2026 |
| 90 | Kasir BOLEH membuat WO gangguan dari halaman tiket (pilih teknisi), tanpa menu Work Order (diterapkan gelombang 6) | 17 Des 2026 |
| 91 | SLA tiket tetap berjalan saat menunggu pelanggan | 17 Des 2026 |
| 92 | Teknisi hanya membaca tiket; data lapangan lewat WO | 17 Des 2026 |
| 93 | Centang pesan tiket tetap menyala bawaan | 17 Des 2026 |
| 95 | Satu saklar dry-run global OLT (`zte.dryRun`); dry-run di kartu Provisioning ONU dihapus; live per OLT tetap (diterapkan gelombang 6) | 17 Des 2026 |
| 96/97 | Gugur oleh #40a: rotasi password PPPoE & tombol "Buat ulang password" disembunyikan/dinonaktifkan saat mode password bersama (diterapkan gelombang 6) | 17 Des 2026 |
| 98 | Aset ONU ditautkan saat validasi WO; tanpa WO manual (diterapkan gelombang 6) | 17 Des 2026 |
| 99 | Redaman: angka teknisi diutamakan; OLT mengisi kolom kosong | 17 Des 2026 |
| 101 | NOC melihat MRR & tunggakan di dashboard (termasuk laporan pendapatan/tunggakan & unduhan) (diterapkan gelombang 6) | 17 Des 2026 |
| 102 | Redaman sheet hasil migrasi TIDAK dipakai sebagai baseline (diterapkan gelombang 6) | 17 Des 2026 |
| 103 | Batas grafik live (per pengguna, total, durasi) diatur di Pengaturan oleh owner/super admin (diterapkan gelombang 6) | 17 Des 2026 |
| 104 | Lead migrasi tanpa kecocokan memakai aturan tanggal request (Dijadwalkan/Baru) | 17 Des 2026 |
| 105 | Penautan otomatis lead ke pelanggan hanya untuk kecocokan yakin | 17 Des 2026 |
| 106 | WO RK/ODP migrasi tanpa dispatch otomatis | 17 Des 2026 |
| 107 | Belum punya akun payment gateway: gateway tetap "Tidak dipakai"; provider dipilih nanti | 17 Des 2026 |
| 108 | Saat gateway aktif, dana dicatat langsung ke akun rekening bank | 17 Des 2026 |
| 109 | Biaya admin pelanggan Rp0; biaya provider dicatat otomatis (isi tarif kontrak saat aktif); QR/VA berlaku 24 jam | 17 Des 2026 |
| 110 | Bayar setelah kedaluwarsa tetap diposting otomatis; refund manual di dashboard provider | 17 Des 2026 |
| 111 | Bayar online portal 1/2/3/6/12 bulan | 17 Des 2026 |
| 112 | Login portal: OTP WhatsApp + tautan staf (admin & kasir) | 17 Des 2026 |
| 113 | Halaman staf tetap terbuka dari internet, cukup login | 17 Des 2026 |
| 114 | Tiket otomatis alarm: ODP/RK/PON/OLT setelah 5 menit; ONU tunggal tidak; tidak ditutup otomatis | 17 Des 2026 |
| 115 | Angka bawaan alarm NOC dipakai dulu | 17 Des 2026 |
| 117 | Balasan otomatis kata kunci tetap MATI, walau kirim otomatis menyala sejak H0 | 17 Des 2026 |
| 118 | Tautan manual nomor dianggap pasti; Inbox disimpan 12 bulan | 17 Des 2026 |
| 119 | GenieACS dipasang di VLAN manajemen ONT: `ACS_CWMP_BIND` = IP server di VLAN manajemen, port 7547 dibatasi firewall/MikroTik hanya dari rentang ONT; uji 1 ONT dulu | 17 Des 2026 |
| 120 | `liveWrites` GenieACS bertahap: 1 ONT uji milik kantor dibaca + dry-run ganti WiFi, live setelah berhasil | 17 Des 2026 |
| 121 | GenieACS dibangun sendiri (npm `genieacs@1.2.13` dikunci) + arsip image (`docker save`) di NAS | 17 Des 2026 |
| 122 | Voucher hotspot dijual setelah go-live stabil & router live; hanya yang tersinkron | 17 Des 2026 |
| 123 | Pengaturan hotspot owner/super admin; baca pemakaian 10 menit; live ikut router | 17 Des 2026 |
| 124 | Nilai stok dari harga beli RAB terakhir | 17 Des 2026 |
| 126 | Parallel run: kasir mencatat di ERP, admin menyalin ke sheet harian; form Log Barang Keluar tetap diisi | 17 Des 2026 |
| 127 | Sapuan aksi OLT macet diperpendek: running lebih dari 5 menit, queued lebih dari 15 menit; baca tetap maksimal 6 kali (diterapkan gelombang 6) | 17 Des 2026 |
| 128 | Password staf minimal 8 karakter (turun dari 10); password umum tetap ditolak (diterapkan gelombang 6) | 17 Des 2026 |
| 130/153 | Menu Pegawai & Akses, Template Pesan, Pengaturan disembunyikan untuk kasir/sales/teknisi; `GET /api/settings` hanya admin & NOC (+ owner/super admin) (diterapkan gelombang 6) | 17 Des 2026 |
| 131 | Password Valkey dipasang di produksi (diterapkan gelombang 6) | 17 Des 2026 |
| 132 | GitHub Actions dikunci per SHA (komentar versi), Dependabot tetap memperbarui (diterapkan gelombang 6) | 17 Des 2026 |
| 133 | Data akun owner hanya bisa diubah owner sendiri; akun super admin oleh owner/super admin (diterapkan gelombang 6) | 17 Des 2026 |
| 134 | Batas login per email diperketat: 20 gagal per jam (5 per email+IP per 15 menit tetap) (diterapkan gelombang 6) | 17 Des 2026 |
| 136 | Label tombol peta menjadi "Ubah jalur kabel" (diterapkan gelombang 6) | 17 Des 2026 |
| 137 | Perbaikan performa skala besar ditunda sampai sekitar 1.000 pelanggan | 17 Des 2026 |
| 138 | UAT setelah server siap; parallel run mulai awal siklus tagihan berikutnya (penanggung jawab per peran masih terbuka, #156) | 17 Des 2026 |
| 139 | Owner memegang akun owner & kunci; salinan terenkripsi di NAS | 17 Des 2026 |
| 140 | Usang: CI sudah memakai Postgres & Valkey sendiri | 17 Des 2026 |
| 141 | Ditunda (belum ada gateway): void kasir atas pembayaran gateway tanpa notifikasi otomatis, masuk Tinjauan | 17 Des 2026 |
| 142 | Postgres/Valkey/WAHA dikeraskan (read_only/cap_drop/tmpfs) sebelum go-live (diterapkan gelombang 6) | 17 Des 2026 |
| 143 | Latihan restore pertama saat parallel run (H-14 s.d. H-7) oleh pelaksana teknis didampingi owner, lalu bulanan; target RTO < 1 jam, RPO <= 24 jam | 17 Des 2026 |
| 144 | Preflight tanpa GAGAL wajib sebelum go-live & update besar | 17 Des 2026 |
| 145 | Halaman kelola paket (nama, kecepatan, harga, profil MikroTik) dibuat sebelum go-live (diterapkan gelombang 6) | 17 Des 2026 |
| 147 | Kesiapan Go-Live cukup bukti pesan terkirim, tanpa cek sesi WAHA | 17 Des 2026 |
| 148 | WhatsApp otomatis menyala SEJAK H0 (bukan bertahap); isolir otomatis tetap setelah 1 siklus tagihan (diterapkan gelombang 6) | 17 Des 2026 |
| 149 | Migrasi produksi lewat socat+SSH, dilatih H-3 | 17 Des 2026 |
| 150 | Tombol Panduan ditambah di tab Akun PWA teknisi (diterapkan gelombang 6) | 17 Des 2026 |
| 151 | Admin melihat panduan Admin/CS, Kasir, Teknisi, NOC, Sales | 17 Des 2026 |
| 152 | Panduan diperbarui pengembang tiap rilis | 17 Des 2026 |
| 154 | Lazy-load halaman besar tidak dikerjakan | 17 Des 2026 |
| 155 | E2E tidak wajib di GitHub; langkah update server wajib cek CI hijau dulu | 17 Des 2026 |
| W7-A1 | Tampilan baru (gelombang 7): kontras warna aksen diserahkan ke desainer ("atur seenak mungkin"); isian tombol #0071E3, #0A84FF hanya aksen non-teks, tepi kontrol minimal 3:1 | 17 Des 2026 |
| W7-A2 | Kaca ala Apple dipakai luas lewat model liquidglass, hanya di lapisan navigasi dan kontrol; lapisan isi tetap padat | 17 Des 2026 |
| W7-A3 | Tema terang saja; mode gelap tidak dikerjakan dulu (hanya token semantik supaya bisa ditambah nanti) | 17 Des 2026 |
| W7-A4 | Logo prototipe "OMVI NET" dibuat dan bisa diganti lewat unggah logo di Pengaturan | 17 Des 2026 |
| W7-Q1 | Teks 16px di PWA teknisi dan portal, menu samping 14px, judul 20px di halaman kerja padat dan 32px di detail, portal, publik | 18 Des 2026 |
| W7-Q2 | Warna status merah/kuning dengan glyph, biru hanya aksi, ungu bukan status, isolir abu tua bergembok, grafik biru/teal/magenta | 18 Des 2026 |
| W7-Q3 | Bilah bawah portal di HP; Pengaturan delapan bagian dengan daftar isi | 18 Des 2026 |
| W7-Q4 | Penanda merah "LIVE" di bagian atas untuk admin dan NOC | 18 Des 2026 |
| W7-Q5 | Portal bisa dipasang sebagai aplikasi "OMVI NET" dengan ikon prototipe | 18 Des 2026 |
| W7-Q6 | Kotak "Perlu tindakan" di dashboard dan pita "Kondisi jaringan" di NOC | 18 Des 2026 |
| W7-D | Keputusan tanpa pertanyaan (D5, D6b, D10, D16, D18, D19a, D20, D-outline, D-bp, D-ignored, D-alarm-path, D-pathless): daftar dan alasannya di [docs/design-system.md](docs/design-system.md) bagian 5 | 18 Des 2026 |
| 175 | Kenaikan bobot jalur publik (JS /login +9,3%, /isolir dan /cek-tagihan +9,6%, /portal +11,3%, CSS +20,1%, batas +5%) diterima sebagai pengecualian owner; stylesheet publik tidak dipisah. Angka dan penyebab di [docs/performa.md](docs/performa.md) bagian 8, status di [laporan gerbang](docs/redesign-delivery-gate.md) | 25 Des 2026 |
| 156 | Owner sendiri menjadi penanggung jawab semua peran (admin, kasir, teknisi, NOC, sales) saat UAT dan parallel run | 27 Des 2026 |
| 177 | Dibuat service worker kecil tanpa cache khusus /portal untuk peramban lama; scope manifest `/portal` dipertahankan. Pengerjaan dan statusnya di [Log progres](#log-progres) | 27 Des 2026 |
| 178 | Laci menu di HP memakai blur CSS (batas diterima); owner memakai efek kaca Penuh. Alasan di [docs/design-system.md](docs/design-system.md) bagian 3 | 27 Des 2026 |
| 179 | Kesiapan Go-Live: kuning untuk "Belum siap go-live" dan "Siap dengan catatan", hijau hanya untuk "Siap go-live" | 27 Des 2026 |
| 180 | Penempatan blok Pengaturan seperti diusulkan: Fee & cashback di Pembayaran; Work Order dan Coverage di Jaringan & pengaman; SLA Helpdesk dan Inbox di WhatsApp; zona bahaya sebagai blok terakhir Jaringan & pengaman | 27 Des 2026 |
| 181 | Kartu "Pembayaran online" di profil pelanggan tetap disembunyikan bila pelanggan belum pernah punya tagihan online | 27 Des 2026 |
| 182 | Ambang penanda di Penagihan tetap 7 hari lewat jatuh tempo dan 6 bulan isolir | 27 Des 2026 |
| 183 | Tab Fee di Keuangan hanya menaut ke /settings, tanpa tautan langsung ke bagian Fee & cashback | 27 Des 2026 |
| 184 | Satu router LIVE membuat semua aksi jaringan di profil pelanggan dianggap LIVE (aturan hati-hati); tanpa data router tampil "Mode tidak diketahui" dan konfirmasi tanpa mode | 27 Des 2026 |
| 185 | Koreksi jatuh tempo tanpa akhiran "(LIVE)": dialog menampilkan chip mode router sebagai konteks dan menyebut tidak ada perintah ke router atau ONU | 27 Des 2026 |
| 186 | Kartu layanan: hanya MikroTik Isolir, Buka isolir, dan Putus sesi yang terlihat; tombol lain di menu "Aksi lain" dan "Aksi router lain" | 27 Des 2026 |
| 188 | Tombol Keluar portal hanya di halaman Akun (Keluar dan Keluar dari semua perangkat) | 27 Des 2026 |
| 189 | Tombol setuju konfirmasi pemeliharaan alarm bertuliskan "Ya, hentikan pemeliharaan"; tombol di daftar tetap "Batalkan" | 27 Des 2026 |
| 190 | Voucher hotspot: bilah mode cukup seperti sekarang, `/hotspot/options` tidak diubah | 27 Des 2026 |
| 191 | Kolom dBm di aplikasi teknisi tetap `inputMode="decimal"`; koma diterima sebagai desimal dan tanda minus lewat tombol ± | 27 Des 2026 |

## Prasyarat sebelum go-live

- [x] Sertifikat api-ssl & akun API khusus ERP di router MikroTik (port 8729 dari server ERP sudah diverifikasi, 14 Des 2026)
- [ ] Sidik jari sertifikat router dicatat dan mode live diaktifkan per router oleh owner, mulai 1 pelanggan percobaan di hari H siang (lihat `docs/mikrotik.md`, #58)
- [ ] Profil ISOLIR sudah ada di router dan diuji dengan satu pelanggan percobaan
- [x] Alamat IP Nginx Proxy Manager diisi di `.env.production` (`TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`) (#44), diuji 403 untuk sumber selain NPM (27 Des 2026)
- [ ] NPM memulihkan IP asli Cloudflare (daftar IP Cloudflare + real_ip_header), 80/443 hanya dari Cloudflare (#45)
- [ ] Jenis NAS: SFTP (#46, diputuskan 27 Des 2026). Kunci SSH backup dan password restic sudah dibuat di server; tinggal host, user, dan folder NAS, kunci publik didaftarkan di NAS, `backup.env` diisi, `restic init`, lalu uji restore
- [ ] Salinan `.env.production` dan kunci enkripsi tersimpan aman di NAS (#139)
- [ ] Nomor WhatsApp admin diisi di Pengaturan; chat ID grup NOC dipilih dari daftar grup WAHA setelah WAHA aktif, uji 1 pesan (#47)
- [ ] Password PPPoE bersama diisi di Pengaturan (#40)
- [ ] Alamat & logo perusahaan diisi untuk kuitansi (#54)
- [ ] Cara pembayaran + info rekening perusahaan diisi di Pengaturan (#87)
- [ ] Nominal fee PSB/AE & cashback diisi di Pengaturan (#59)
- [ ] Jaringan listener isolir diisi: `ISOLIR_BIND`, `ISOLIR_ALLOWED_NETS`, `PUBLIC_ISOLIR_TRUSTED_NETS` + dst-nat MikroTik (#86)
- [x] Password Valkey dipasang di `.env.production` (#131), dibuat acak di server dan lolos preflight
- [ ] `WAHA_IMAGE` dikunci ke versi + digest (#35)
- [ ] GenieACS (bila dipakai) di VLAN manajemen ONT: `ACS_CWMP_BIND` = IP server di VLAN itu, port 7547 dibatasi hanya dari rentang ONT (#119)
- [ ] OID SNMP ZTE diverifikasi NOC sebelum poller diaktifkan manual oleh owner
- [x] Konfigurasi on-prem: NPM, backup harian ke NAS, notifikasi reboot ke NOC (artefak siap, belum dijalankan)
- [x] Server Ubuntu 26.04, hardening (ufw, fail2ban, update keamanan otomatis), build image, dan stack produksi dijalankan sesuai `docs/deploy.md` (27 Des 2026)
- [x] Seed produksi dan dua akun owner (`seed.mjs`, `create-admin.mjs`, 27 Des 2026); password sementara wajib diganti saat login pertama
- [ ] Latihan restore pertama saat parallel run (H-14 s.d. H-7), target RTO < 1 jam, RPO <= 24 jam (#143)
- [ ] `./infra/prod.sh preflight --strict` tanpa GAGAL di server produksi (#144)
- [ ] Halaman **Kesiapan Go-Live** tanpa status Belum untuk pemeriksaan wajib
- [ ] WAHA tersambung (bukti pesan terkirim) karena WhatsApp otomatis menyala sejak H0 (#148)
- [ ] UAT per peran (`docs/uat/`) ditandatangani, lalu cutover mengikuti `docs/cutover.md`

---

## Fase 0: Fondasi ✅

- [x] Monorepo pnpm + TypeScript (apps/api, apps/web, packages/core, packages/db)
- [x] Docker Compose development: PostgreSQL 18 + PostGIS + TimescaleDB, Valkey, WAHA
- [x] Skema database semua modul + migrasi (hypertable NOC, view saldo stok & kas) + seed awal
- [x] Login & sesi (better-auth), hak akses 7 peran (RBAC), audit log
- [x] Enkripsi kredensial perangkat, PPPoE & ONT (AES-256-GCM)
- [x] Layout web, halaman login & dashboard awal
- [x] Menu Pengaturan & Pegawai
- [x] Repo publik aman: CI (typecheck, tes, build), gitleaks, Dependabot, CodeQL, secret scanning

## Fase 1: Topologi & peta ✅

- [x] CRUD OLT, PON, area, RK, ODP dengan kode otomatis & batas kapasitas (2 RK/area, 8 port)
- [x] Pohon topologi OLT → PON → RK → ODP
- [x] Peta jaringan: layer area, OLT, RK, ODP (warna = sisa port), pelanggan, garis distribusi
- [x] Cari ODP terdekat yang masih punya port kosong
- [x] Input koordinat toleran format lapangan (pemisah campur, urutan terbalik, Plus Code, GPS)
- [x] Skrip migrasi topologi dari spreadsheet (area, RK, ODP, redaman, foto) dengan dry-run & laporan
- [x] Pilih koordinat langsung di peta pada form RK/ODP
- [x] Gambar & edit jalur kabel di peta

## Fase 2: Operasional PSB ✅

- [x] Menu Template Pesan WhatsApp (edit, pratinjau, kembalikan ke bawaan)
- [x] Lead & sales: form AE, pipeline, cek coverage otomatis
- [x] Data pelanggan & profil 360° (layanan, lokasi topologi, perangkat, tagihan)
- [x] Upload foto & lampiran (penyimpanan lokal aman)
- [x] Work order RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus)
- [x] PWA teknisi: foto, GPS, redaman, material, SN ONT dari HP
- [x] Validasi super admin dengan checklist kelengkapan
- [x] Kirim WhatsApp: otomatis via WAHA (antrean, rate-limit) & manual (wa.me)
- [x] Skrip migrasi pelanggan & ONU (dry-run siap, apply menunggu persetujuan)
- [x] Migrasi lead & work order terbuka: skrip siap (dry-run), apply menunggu persetujuan
- [x] Hak akses sesuai keputusan owner, password PPPoE unik buatan sistem

## Fase 3: Billing & isolir (titik cutover dari spreadsheet) 🔄

- [x] Aturan jatuh tempo, status & masa isolir (`packages/core`, teruji)
- [x] Kasir: pembayaran, nominal & jatuh tempo otomatis, kuitansi
- [x] Driver MikroTik (RouterOS API) + simulator
- [x] Integrasi MikroTik ke aplikasi: secret PPPoE, isolir & buka isolir (dry-run bawaan; live menunggu persetujuan owner)
- [x] Mode isolir manual/otomatis + tunda isolir per pelanggan
- [x] Job harian isolir & reminder H-n
- [x] Halaman isolir untuk pelanggan
- [x] Buku kas per akun, fee PSB/AE, cashback, kasbon
- [x] Migrasi LOG Payment & buku kas: skrip siap (dry-run), apply menunggu persetujuan
- [ ] Parallel run 1 siklus tagihan (alat pembanding siap), lalu cutover (`migrate:sheets compare`, docs/parallel-run.md; menunggu pelaksanaan oleh owner)

## Fase 4: Inventaris & aset ONT

- [x] Master barang, stok masuk/keluar
- [x] Aset ONT: kode PREFIX-NNN, QC, kredensial superadmin terenkripsi
- [x] Potong stok otomatis dari work order
- [x] RAB → pembelian → stok masuk, peringatan stok menipis
- [x] Migrasi STOCK BARANG: skrip siap (dry-run), apply menunggu persetujuan

## Fase 5: NOC

- [x] Driver OLT ZTE C320/C300 (template, sesi CLI, parser, simulator)
- [x] Poller SNMP ZTE C320/C300: status ONU & redaman PON (perangkat lunak siap; verifikasi OID oleh NOC menunggu)
- [x] Pengumpulan traffic pelanggan dari MikroTik
- [x] Grafik traffic live
- [x] Alarm dengan korelasi root cause (ONU → ODP → RK → PON → OLT) (docs/alarm-noc.md; aktif bila poller NOC aktif)
- [x] Tiket otomatis & notifikasi grup WhatsApp NOC (pesan held selama kirim otomatis WhatsApp mati)
- [x] Dashboard bisnis & NOC dengan grafik
- [x] Provisioning ONU (pratinjau → eksekusi, default dry-run; live di OLT asli menunggu owner)
- [x] Remote ONU (reboot, ganti SSID/password WiFi) & PPPoE (default dry-run; live menunggu owner)

## Fase 6: Fitur lanjutan

- [x] Helpdesk / tiket dasar (SLA, WO gangguan)
- [x] Helpdesk lanjutan (tiket dari pelanggan via portal/WA): Inbox WhatsApp (docs/kotak-masuk-wa.md) dan Lapor gangguan di portal, satu tiket aktif per layanan
- [x] Portal pelanggan (mati bawaan; OTP WhatsApp atau tautan login dari staf; docs/portal-pelanggan.md)
- [x] Payment gateway QRIS / virtual account (simulator, Midtrans, Xendit; provider "none" bawaan; docs/payment-gateway.md)
- [x] GenieACS (TR-069) untuk ONT multi-merk (opsional, mati & hanya-baca bawaan; tugas tulis dry-run sampai liveWrites; panduan docs/genieacs.md)
- [x] Voucher hotspot (dry-run sampai router live; docs/hotspot-voucher.md)
- [x] Laporan lanjutan (pendapatan, piutang, churn, kinerja teknisi, keuangan, stok) dengan ekspor CSV/XLSX

## Fase 7: Kualitas & kesiapan go-live ✅

- [x] Uji E2E Playwright alur utama (CI) (docs/e2e.md)
- [x] QA tampilan di browser (desktop & HP) (docs/qa-tampilan.md)
- [x] Review keamanan menyeluruh + matriks hak akses (docs/keamanan.md)
- [x] Halaman Kesiapan Go-Live + skenario UAT + runbook cutover (docs/uat, docs/cutover.md)
- [x] Panduan pengguna per peran + menu Bantuan (docs/panduan)
- [x] Uji beban, latihan restore backup & preflight produksi (docs/performa.md, docs/backup-restore.md)
- [x] Stabilitas tes & perapian kode

## Deploy & operasional

- [x] Artefak deploy siap (Docker, Caddy, Cloudflare Tunnel, backup, hardening), belum dijalankan di server
- [x] Server Ubuntu 26.04 + Docker Compose produksi (27 Des 2026, semua service sehat; akses hanya loopback sampai NPM terhubung)
- [ ] HTTPS & akses luar: Cloudflare -> Nginx Proxy Manager -> server
- [x] Hardening: ufw, fail2ban, update keamanan otomatis (login SSH dengan key; `SSH_HARDEN` belum dinyalakan)
- [ ] Backup harian off-site + uji restore
- [ ] UAT bersama admin, kasir, teknisi & super admin

---

## Log progres

| Tanggal | Selesai |
|---|---|
| 14 Des 2026 | Fondasi: monorepo, database PostGIS + TimescaleDB, auth & RBAC, audit log, enkripsi kredensial |
| 14 Des 2026 | Topologi OLT/PON/area/RK/ODP, peta jaringan, ODP terdekat, Template Pesan, Pegawai, Pengaturan |
| 14 Des 2026 | Repo publik: data asli dibersihkan, CI + gitleaks + Dependabot + CodeQL aktif |
| 14 Des 2026 | Skrip migrasi topologi selesai: dry-run data asli lolos tanpa error (1 area, 1 RK, 5 ODP, 24 ID pelanggan) |
| 14 Des 2026 | Dependabot alert esbuild (GHSA-67mh-4wv8-2f99) ditutup |
| 14 Des 2026 | Data topologi asli dimigrasikan ke database lokal (1 OLT, 1 area, 1 RK, 5 ODP, 18 foto, 54 titik redaman) |
| 14 Des 2026 | Gelombang 1 (Pelanggan & layanan): daftar + filter, tambah pelanggan dengan pilih port ODP (ID diterbitkan otomatis), profil 360° (layanan, tagihan, perangkat, riwayat, lokasi), PPPoE terenkripsi, riwayat status/isolir |
| 14 Des 2026 | Gelombang 1 (Lead & Sales): papan kanban & tabel, form cepat sales dengan GPS, cek coverage ODP berport kosong (PostGIS, radius di Pengaturan), sales hanya melihat lead miliknya |
| 14 Des 2026 | Gelombang 1 (Upload foto & lampiran): penyimpanan lokal aman, foto diperkecil di browser, galeri di profil pelanggan, lead, RK & ODP; KTP hanya bisa dibuka admin |
| 14 Des 2026 | Gelombang 1 (WhatsApp): menu Pesan WhatsApp (log, tulis dari template, grup tujuan), worker antrean WAHA dengan batas harian & jeda acak, webhook status ber-HMAC; kirim otomatis mati secara bawaan |
| 14 Des 2026 | Gelombang 1: Driver MikroTik (RouterOS API, TLS + pin sidik jari, PPPoE, isolir, traffic) dan driver OLT ZTE C320/C300 (template provisioning, sesi telnet/SSH, parser, peta OID SNMP); keduanya default dry-run dan dites ke simulator lokal |
| 14 Des 2026 | Gelombang 1 (Artefak deploy produksi): Dockerfile, compose produksi, Caddy, Cloudflare Tunnel, setup server Ubuntu, backup restic + uji restore, rotasi kunci enkripsi, panduan `docs/deploy.md` (belum dijalankan di server) |
| 14 Des 2026 | Gelombang 1: Skrip migrasi pelanggan, layanan & ONU (`migrate:sheets customers`) dengan dry-run & laporan per sel; apply menunggu persetujuan |
| 14 Des 2026 | Gelombang 1 (Review & perbaikan): 18 temuan diperbaiki; semua tes lulus (core 125, waha 16, mikrotik 148, zte 98, db 10, migrasi 70, worker 21, API 187) dan CI hijau |
| 14 Des 2026 | Valkey 9.2 dipakai di dev, produksi & CI; tes worker & API lulus terhadap Valkey 9 |
| 14 Des 2026 | Data pelanggan asli dimigrasikan ke database lokal: 24 pelanggan (19 aktif, 2 FASUM, 3 menunggu pemasangan), 23 ONU, 117 foto, 46 titik redaman; 0 error, 5 peringatan data sheet |
| 14 Des 2026 | Gelombang 2 (Work order): RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus) dan konversi lead menjadi WO PSB |
| 14 Des 2026 | Gelombang 2 (Kasir & billing): pembayaran, nominal & jatuh tempo otomatis, kuitansi |
| 14 Des 2026 | Gelombang 2 (Integrasi MikroTik): secret PPPoE, isolir & buka isolir manual lewat antrean, rekonsiliasi & adopsi secret, verifikasi tulis ketat; default dry-run |
| 14 Des 2026 | Gelombang 2 (Keuangan): buku kas per akun, setoran kasir, fee PSB/AE, cashback, kasbon, laporan |
| 14 Des 2026 | Gelombang 2 (Inventaris): master barang, stok masuk/keluar, aset ONT (kode PREFIX-NNN, QC, kredensial terenkripsi), RAB, pembelian & peringatan stok menipis |
| 14 Des 2026 | Gelombang 2 (Poller NOC): status ONU, redaman PON & pengumpulan traffic pelanggan (nonaktif bawaan, OID menunggu verifikasi) |
| 14 Des 2026 | Gelombang 2 (Editor peta): pilih koordinat langsung di peta pada form RK/ODP, gambar & edit jalur kabel |
| 14 Des 2026 | Gelombang 2 (Keputusan owner): hak akses sales/kasir, password PPPoE unik, mode isolir manual/otomatis + tunda isolir, SSID hotspot |
| 14 Des 2026 | Gelombang 2 (Deploy on-prem): Nginx Proxy Manager, backup harian ke NAS, notifikasi reboot ke NOC |
| 14 Des 2026 | Gelombang 2: Skrip migrasi pembayaran, buku kas & stok (dry-run; apply menunggu persetujuan) |
| 14 Des 2026 | Gelombang 2: Review & perbaikan, semua tes lulus (core 293, api 497, mikrotik 196, zte 102, worker 48, poller 30, migrasi 164) |
| 14 Des 2026 | Migrasi ulang pelanggan (`--apply --update`) ke database lokal: 3 WO pasang baru menjadi aktif sejak tanggal PSB; kini 24 layanan aktif (2 FASUM), 0 error |
| 15 Des 2026 | Gelombang 3 (PWA teknisi): submit hasil WO dari HP (foto, GPS, redaman, material, SN ONT), draf & antrean kirim offline, data lokal terikat ke pemilik akun |
| 15 Des 2026 | Gelombang 3 (Validasi super admin dengan checklist kelengkapan): aktivasi otomatis (pelanggan aktif, pembayaran pertama, secret PPPoE, fee, pesan AKTIVASI) dan potong stok dari WO |
| 15 Des 2026 | Gelombang 3: Job harian isolir & reminder H-n (mode isolir tetap manual; kandidat dihitung, pesan held) |
| 15 Des 2026 | Gelombang 3: Halaman isolir untuk pelanggan (listener khusus, Cek tagihan publik dengan batas laju) |
| 15 Des 2026 | Gelombang 3 (Helpdesk): tiket dengan SLA, komentar, lampiran, WO gangguan, pesan TIKET_DIBUAT/TIKET_SELESAI |
| 15 Des 2026 | Gelombang 3: Provisioning ONU & remote ONU (reboot, WiFi) + rotasi password PPPoE (ONU lalu router); default dry-run, live per OLT |
| 15 Des 2026 | Gelombang 3: Dashboard bisnis & NOC dengan grafik, grafik traffic live |
| 15 Des 2026 | Gelombang 3: Skrip migrasi lead & work order terbuka (dry-run; apply menunggu persetujuan) |
| 15 Des 2026 | Gelombang 3: Review & perbaikan 14 temuan; semua tes lulus (api 678+, core 382, web 102, worker 110, zte 117, migrasi 200) |
| 15 Des 2026 | Gelombang 4 (Alarm NOC): debounce, korelasi root cause ONU → ODP → RK → PON → OLT, tiket otomatis (saluran alarm), notifikasi grup NOC, halaman Alarm + lencana, status alarm di peta |
| 15 Des 2026 | Gelombang 4 (Inbox WhatsApp): pesan masuk WAHA, balas lewat outbox, tautkan pelanggan, buat tiket, balasan otomatis kata kunci (mati bawaan), retensi |
| 15 Des 2026 | Gelombang 4 (Portal pelanggan): login OTP/tautan sekali pakai, riwayat & kuitansi, lapor gangguan, ganti WiFi (dry-run), Bayar online |
| 15 Des 2026 | Gelombang 4 (Payment gateway QRIS/VA): webhook bertanda tangan & idempoten, tinjauan, rekonsiliasi harian; tombol Bayar online di /isolir dan /cek-tagihan bila aktif |
| 15 Des 2026 | Gelombang 4 (Voucher hotspot MikroTik): batch, cetak A4 dengan QR, penjualan idempoten + kas, sinkron router dry-run |
| 15 Des 2026 | Gelombang 4 (GenieACS TR-069, opsional): sinkron perangkat, refresh/reboot/ganti WiFi dry-run, profil compose `acs` |
| 15 Des 2026 | Gelombang 4: Laporan lanjutan (pendapatan, piutang, pelanggan, operasional, keuangan, inventaris) + ekspor CSV/XLSX beraudit |
| 15 Des 2026 | Gelombang 4: Kunci sesi OLT lintas proses (Valkey) + penyapu aksi OLT macet, alat parallel run `migrate:sheets compare` |
| 15 Des 2026 | Gelombang 4: Integrasi 8 paket (migrasi 0018–0023); semua tes lulus (api 906, core 567, worker 208, mikrotik 206, migrasi 218, zte 117, web 108, genieacs 44, poller 43, payment-gateway 20, waha 21, db 10) |
| 15 Des 2026 | Gelombang 4: Review & perbaikan; semua tes lulus (api 912, core 568, worker 215, web 110, migrasi 220) dan gelombang 4 ditutup |
| 17 Des 2026 | Gelombang 5: Stabilitas tes (akar masalah tes flaky diperbaiki, 3 putaran penuh berturut-turut hijau), inti tiket bersama API & worker di `@omvi/db`, void kasir membalik biaya gateway |
| 17 Des 2026 | Gelombang 5 (Review keamanan): 15 temuan diperbaiki (CSRF, pembatas login, kebijakan password, eskalasi hak admin, PATCH parsial, SSRF, log tanpa data pribadi), matriks otorisasi semua route |
| 17 Des 2026 | Gelombang 5: Uji beban 2.000/10.000 pelanggan, latihan restore, preflight produksi, status antrean di Status Server, ID permintaan di log |
| 17 Des 2026 | Gelombang 5: Kesiapan Go-Live, UAT per peran, runbook & checklist cutover; panduan pengguna per peran + menu Bantuan |
| 17 Des 2026 | Gelombang 5: QA tampilan di browser (desktop & HP, 7 peran) dan uji E2E Playwright 12 alur utama + CSP produksi; JIT zod dimatikan di aplikasi staf agar patuh CSP |
| 17 Des 2026 | Gelombang 5: Integrasi 7 paket (tanpa migrasi baru); semua tes lulus (api 1048, core 628, worker 218, migrasi 220, mikrotik 207, web 195, zte 117, genieacs 44, poller 43, payment-gateway 22, waha 21, load-test 18, db 14) dan E2E 24 tes hijau |
| 17 Des 2026 | Gelombang 5 ditutup: semua gelombang pengembangan selesai (Fase 7 selesai, 65/71 item); sisa pekerjaan milik owner: deploy, parallel run, UAT, cutover |
| 17 Des 2026 | Gelombang 6 - keputusan owner diterapkan: semua jawaban pertanyaan #35-#155 dipindah ke "Sudah diputuskan"; yang mengubah kode, konfigurasi atau dokumen sudah dikerjakan |
| 17 Des 2026 | Gelombang 6 - Password PPPoE bersama untuk semua pelanggan (#40a, mengganti #3); rotasi & "Buat ulang password" dinonaktifkan di mode bersama, peringatan Kesiapan Go-Live untuk layanan berbeda |
| 17 Des 2026 | Gelombang 6 - Hak akses: menu Pegawai/Template/Pengaturan disembunyikan untuk kasir/sales/teknisi, `GET /api/settings` hanya admin & NOC, akun owner hanya diubah owner, password staf min. 8, batas login 20 gagal per jam |
| 17 Des 2026 | Gelombang 6 - Penagihan & WhatsApp: kirim otomatis sejak H0, template REMINDER_H0, isolir otomatis jadwal 00:10, pesan Ditahan basi dibatalkan otomatis, balasan kata kunci tetap mati |
| 17 Des 2026 | Gelombang 6 - Keuangan: koreksi jatuh tempo layanan, alamat & logo di kuitansi, batas persetujuan RAB admin, kasir tanpa laba rugi, tautkan fee/kasbon lama dari Buku Kas, halaman kelola paket |
| 17 Des 2026 | Gelombang 6 - NOC & lapangan: NOC lihat MRR/tunggakan & foto WO, pin sidik jari TLS poller, batas grafik live & batas tulis router di Pengaturan, sapuan aksi OLT 5/15 menit, satu saklar dry-run OLT, kasir buat WO gangguan dari tiket |
| 17 Des 2026 | Gelombang 6 - UX: dialog konfirmasi/prompt aplikasi menggantikan semua kotak bawaan browser, label "Ubah jalur kabel", tombol Panduan di PWA teknisi, pemindai SN di Safari iOS |
| 17 Des 2026 | Gelombang 6 - Infra: Postgres/Valkey/WAHA dikeraskan, password Valkey, WAHA dikunci versi + digest, Actions dikunci per SHA, panduan deploy & cutover diperbarui |
| 17 Des 2026 | Gelombang 6 - Ditutup: tes lulus (api 1134, worker 225, poller 46, migrasi 222, load-test 18), tanpa migrasi baru; sisa pertanyaan terbuka #46, #94 dan #156-#174 |
| 24 Des 2026 | Gelombang 7 (tampilan baru) - perbaikan gerbang akhir: label bidang terlihat dan FilterBar membungkus, landmark kaki di semua layar (HP, teknisi, login), kepala kuitansi A5 tanpa tabrakan logo, atribusi peta, bilah Proses kasir di HP, h1 halaman tidak ditemukan, Jalur serat di detail alarm, registri ikon, halaman publik tanpa barel kit (JS /isolir +16,9% menjadi +9,5%, CSS +26% menjadi +20,1%); pertanyaan terbuka baru #175 dan #176 |
| 25 Des 2026 | Gelombang 7 (tampilan baru) - perbaikan gerbang akhir putaran kedua: kotak logo kuitansi A5 dan 58 mm berukuran tetap (CLS kuitansi kasir dan portal 0,155 dan 0,121 menjadi 0 di lab), galat ACS tanpa bilah Mode (CLS lab 0,103 menjadi 0,069), hitungan Pegawai dan daftar pelanggan tanpa lompatan saat galat, kolom pencarian tab Online tidak lagi 125 px di HP, tautan pelanggan di detail alarm 44 px, h1 pada galat detail lead/WO/tiket, halaman portal tidak dikenal, placeholder pencarian yang tidak terpotong, crawler (portal pelanggan kedua, dialog dengan axe dan target sentuh, jawaban validasi klik), alasan ukuran dan lapisan di design-system.md; jalur publik masih di atas +5% (menunggu keputusan #175) |
| 25 Des 2026 | Gelombang 7 (tampilan baru) - gerbang akhir (antislop, laporan penuh) selesai dengan putusan GAGAL pada tiga butir: bobot jalur publik R-40 (JS +9,3% sampai +11,3%, CSS +20,1%, batas +5%, menunggu #175), klaim label "Baru" pada alarm di dokumen desain, dan lima ketidakcocokan kecil dokumen dengan kode (V4-19 sampai V4-23). Butir lain lulus: penutupan sapuan tombol 909 entri tanpa yang belum terpetakan (crawler 828, E2E 65, UAT 16), E2E dan CI hijau, kontras dan sasaran sentuh, cetak, PWA, kaca. Daftar UAT manual untuk owner di laporan; 15 pertanyaan desain baru #177 sampai #191. Belum digabung ke `main`. Laporan: [docs/redesign-delivery-gate.md](docs/redesign-delivery-gate.md) |
| 25 Des 2026 | Gelombang 7 (tampilan baru) - penutupan gerbang akhir: owner menerima kenaikan bobot jalur publik (#175, pengecualian R-40), klaim label "Baru" dihapus dan lima ketidakcocokan dokumen (V4-19 sampai V4-23) disunting; putusan akhir lulus dengan satu pengecualian owner, `wave-7` digabung ke `main` |
| 27 Des 2026 | Keputusan owner #46 (NAS lewat SFTP), #156 (owner untuk semua peran), #177 sampai #191 (kecuali #187 yang ditampung) dicatat; #94 diizinkan, menunggu OLT dan ONU uji. Deploy: server produksi (container LXC) dipersiapkan, aplikasi di `/var/www/html/omvi`, stack berjalan sehat dengan akses hanya loopback, pemantau reboot terpasang, kunci SSH backup dibuat. Tiga cacat infra diperbaiki: `setup.sh` berhenti di LXC, `reboot-watch.sh` tanpa bit eksekusi, dan listener isolir menjawab 200 kosong untuk path selain `/isolir` (semuanya kini dijaga tes). Service worker portal (#177) selesai dan terverifikasi di PR #6, menunggu OK merge. Menunggu owner: domain, IP NPM, NAS, `vm.overcommit_memory` di host, email akun owner |
| 27 Des 2026 | Deploy lanjutan: domain sementara, dua akun owner, dan sisi server untuk Nginx Proxy Manager terisi dan teruji (200 dengan TLS valid lewat domain). Owner menyetujui PR #6: service worker portal digabung dan terpasang. NAS belum siap, dan owner memutuskan impor data tidak menunggu NAS (pengaman: `pg_dump` manual dulu); tes ZTE (#94) menunggu impor pelanggan selesai. Bug visual saat scroll di Pengaturan ditemukan akarnya (teks `sr-only` lolos dari `<main>` yang tidak berposisi sehingga dokumen ikut bisa digulir dan menggeser seluruh kerangka; bukan soal efek kaca atau GPU), diperbaiki dengan satu kelas `relative` di PR #8 beserta tes penjaga dan spec E2E 15, lalu terpasang di server. Menu Impor Data di web (unggah xlsx, simulasi, simpan) sedang dikerjakan |
| 28 Des 2026 | Menu Impor Data selesai dan terpasang di server (PR #9): unggah export `.xlsx`, simulasi per langkah, simpan dengan konfirmasi bertingkat, dan Bandingkan; kunci penyimpanan bawaan terkunci. Logika dipakai ulang dari CLI lewat paket baru `@omvi/sheet-import` (CLI tetap sama, dijaga tes golden). Lima verifikator independen lulus setelah satu putaran perbaikan, CI hijau (API 1207, web 823, core 672, sheet-import 287, E2E, gitleaks, CodeQL). Pembaca berkas terbukti berjalan di kontainer API produksi yang dikeraskan. Cacat lama ikut diperbaiki: Bantuan di image produksi tanpa teks panduan. Pertanyaan baru #192 sampai #195 (aturan kunci, timpa, batas baris, sesi berkas) memakai pilihan paling aman sementara |
| 28 Des 2026 | Bug Pengaturan diperbaiki dan terpasang (PR #11): tulisan "Perubahan belum disimpan" tidak hilang setelah simpan karena jsonb Postgres mengacak urutan kunci sedangkan kartu membandingkan teks JSON. Pembandingnya kini `sameJson` (isi, bukan urutan) di sembilan kartu, ada uji reproduksi dan penjaga sumber. Owner memberi OK merge dan deploy; CI hijau, bundel produksi memuat perbaikan, semua layanan sehat. Owner juga bertanya cara tes koneksi OLT: sudah ada di Provisioning ONU > OLT & mode (baca saja, boleh saat dry-run); jangkauan jaringan server ke OLT belum diperiksa |
