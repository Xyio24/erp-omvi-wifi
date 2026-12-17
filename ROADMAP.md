# Roadmap & Progres OMVI ERP

Dokumen ini diperbarui setiap kali satu tugas selesai, jadi progres bisa dipantau dari sini atau dari
[riwayat commit](https://github.com/Xyio24/erp-omvi-wifi/commits/main).

**Terakhir diperbarui:** 17 Desember 2026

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
| – | Deploy & operasional | ██░░░░░░░░ 16% | 1/6 |
| | **Total** | █████████░ **91%** | **65/71** |

## Sedang dikerjakan

Tidak ada gelombang pengembangan berikutnya. Semua gelombang pengembangan (1-5) sudah selesai dan digabung;
langkah selanjutnya milik owner, berurutan:

1. Siapkan server & prasyarat ([docs/deploy.md](docs/deploy.md), [Prasyarat sebelum go-live](#prasyarat-sebelum-go-live)).
2. Parallel run 1 siklus tagihan ([docs/parallel-run.md](docs/parallel-run.md)).
3. UAT per peran ([docs/uat/](docs/uat/README.md)).
4. Cutover mengikuti [docs/cutover.md](docs/cutover.md).

Ringkasan gelombang yang sudah selesai ada di [Log progres](#log-progres).

## Butuh keputusan Anda

Pertanyaan yang muncul selama pengerjaan dikumpulkan di sini. Selama belum diputuskan,
dipakai pilihan paling aman (fitur nonaktif / dry-run).

| # | Pertanyaan | Sementara dipakai |
|---|---|---|
| 35 | Versi image WAHA dikunci ke versi tertentu? | `latest` lewat variabel `WAHA_IMAGE`; panduan menyarankan dikunci |
| 37 | Jalankan migrasi pembayaran, buku kas & stok (`--apply`) ke database lokal? | Baru dry-run, belum disimpan |
| 38 | Aktifkan poller NOC ke OLT & MikroTik asli (SNMP read-only)? Interval bawaan (ONU 60 dtk, redaman 300 dtk, traffic 300 dtk, 2 perangkat bersamaan) sudah sesuai, dan aktif otomatis di produksi setelah verifikasi? | Poller nonaktif; diaktifkan manual di Pengaturan > Poller NOC |
| 39 | Sales perlu melihat tagihan di profil pelanggan? | Sales tidak melihat tagihan, riwayat isolir, lampiran & audit |
| 40 | Admin perlu bisa melihat password PPPoE (bukan hanya membuat ulang)? Password manual hanya owner/super admin | Admin hanya membuat ulang; dibuka owner/super admin/NOC (diaudit) |
| 41 | Aturan tunda isolir sesuai: maksimal 60 hari, alasan wajib, hanya layanan aktif non-FASUM, hilang otomatis saat status berubah? | Ya, seperti itu |
| 42 | Nomor WhatsApp admin untuk SSID hotspot belum diisi; mohon isi di Pengaturan > Perusahaan. Format nomor 62812... (bukan 0812...) setuju? | SSID `OMVI-62812...`; kosong berarti `OMVI` dengan peringatan |
| 43 | Perlu toleransi hari sebelum isolir otomatis (graceDays)? | 0 hari, hanya berlaku di mode otomatis |
| 44 | Berapa alamat IP NPM di LAN (untuk `TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`)? | Semua 127.0.0.1: sumber lain ditolak sampai IP NPM diisi |
| 45 | Apakah NPM sudah memulihkan IP asli klien dari Cloudflare? | Ya (lewat X-Forwarded-For); `CLIENT_IP_HEADER` bisa diganti, lihat `docs/deploy.md` |
| 46 | NAS kantor memakai SFTP, NFS, atau SMB? Apa path/host-nya? | Dua opsi didokumentasikan di `backup.env.example`; belum ada yang aktif |
| 47 | Apa chat ID grup WhatsApp NOC (`noc_group`) untuk notifikasi reboot? | Memakai pengaturan yang ada; bila kosong notifikasi dilewati, banner di aplikasi tetap muncul |
| 48 | Jendela reboot 02:30-05:00 WIB sesuai, dan perlu layanan lain (selain backup) yang menunda reboot? | 02:30 WIB selama 150 menit; ditunda saat backup berjalan; bisa diubah di `host.env` |
| 49 | Setelah WO PSB dibatalkan, lead kembali Dijadwalkan (bukan Dibatalkan)? | Kembali Dijadwalkan; ID pelanggan yang sudah terbit tidak dipakai ulang |
| 50 | NOC perlu boleh mengunggah foto ke WO gangguan? | Tidak diubah |
| 51 | Seed dijalankan ulang saat deploy produksi agar template WO_UMUM & setting work_orders terbuat? | Tidak otomatis; seed idempoten, dijalankan integrator |
| 52 | Pembayaran tunai ke akun kas tunai bersama atau laci kas per kasir? | Satu akun kas tunai bersama; rekap setoran per kasir |
| 53 | Pembayaran hasil migrasi tidak bisa dibatalkan (void) dari ERP; koreksi lewat edit jatuh tempo manual. Sesuai? | Ya, tidak bisa di-void |
| 54 | Kuitansi perlu alamat kantor dan logo? | Tanpa alamat & logo (pengaturan company belum punya kolom alamat) |
| 55 | Perlu tombol adopsi massal secret hasil migrasi? | Tidak; adopsi per baris di Rekonsiliasi dengan pratinjau selisih |
| 56 | Batas tulis per router 60 perintah/menit sesuai? | 60/menit, antre maksimal 15 detik lalu job dicoba ulang |
| 57 | Password PPPoE di ERP untuk pelanggan migrasi sama dengan yang di router? | Sinkron biasa tidak menimpa password secret yang ada; ditulis hanya saat diganti di ERP atau dicentang manual |
| 58 | Kapan router pertama boleh diberi izin live? Perlu daftar periksa tambahan di luar `docs/mikrotik.md`? | Dry-run global menyala; live per router dinyalakan owner setelah prasyarat siap |
| 59 | Berapa nominal fee PSB, fee AE dan cashback (Pengaturan > Fee & cashback)? | Semua 0; fee dicatat otomatis setelah diisi, atau manual di tab Fee & Cashback |
| 60 | Kasir boleh melihat laba rugi dan arus kas per kategori? | Tidak; kasir hanya rekening koran & setoran kasir |
| 61 | Kasbon dihitung sebagai biaya di laba rugi? | Tidak; kasbon piutang pegawai, hanya potongan dari fee yang jadi beban fee |
| 62 | Siapa yang mengecek & mengategorikan baris kas hasil migrasi yang ditandai perlu dicek, dan kapan? | Admin lewat filter Perlu dicek di Buku Kas; tanpa pemetaan otomatis |
| 63 | Pembatalan/penghapusan baris RAB diganti dialog khusus? | Tetap prompt/confirm bawaan browser |
| 64 | Admin juga boleh menyetujui RAB? | Hanya owner/super admin yang menyetujui |
| 65 | Siapa di NOC yang menjalankan verify-snmp dan menandai profil verified? Perlu form di web? | Lewat `PUT /api/settings/noc_snmp_profile` (owner/super admin); belum ada form |
| 66 | Poller untuk router MikroTik dengan sertifikat self-signed perlu didukung (pin sidik jari di data perangkat)? | Belum; router TLS divalidasi dengan CA standar |
| 67 | Teknisi boleh menggambar/mengubah jalur kabel? | Hanya admin & NOC; peran lain hanya membaca |
| 68 | Penautan baris fee/kasbon di buku kas ke pegawai: kasus mana yang dipakai (di data asli tidak ada nama yang cocok persis)? | Hanya kecocokan yakin (persis/salah ketik ringan); selebihnya label teks |
| 69 | Password superadmin ONT hasil migrasi dirotasi setelah migrasi atau dipakai apa adanya? | Disimpan apa adanya (terenkripsi); tanpa rotasi otomatis |
| 71 | Jalankan migrasi lead & work order terbuka (`--apply`) ke database `omvi`? Export saat ini hanya 2 lead dan 0 WO terbuka | Baru dry-run, belum disimpan |
| 72 | Aktifkan mode live OLT (provisioning & remote ONU ke OLT asli)? | Dry-run global menyala; live per OLT dinyalakan owner setelah uji dengan satu ONU |
| 73 | Admin boleh ikut memvalidasi WO secara default? | Hanya super admin (owner selalu boleh); admin dicentang manual di Pengaturan > Work Order |
| 74 | Perlu field Tanggal pemasangan di form PWA teknisi? | Hanya di schema & panel validator; tanpa isian dipakai tanggal validasi (WIB) |
| 75 | Pembayaran pertama PSB dengan tanggal pasang lampau dicatat bertanggal pasang (12:00 WIB), jatuh tempo = tanggal pasang + siklus. Setuju? | Ya, dibackdate ke tanggal pasang |
| 76 | Cabut layanan dengan SN ONT berbeda dari yang terpasang: perlu blokir validasi? | Tidak diblokir; ditandai "Perlu ditinjau" di timeline |
| 77 | Foto WO yang ditautkan ke pelanggan/layanan/RK/ODP disalin sebagai berkas baru. Cukup? | Disalin; berkas asli di WO tetap utuh |
| 78 | Pesan AKTIVASI dibuat saat validasi walau kirim otomatis WhatsApp mati? | Ya, status held, dikirim manual lewat wa.me/salin |
| 79 | Draf, foto lokal & kiriman tertunda di HP dihapus otomatis setelah beberapa hari? | Tidak; hanya manual (menu Antrean) atau saat keluar akun |
| 80 | Teknisi memakai iPhone? Safari tanpa Background Sync & pemindai barcode | SN diketik manual, antrean terkirim saat aplikasi dibuka; Android Chrome fitur penuh |
| 81 | Teknisi perlu bisa menarik kiriman sebelum divalidasi? | Tidak; hanya admin yang mengembalikan WO untuk revisi |
| 82 | Job isolir langsung jalan setelah mode diubah ke Otomatis? | Mode tetap Manual; job hanya menghitung kandidat, isolir lewat tombol di menu Penagihan |
| 83 | Reminder offset selain H-2/H-1 perlu template generik baru? | Offset 2+ pakai REMINDER_H2, offset 1 dan 0 pakai REMINDER_H1 |
| 84 | Tagihan tertunggak (laporan umur isolir, halaman isolir, dashboard) dihitung satu periode harga paket per layanan, bukan akumulasi bulan menunggak. Sesuai? | Satu periode per layanan (prabayar bergulir) |
| 85 | Pesan reminder & ISOLIR dari job berstatus held saat WhatsApp otomatis mati. Cukup? | Held dengan alasan "kirim otomatis mati", tetap bisa dikirim manual |
| 86 | Rentang IP PPPoE pelanggan & IP LAN ERP untuk listener isolir (`PUBLIC_ISOLIR_TRUSTED_NETS`, `ISOLIR_ALLOWED_NETS`, `ISOLIR_BIND`) belum diisi; mohon isi saat deploy | Kosong: halaman isolir generik, listener :8082 hanya dari 127.0.0.1 |
| 87 | Rekening bank & e-wallet mana yang tampil di halaman publik? | Kosong; pelanggan diminta menghubungi admin sampai diisi di Pengaturan > Cara pembayaran |
| 88 | Cek tagihan (ID pelanggan + 4 digit akhir HP) boleh dibuka dari domain publik lewat Cloudflare/NPM? | Boleh, batas laju ketat per IP & per ID; bisa dimatikan di NPM dengan memblokir `/cek-tagihan` dan `/api/public` |
| 89 | Komentar "untuk pelanggan" di tiket perlu tombol kirim manual (wa.me/salin)? | Hanya ditandai; pesan ke pelanggan hanya TIKET_DIBUAT & TIKET_SELESAI |
| 90 | Kasir boleh membuat WO gangguan dari tiket? | Tidak (403); admin, NOC, super admin, owner boleh |
| 91 | SLA tiket berhenti saat status Menunggu pelanggan? | Tidak berhenti; berjalan 24 jam sejak dibuat/dibuka lagi |
| 92 | Teknisi boleh berkomentar/melampirkan pada tiket yang tertaut ke WO miliknya? | Hanya membaca; catatan lapangan lewat hasil kerja WO |
| 93 | Pesan TIKET_DIBUAT/TIKET_SELESAI aktif secara bawaan di form tiket? | Aktif bawaan, tetap manual selama kirim otomatis mati; bisa dimatikan per tiket |
| 94 | Sintaks CLI ZTE untuk ganti WiFi, reboot ONU & `show onu running config` perlu diverifikasi di OLT C320 asli. Kapan boleh tes di 1 ONU uji? | Dry-run saja; live OFF di semua OLT sampai owner mengetes |
| 95 | Mode live butuh dua pengaturan global dimatikan (`zte.dryRun`, `provisioning.dryRun`) plus saklar per OLT. Cukup satu global? | Tetap dua global + satu per OLT, semua dry-run |
| 96 | Rotasi password PPPoE nyata hanya jalan bila OLT & router sama-sama live; selain itu disimulasikan. Setuju? | Ya; tidak pernah mengubah ONU saja atau router saja |
| 97 | Tombol "Buat ulang password" lama di profil pelanggan dihapus atau digabung dengan rotasi baru? | Dibiarkan berdampingan |
| 98 | Setelah provisioning, aset ONU (`onu_devices`) dihubungkan otomatis ke layanan? | Tidak; diisi manual lewat inventaris |
| 99 | Redaman dari OLT mengisi WO stage2 hanya bila teknisi belum mengisi. Sesuai? | Ya; angka teknisi diutamakan, redaman OLT tetap disimpan |
| 100 | Kasir boleh melihat laba kas & saldo kas di dashboard? | Tidak; kasir hanya pendapatan, MRR, tunggakan |
| 101 | NOC boleh melihat nominal uang (MRR, tunggakan) di dashboard? | Tidak; hanya hitungan pelanggan & jaringan |
| 102 | Baseline redaman ONU memakai pengukuran instalasi tertua (install, teknisi, migrasi). Data migrasi sebaiknya tidak dipakai? | Tetap dipakai sebagai cadangan terakhir |
| 103 | Batas grafik live (3 per pengguna, 30 total, 5 menit) perlu bisa diatur di Pengaturan? | Tetap konstanta di kode |
| 104 | Status lead hasil migrasi tanpa kecocokan: Dijadwalkan bila tanggal request belum lewat, selain itu Baru. Sesuai? | Pakai aturan tanggal request |
| 105 | Lead yang cocok dengan pelanggan hasil migrasi otomatis "Jadi pelanggan" hanya untuk kecocokan yakin. Sesuai? | Ya; yang meragukan tidak ditautkan, hanya peringatan di laporan |
| 106 | WO RK/ODP terbuka hasil migrasi berstatus Ditugaskan tanpa dispatch WhatsApp. Perlu dispatch otomatis? | Tidak; dikirim manual dari menu Work Order |
| 107 | Payment gateway: provider mana (Midtrans atau Xendit) dan atas nama siapa akunnya? Kunci sandbox sudah siap? | Provider "Tidak dipakai"; adapter Midtrans & Xendit siap, simulator untuk uji (ditolak di production); aktif setelah owner mengisi kunci di Pengaturan |
| 108 | Akun kas mana yang menerima pencairan dana gateway? | Belum diisi; gateway tidak bisa dipakai sebelum owner memilih akun kas bank/e-wallet |
| 109 | Biaya admin untuk pelanggan dan biaya provider per kanal? Masa berlaku QR/VA? | Biaya admin Rp 0, biaya provider tidak dicatat; berlaku 1440 menit |
| 110 | Pembayaran masuk setelah kedaluwarsa langsung diposting? Refund cukup manual lewat dashboard provider? | Diposting; bila periode sudah dibayar di kasir masuk Tinjauan untuk refund manual |
| 111 | Pilihan jumlah bulan di Bayar online (portal)? | 1, 2, 3, 6 atau 12 bulan; nominal akhir ditentukan gateway |
| 112 | Login portal pelanggan: OTP WhatsApp atau tautan login dari admin? Siapa boleh membuat tautan? | Keduanya tersedia; selama kirim otomatis mati hanya tautan lewat wa.me (tanpa OTP). Pembuat tautan: admin, kasir, owner, super admin |
| 113 | Setelah /portal dibuka lewat NPM, halaman staf dikunci ke LAN/VPN sementara portal terbuka? | Belum dipisah; portal ikut host ERP, opsi pemisahan per path di docs/portal-pelanggan.md |
| 114 | Tiket otomatis dari alarm: level apa dan setelah berapa menit? Ditutup otomatis saat pulih? ONU tunggal dibuatkan tiket? | ODP/RK/PON/OLT setelah 5 menit; ONU tunggal tidak; tiket tidak ditutup otomatis (autoResolveTicket=false) |
| 115 | Ambang korelasi alarm 80% (min. 2 ONU aktif), debounce 2 siklus naik/pulih, jeda notifikasi 15 menit, digest bila 3 alarm atau lebih? | Dipakai sebagai default; bisa diubah di Pengaturan > Alarm NOC |
| 116 | Chat ID grup NOC (`noc_group`) sudah siap diisi untuk notifikasi alarm? | Belum diisi: notifikasi dilewati; auto-send mati sehingga pesan berstatus held |
| 117 | Balasan otomatis WhatsApp (kata kunci TAGIHAN/GANGGUAN) diaktifkan? Balasan staf berstatus held atau manual? | Mati, pesan masuk hanya di Inbox; balasan staf manual (wa.me/salin) selama kirim otomatis mati |
| 118 | Balasan otomatis boleh memakai pelanggan yang ditautkan manual walau nomor berbeda? Lama simpan pesan? | Ya, tautan manual dianggap pasti; nomor ganda tanpa tautan tidak pernah mendapat data. Disimpan 12 bulan (inbox.retentionMonths) |
| 119 | Pasang server GenieACS (TR-069)? Jaringan ONT mana yang boleh menjangkau CWMP (7547)? | Opsional, mati (profil compose `acs`); ACS_CWMP_BIND=127.0.0.1 sampai IP diisi dan firewall diatur |
| 120 | Kapan `liveWrites` GenieACS (reboot, ganti WiFi sungguhan) boleh dinyalakan? Boleh satu kali baca-saja pada satu ONT uji untuk verifikasi nama parameter? | liveWrites=false (dry-run); ganti WiFi tetap lewat OLT; peta parameter dari dokumentasi TR-098/TR-181, belum ada ONT nyata disentuh |
| 121 | Image GenieACS dibangun sendiri dari npm `genieacs@1.2.13` saat deploy, atau image pihak ketiga? | Dibangun sendiri dengan versi dikunci, read_only/cap_drop |
| 122 | Profil & harga voucher hotspot? Komisi reseller? Boleh jual voucher yang belum tersinkron ke router? | Belum ada profil (diisi owner); komisi 0%; voucher belum tersinkron tidak boleh dijual (allowSaleUnsynced=false) |
| 123 | Siapa boleh mengubah Pengaturan > Hotspot, seberapa sering worker membaca pemakaian voucher, dan kapan mode live dinyalakan? | Owner/super admin; tiap 10 menit per router (0 = mati); tetap dry-run sampai owner menyalakan live (docs/hotspot-voucher.md) |
| 124 | Nilai stok dihitung dari harga penerimaan RAB terakhir per barang. Sudah benar, atau perlu harga rata-rata/manual? | Harga penerimaan RAB terakhir; barang tanpa riwayat harga tidak dinilai |
| 125 | Laporan: piutang perlu akumulasi seluruh bulan tertunggak? Sales perlu laporan sendiri? | Tidak (satu periode per layanan, #84); sales tidak punya laporan, admin/kasir/NOC sesuai bagian dashboard |
| 126 | Selama parallel run, pembayaran dicatat siapa dan di mana? Form Log Barang Keluar di sheet stok masih dipakai? | Disarankan kasir mencatat di ERP; Log Barang Keluar dikurangkan seperti migrasi stok (barang bernama unik) |
| 127 | Batas sapuan aksi OLT macet (running lebih dari 10 menit, queued lebih dari 30 menit) sesuai? | 10 dan 30 menit; aksi baca diulang maksimal 6 kali |
| 128 | Kebijakan password staf: minimal 10 karakter + daftar password lemah. Tetap, atau diubah? | 10-128 karakter, password umum ditolak; akun lama tidak terpengaruh sampai reset |
| 129 | Image `waha` dan `cloudflared` dikunci per digest saat go-live? | Belum dikunci (tag lewat variabel env) |
| 130 | `GET /api/settings` dibatasi hanya untuk peran yang membutuhkan? | Semua staf boleh membaca (sesuai keputusan keterbukaan data); rahasia tidak pernah dikirim |
| 131 | Pasang password Valkey di produksi (perubahan compose + env)? | Tanpa password; Valkey hanya di jaringan internal Docker |
| 132 | GitHub Actions dikunci per SHA? | Dikunci per versi mayor |
| 133 | Admin boleh mengubah data biasa milik akun owner? | Boleh, kecuali reset password dan menonaktifkan owner/super admin (ditolak) |
| 134 | Batas 50 percobaan login gagal per email per jam (plus 5 per email+IP per 15 menit) sesuai? | Ya, dipakai |
| 135 | Konfirmasi bayar (KONFIRMASI_BAYAR) gagal dibuat bila info rekening perusahaan kosong. Isi info rekening, atau buat variabel itu boleh kosong? | Pembayaran tetap tersimpan; konfirmasi tidak dibuat sampai info rekening diisi di Pengaturan > Perusahaan |
| 136 | Label tombol peta "Edit jalur kabel" diganti "Ubah jalur kabel"? | Label lama dipakai |
| 137 | Perlu tabel perubahan status ONU yang ditulis poller (perubahan skema) dan halaman daftar penagihan berhalaman sebelum pelanggan mendekati 10.000? | Belum; hitung dari sampel dengan cache 15 dtk (cukup untuk 2.000 pelanggan, lihat docs/performa.md) |
| 138 | Kapan UAT bersama tim dan parallel run 1 siklus tagihan dimulai, dan siapa penanggung jawab tiap peran? | Menunggu owner; skenario di docs/uat/ dan prosedur di docs/parallel-run.md |
| 139 | Siapa pemegang akun owner/super admin produksi dan salinan kunci enkripsi? | Owner; salinan `.env.production` & kunci disimpan di NAS sesuai prasyarat go-live |
| 140 | Tes API/worker dijalankan di CI dengan database dan Valkey khusus (bukan mesin dev bersama)? Saat mesin dev dipakai banyak agen, satu putaran penuh bisa 7-20 menit | Tidak ada perubahan CI; hanya catatan |
| 141 | Pembayaran gateway yang dibatalkan kasir: perlu pengingat/notifikasi otomatis agar dana pelanggan dikembalikan manual di dashboard provider? | Tidak ada notifikasi; masuk antrean Tinjauan dengan alasan "dibatalkan kasir", refund tetap manual |
| 142 | Postgres, Valkey dan WAHA tanpa `read_only`/`cap_drop`: dikeraskan setelah diuji di server asli? | Tidak diubah (R-05); hanya di jaringan internal tanpa port publik |
| 143 | Kapan latihan restore bulanan pertama dijalankan di server produksi, siapa pelaksananya, dan target RTO/RPO? | Usulan RTO < 1 jam dan RPO <= 24 jam di docs/backup-restore.md; jadwal & pelaksana belum ditetapkan |
| 144 | Preflight (`./infra/prod.sh preflight --strict`) jadi syarat wajib pada hari go-live dan sebelum deploy besar? | Disarankan di docs/deploy.md, tidak dipaksa |
| 145 | Paket (profil MikroTik, harga) belum punya halaman web, hanya lewat API. Perlu halaman kelola paket sebelum go-live? | Tidak; Kesiapan Go-Live menandai paket tanpa profil sebagai peringatan |
| 146 | Profil SNMP OLT terverifikasi belum punya kartu di Pengaturan; cukup lewat `PUT /api/settings/noc_snmp_profile`? | Tetap lewat API; Kesiapan Go-Live hanya membaca penandanya |
| 147 | Status sesi WAHA tidak dicek halaman Kesiapan Go-Live (agar tidak menghubungi layanan luar). Cukup bukti pesan terakhir terkirim? | Ya, tanpa kontak ke WAHA |
| 148 | Isolir otomatis dan WhatsApp otomatis tetap tidak dinyalakan saat cutover (WhatsApp bertahap mulai H+1 per template; isolir otomatis setelah satu siklus tagihan). Setuju? | Ya, sesuai keputusan owner (isolir & WhatsApp manual) |
| 149 | Migrasi produksi memakai container penerus socat + terowongan SSH karena Postgres produksi tidak dipublikasikan. Setuju, atau skrip migrasi dimasukkan ke image produksi? | socat+SSH sebagai opsi sementara, dilatih di salinan database (H-3); image tidak diubah |
| 150 | Panduan Teknisi ditautkan juga dari tab Akun di PWA (butuh Bantuan di cache offline)? | Tidak; teknisi membuka Bantuan lewat "Buka aplikasi lengkap" |
| 151 | Admin melihat panduan Kasir, Teknisi, NOC dan Sales di Bantuan. Sudah sesuai, atau hanya panduan Admin/CS? | Admin melihat panduan Admin/CS, Kasir, Teknisi, NOC, Sales; Owner & Super Admin hanya untuk owner/super admin |
| 152 | Panduan memuat nilai bawaan yang bisa berubah (SLA, jam reminder, radius coverage, jendela reboot, masa isolir). Siapa memperbarui panduan setelah pengaturan diubah? | Ditulis sebagai "bawaan"/"saat ini"; pembaruan manual lewat commit ke docs/panduan |
| 153 | Menu Pegawai & Akses, Template Pesan dan Pengaturan disembunyikan untuk kasir/sales/teknisi (kini tampil hanya-baca)? | Tetap tampil hanya-baca; server menolak perubahan |
| 154 | Rute besar (Pelanggan, Work Order, Tiket, Inbox, Topologi, Pengaturan) dibuat lazy-load untuk memperkecil bundel awal 235 kB gzip? | Tidak diubah; cache service worker dan jaringan LAN/Cloudflare dianggap cukup |
| 155 | E2E dijadikan pemeriksaan wajib (required check) di branch protection main? (21 tes, kira-kira 5 menit di runner) | Tidak wajib dulu; berjalan di setiap push/PR sebagai informasi |

### Sudah diputuskan

| # | Keputusan | Tanggal |
|---|---|---|
| 1 | Pakai Valkey 9 (dev, produksi & CI); PR #1 Dependabot digantikan commit langsung | 14 Des 2026 |
| 2 | Migrasi pelanggan dijalankan (`--apply`) ke database lokal `omvi` | 14 Des 2026 |

| 3 | Password PPPoE unik dibuat sistem, bisa dilihat owner/super admin/NOC | 14 Des 2026 |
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
| 17 | WhatsApp manual dulu, WAHA tetap disiapkan | 14 Des 2026 |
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

## Prasyarat sebelum go-live

- [x] Sertifikat api-ssl & akun API khusus ERP di router MikroTik (port 8729 dari server ERP sudah diverifikasi, 14 Des 2026)
- [ ] Sidik jari sertifikat router dicatat dan mode live diaktifkan per router oleh owner (lihat `docs/mikrotik.md`)
- [ ] Profil ISOLIR sudah ada di router dan diuji dengan satu pelanggan percobaan
- [ ] Alamat IP Nginx Proxy Manager diisi di `.env.production` (`TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`)
- [ ] Tujuan backup NAS dipilih & diisi di `backup.env`, lalu uji restore
- [ ] Salinan `.env.production` dan kunci enkripsi tersimpan aman di NAS
- [ ] Nomor WhatsApp admin & chat ID grup NOC diisi di Pengaturan
- [ ] Nominal fee PSB/AE & cashback diisi di Pengaturan
- [ ] OID SNMP ZTE diverifikasi NOC sebelum poller diaktifkan
- [x] Konfigurasi on-prem: NPM, backup harian ke NAS, notifikasi reboot ke NOC (artefak siap, belum dijalankan)
- [ ] Server Ubuntu, hardening & seed produksi dijalankan sesuai `docs/deploy.md`
- [ ] `./infra/prod.sh preflight` tanpa GAGAL di server produksi
- [ ] Halaman **Kesiapan Go-Live** tanpa status Belum untuk pemeriksaan wajib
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
- [ ] Server Ubuntu 26.04 + Docker Compose produksi
- [ ] HTTPS & akses luar: Cloudflare -> Nginx Proxy Manager -> server
- [ ] Hardening: ufw, fail2ban, update keamanan otomatis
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
| 14 Des 2026 | Gelombang 1 — Pelanggan & layanan: daftar + filter, tambah pelanggan dengan pilih port ODP (ID diterbitkan otomatis), profil 360° (layanan, tagihan, perangkat, riwayat, lokasi), PPPoE terenkripsi, riwayat status/isolir |
| 14 Des 2026 | Gelombang 1 — Lead & Sales: papan kanban & tabel, form cepat sales dengan GPS, cek coverage ODP berport kosong (PostGIS, radius di Pengaturan), sales hanya melihat lead miliknya |
| 14 Des 2026 | Gelombang 1 — Upload foto & lampiran: penyimpanan lokal aman, foto diperkecil di browser, galeri di profil pelanggan, lead, RK & ODP; KTP hanya bisa dibuka admin |
| 14 Des 2026 | Gelombang 1 — WhatsApp: menu Pesan WhatsApp (log, tulis dari template, grup tujuan), worker antrean WAHA dengan batas harian & jeda acak, webhook status ber-HMAC; kirim otomatis mati secara bawaan |
| 14 Des 2026 | Gelombang 1 — Driver MikroTik (RouterOS API, TLS + pin sidik jari, PPPoE, isolir, traffic) dan driver OLT ZTE C320/C300 (template provisioning, sesi telnet/SSH, parser, peta OID SNMP); keduanya default dry-run dan dites ke simulator lokal |
| 14 Des 2026 | Gelombang 1 — Artefak deploy produksi: Dockerfile, compose produksi, Caddy, Cloudflare Tunnel, setup server Ubuntu, backup restic + uji restore, rotasi kunci enkripsi, panduan `docs/deploy.md` (belum dijalankan di server) |
| 14 Des 2026 | Gelombang 1 — Skrip migrasi pelanggan, layanan & ONU (`migrate:sheets customers`) dengan dry-run & laporan per sel; apply menunggu persetujuan |
| 14 Des 2026 | Gelombang 1 — Review & perbaikan: 18 temuan diperbaiki; semua tes lulus (core 125, waha 16, mikrotik 148, zte 98, db 10, migrasi 70, worker 21, API 187) dan CI hijau |
| 14 Des 2026 | Valkey 9.2 dipakai di dev, produksi & CI; tes worker & API lulus terhadap Valkey 9 |
| 14 Des 2026 | Data pelanggan asli dimigrasikan ke database lokal: 24 pelanggan (19 aktif, 2 FASUM, 3 menunggu pemasangan), 23 ONU, 117 foto, 46 titik redaman; 0 error, 5 peringatan data sheet |
| 14 Des 2026 | Gelombang 2 — Work order: RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus) dan konversi lead menjadi WO PSB |
| 14 Des 2026 | Gelombang 2 — Kasir & billing: pembayaran, nominal & jatuh tempo otomatis, kuitansi |
| 14 Des 2026 | Gelombang 2 — Integrasi MikroTik: secret PPPoE, isolir & buka isolir manual lewat antrean, rekonsiliasi & adopsi secret, verifikasi tulis ketat; default dry-run |
| 14 Des 2026 | Gelombang 2 — Keuangan: buku kas per akun, setoran kasir, fee PSB/AE, cashback, kasbon, laporan |
| 14 Des 2026 | Gelombang 2 — Inventaris: master barang, stok masuk/keluar, aset ONT (kode PREFIX-NNN, QC, kredensial terenkripsi), RAB, pembelian & peringatan stok menipis |
| 14 Des 2026 | Gelombang 2 — Poller NOC: status ONU, redaman PON & pengumpulan traffic pelanggan (nonaktif bawaan, OID menunggu verifikasi) |
| 14 Des 2026 | Gelombang 2 — Editor peta: pilih koordinat langsung di peta pada form RK/ODP, gambar & edit jalur kabel |
| 14 Des 2026 | Gelombang 2 — Keputusan owner: hak akses sales/kasir, password PPPoE unik, mode isolir manual/otomatis + tunda isolir, SSID hotspot |
| 14 Des 2026 | Gelombang 2 — Deploy on-prem: Nginx Proxy Manager, backup harian ke NAS, notifikasi reboot ke NOC |
| 14 Des 2026 | Gelombang 2 — Skrip migrasi pembayaran, buku kas & stok (dry-run; apply menunggu persetujuan) |
| 14 Des 2026 | Gelombang 2 — Review & perbaikan, semua tes lulus (core 293, api 497, mikrotik 196, zte 102, worker 48, poller 30, migrasi 164) |
| 14 Des 2026 | Migrasi ulang pelanggan (`--apply --update`) ke database lokal: 3 WO pasang baru menjadi aktif sejak tanggal PSB; kini 24 layanan aktif (2 FASUM), 0 error |
| 15 Des 2026 | Gelombang 3 — PWA teknisi: submit hasil WO dari HP (foto, GPS, redaman, material, SN ONT), draf & antrean kirim offline, data lokal terikat ke pemilik akun |
| 15 Des 2026 | Gelombang 3 — Validasi super admin dengan checklist kelengkapan: aktivasi otomatis (pelanggan aktif, pembayaran pertama, secret PPPoE, fee, pesan AKTIVASI) dan potong stok dari WO |
| 15 Des 2026 | Gelombang 3 — Job harian isolir & reminder H-n (mode isolir tetap manual; kandidat dihitung, pesan held) |
| 15 Des 2026 | Gelombang 3 — Halaman isolir untuk pelanggan (listener khusus, Cek tagihan publik dengan batas laju) |
| 15 Des 2026 | Gelombang 3 — Helpdesk: tiket dengan SLA, komentar, lampiran, WO gangguan, pesan TIKET_DIBUAT/TIKET_SELESAI |
| 15 Des 2026 | Gelombang 3 — Provisioning ONU & remote ONU (reboot, WiFi) + rotasi password PPPoE (ONU lalu router); default dry-run, live per OLT |
| 15 Des 2026 | Gelombang 3 — Dashboard bisnis & NOC dengan grafik, grafik traffic live |
| 15 Des 2026 | Gelombang 3 — Skrip migrasi lead & work order terbuka (dry-run; apply menunggu persetujuan) |
| 15 Des 2026 | Gelombang 3 — Review & perbaikan 14 temuan; semua tes lulus (api 678+, core 382, web 102, worker 110, zte 117, migrasi 200) |
| 15 Des 2026 | Gelombang 4 — Alarm NOC: debounce, korelasi root cause ONU → ODP → RK → PON → OLT, tiket otomatis (saluran alarm), notifikasi grup NOC, halaman Alarm + lencana, status alarm di peta |
| 15 Des 2026 | Gelombang 4 — Inbox WhatsApp: pesan masuk WAHA, balas lewat outbox, tautkan pelanggan, buat tiket, balasan otomatis kata kunci (mati bawaan), retensi |
| 15 Des 2026 | Gelombang 4 — Portal pelanggan: login OTP/tautan sekali pakai, riwayat & kuitansi, lapor gangguan, ganti WiFi (dry-run), Bayar online |
| 15 Des 2026 | Gelombang 4 — Payment gateway QRIS/VA: webhook bertanda tangan & idempoten, tinjauan, rekonsiliasi harian; tombol Bayar online di /isolir dan /cek-tagihan bila aktif |
| 15 Des 2026 | Gelombang 4 — Voucher hotspot MikroTik: batch, cetak A4 dengan QR, penjualan idempoten + kas, sinkron router dry-run |
| 15 Des 2026 | Gelombang 4 — GenieACS (TR-069) opsional: sinkron perangkat, refresh/reboot/ganti WiFi dry-run, profil compose `acs` |
| 15 Des 2026 | Gelombang 4 — Laporan lanjutan (pendapatan, piutang, pelanggan, operasional, keuangan, inventaris) + ekspor CSV/XLSX beraudit |
| 15 Des 2026 | Gelombang 4 — Kunci sesi OLT lintas proses (Valkey) + penyapu aksi OLT macet, alat parallel run `migrate:sheets compare` |
| 15 Des 2026 | Gelombang 4 — Integrasi 8 paket (migrasi 0018–0023); semua tes lulus (api 906, core 567, worker 208, mikrotik 206, migrasi 218, zte 117, web 108, genieacs 44, poller 43, payment-gateway 20, waha 21, db 10) |
| 15 Des 2026 | Gelombang 4 — Review & perbaikan; semua tes lulus (api 912, core 568, worker 215, web 110, migrasi 220) dan gelombang 4 ditutup |
| 17 Des 2026 | Gelombang 5 — Stabilitas tes (akar masalah tes flaky diperbaiki, 3 putaran penuh berturut-turut hijau), inti tiket bersama API & worker di `@omvi/db`, void kasir membalik biaya gateway |
| 17 Des 2026 | Gelombang 5 — Review keamanan: 15 temuan diperbaiki (CSRF, pembatas login, kebijakan password, eskalasi hak admin, PATCH parsial, SSRF, log tanpa data pribadi), matriks otorisasi semua route |
| 17 Des 2026 | Gelombang 5 — Uji beban 2.000/10.000 pelanggan, latihan restore, preflight produksi, status antrean di Status Server, ID permintaan di log |
| 17 Des 2026 | Gelombang 5 — Kesiapan Go-Live, UAT per peran, runbook & checklist cutover; panduan pengguna per peran + menu Bantuan |
| 17 Des 2026 | Gelombang 5 — QA tampilan di browser (desktop & HP, 7 peran) dan uji E2E Playwright 12 alur utama + CSP produksi; JIT zod dimatikan di aplikasi staf agar patuh CSP |
| 17 Des 2026 | Gelombang 5 — Integrasi 7 paket (tanpa migrasi baru); semua tes lulus (api 1048, core 628, worker 218, migrasi 220, mikrotik 207, web 195, zte 117, genieacs 44, poller 43, payment-gateway 22, waha 21, load-test 18, db 14) dan E2E 24 tes hijau |
| 17 Des 2026 | Gelombang 5 — Ditutup: semua gelombang pengembangan selesai (Fase 7 selesai, 65/71 item); sisa pekerjaan milik owner: deploy, parallel run, UAT, cutover |
