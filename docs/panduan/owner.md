# Panduan Owner

Untuk peran **Owner**. Owner selalu lolos setiap pemeriksaan peran dan satu-satunya yang boleh memberi atau mencabut peran Owner dan Super Admin. Panduan ini berfokus pada memantau bisnis, memutuskan hal penting, dan menyalakan fitur yang masih dimatikan. Tugas detail harian ada di panduan [Admin / CS](admin-cs.md), [Kasir](kasir.md), [NOC](noc.md), dan [Super Admin](super-admin.md); owner melihat semua panduan di menu Bantuan.

## Keadaan saat ini (bawaan sistem)

Selama keputusan di bawah belum Anda ubah, sistem berjalan seperti ini:

| Hal | Keadaan saat ini | Di mana mengubahnya |
|---|---|---|
| Kirim WhatsApp otomatis | Mati selama parallel run (pesan menunggu dikirim manual); **menyala sejak H0** untuk semua template | Pengaturan > WhatsApp (WAHA), **Aktifkan kirim otomatis**, plus status per template |
| Isolir pelanggan | Manual; job harian hanya menghitung kandidat | Pengaturan > Isolir, **Mode isolir** |
| Perintah ke router MikroTik | Dry-run (hanya dicatat) | Pengaturan > MikroTik, dan **Izinkan mode live** per router |
| Perintah ke OLT ZTE | Dry-run (hanya dicatat) | Pengaturan > OLT ZTE (satu saklar dry-run global) dan saklar live per OLT |
| Poller NOC (pemantauan SNMP) | Mati | Pengaturan > Poller NOC |
| Fee PSB, fee AE, cashback | 0 (tidak dicatat) | Pengaturan > Fee & cashback |
| Payment gateway (QRIS atau VA) | Tidak dipakai | Pengaturan > Payment gateway (QRIS / virtual account) |
| Portal pelanggan | Mati | Pengaturan > Portal pelanggan |
| Balasan otomatis WhatsApp | Mati (tetap mati walau kirim otomatis menyala) | Pengaturan > Kotak Masuk WhatsApp |
| Persetujuan RAB oleh Admin | Tidak boleh (batas Rp0); hanya Anda dan super admin | Pengaturan > Inventaris (persetujuan RAB) |
| Siklus tagihan | 30 hari, prabayar bergulir | Pengaturan > Siklus tagihan |
| Validasi work order | Super admin, admin, dan owner (admin dapat dicabut) | Pengaturan > Work order |
| GenieACS (TR-069) | Opsional, mati | Pengaturan > GenieACS (TR-069) untuk ONT |

Daftar pertanyaan yang menunggu keputusan owner ada di berkas `ROADMAP.md` bagian "Butuh keputusan Anda"; kolom "Sementara dipakai" di sana adalah perilaku yang sedang berlaku.

## Memantau bisnis setiap hari

### Dashboard

Menu **Dashboard** (pembagian bulan mengikuti zona waktu Asia/Jakarta) dibuka dengan dua blok:

- **Perlu tindakan**: daftar pendek hal yang menunggu Anda, misalnya "2 alarm kritis aktif", "1 tiket lewat SLA", "5 kandidat isolir hari ini", atau "3 work order menunggu validasi". Setiap baris adalah tautan ke halaman yang menanganinya. Baris berangka nol tidak tampil; bila semuanya nol tertulis "Tidak ada yang perlu ditindak sekarang."
- **Kondisi jaringan**: "Normal" bila tidak ada alarm akar mayor atau kritis yang aktif (dengan jumlah ONU online bila poller NOC menyala), atau jumlah gangguan aktif dan pelanggan terdampak. Bila sebagian lingkup alarm tidak diketahui (mis. alarm router), jumlahnya ditulis "minimal N".

Di bawahnya ada satu baris angka (pelanggan aktif, isolir, baru, berhenti, pendapatan dan MRR, tunggakan, saldo kas dan laba) lalu grafik: PSB baru dan berhenti, pendapatan, MRR per paket, tunggakan menurut umur, utilisasi PON, pengisian ODP, laba kas, saldo per akun, kinerja teknisi, dan jaringan (ONU, PPPoE, grafik traffic live). Setiap grafik punya tombol **Tabel** untuk melihat angka yang sama dalam bentuk tabel. Tiap peran lain hanya melihat bagiannya (kasir tanpa laba dan saldo kas; NOC tanpa nominal uang).

### Laporan

Menu **Laporan** berisi enam kelompok: **Pendapatan**, **Piutang & umur tunggakan**, **Pelanggan**, **Operasional**, **Keuangan**, dan **Inventaris**. Bilah filter (bulan awal dan akhir, **Per tanggal**, area, paket) tetap terlihat saat halaman digulir; di HP filter dibuka lewat tombol **Filter**. Angka ringkas tampil sebaris di atas tabel, dan baris total ada di bagian bawah tiap tabel. Ekspor seluruh laporan lewat **Unduh semua tabel (XLSX)** di samping judul halaman, atau satu tabel lewat tautan **CSV** di atas tabel itu; setiap ekspor tercatat di audit. Halaman bisa dicetak langsung dari peramban (filter dan tombol tidak ikut tercetak). Tunggakan dihitung satu periode harga paket per layanan, bukan akumulasi bulan yang terlewat.

### Keuangan

**Keuangan** memuat **Ringkasan**, **Buku kas**, **Transfer** antar akun kas, **Kategori**, **Fee & cashback**, **Kasbon**, **Pembayaran online**, dan **Laporan**. Kepala Buku kas menulis satu persamaan "saldo awal + masuk − keluar = saldo akhir" dengan saldo akhir sebagai angka terbesar; baris yang perlu diperiksa ulang diberi label **Perlu dicek** dan bisa disaring lewat tombol filter dengan nama yang sama. Kasbon adalah piutang pegawai; yang menjadi beban hanya potongan dari fee.

### Inventaris

**Inventaris** memuat **Barang** (saldo dengan status Aman, Menipis, atau Habis), **Mutasi**, **Aset ONT**, **Model ONT**, **RAB / Pembelian**, dan **Supplier**. Klik kode aset ONT atau kode RAB untuk membuka detailnya; alamat halaman ikut berubah sehingga detail bisa dibagikan atau dibuka di tab baru. RAB berstatus **Diajukan** menampilkan pemberitahuan "Menunggu persetujuan" beserta alasannya bila Anda atau admin tidak boleh menyetujuinya (batas persetujuan admin ada di Pengaturan > Inventaris).

### Hal yang perlu dicek rutin

- **Penagihan**: jumlah kandidat isolir, reminder hari ini, dan kandidat cabut (isolir lebih dari 3 bulan).
- **Menunggu Validasi**: antrean work order yang belum divalidasi; yang menumpuk menunda aktivasi dan pendapatan pasang baru.
- **Tiket**: angka di samping menu menunjukkan tiket berjalan, berlatar abu-abu bila semua masih dalam SLA dan berubah menjadi kotak merah tua berangka putih bila ada yang terlambat (melewati SLA). Pembaca layar membacakan misalnya "3 tiket berjalan, 1 terlambat". Blok **Perlu tindakan** di Dashboard juga menulis jumlah tiket lewat SLA.
- **Alarm**: lencana alarm akar yang aktif.
- **Status Server**: backup malam ke NAS, uji restore, dan reboot yang menunggu persetujuan NOC.

## Keputusan dan tanggung jawab owner

### Mengelola akun

Di **Pegawai & Akses**: tambah pegawai, beri peran (satu orang boleh banyak peran), dan buat login. Hanya owner yang boleh memberi atau mencabut peran **Owner** dan **Super Admin**. Cabut akses pegawai yang berhenti dengan menonaktifkannya dan menghapus perannya. Data akun Owner (termasuk password) hanya bisa diubah owner sendiri; akun Super Admin hanya oleh owner atau super admin; admin tidak bisa mengubah akun-akun itu sama sekali. Password staf minimal 8 karakter (password umum tetap ditolak). Login dibatasi 5 percobaan gagal per email dan alamat per 15 menit, serta 20 gagal per email per jam; bila akun terkunci, tunggu sampai jamnya lewat.

### Koreksi jatuh tempo

Bila jatuh tempo layanan aktif atau terisolir salah (misalnya salah input saat migrasi), owner atau super admin membukanya di profil pelanggan, kartu **Layanan**, tombol **Koreksi jatuh tempo**: pilih tanggal baru dan isi **Alasan** (wajib, minimal 5 karakter). Koreksi hanya mengubah tanggal jatuh tempo: tidak ada pembayaran atau baris kas yang dibuat, status isolir tidak berubah otomatis (pakai **Buka isolir** atau **Isolir sekarang** bila perlu), dan audit mencatat tanggal sebelum, sesudah, dan alasannya. Pembayaran hasil migrasi tetap tidak bisa dibatalkan.

### Data pribadi

- NIK dan isi foto KTP hanya bisa dilihat owner, super admin, admin, dan kasir.
- **Password PPPoE bersama (keputusan Anda):** semua pelanggan, termasuk pemasangan baru, memakai satu password PPPoE yang sama (tersimpan terenkripsi, hanya dibuka owner, super admin, atau NOC; setiap pembukaan tercatat di audit). Isi di **Pengaturan > Password PPPoE** dengan nilai yang sama dengan password lama pelanggan hasil migrasi. Selama belum diisi, layanan baru tidak bisa diaktifkan dan **Kesiapan Go-Live** menandainya belum siap; mengubah password bersama hanya berlaku untuk layanan baru.
- Risiko yang sudah Anda terima: username PPPoE = ID pelanggan sehingga mudah ditebak, dan pelanggan yang diisolir bisa memakai ID tetangga. Mitigasinya: **`only-one=yes`** di semua profil PPP MikroTik termasuk ISOLIR (docs/mikrotik.md). Tombol "Buat ulang password" dan rotasi password dinonaktifkan pada mode ini; mode **password unik** masih bisa dipilih di Pengaturan bila keputusan berubah.

### Pengaturan penting

Menu **Pengaturan** (hanya owner dan super admin yang dapat mengubah; admin hanya kartu **Cara pembayaran**; admin dan NOC dapat membaca; kasir, sales, dan teknisi tidak melihat menunya dan ditolak server). Setiap perubahan tercatat di audit. Kartu utama:

- **Perusahaan**: nama, nomor WhatsApp CS, **Alamat perusahaan** (maksimal 300 karakter, tercetak di kuitansi), dan **No. WhatsApp admin (untuk SSID hotspot)** dalam format `62812...`. SSID hotspot menjadi `OMVI-` diikuti nomor itu; bila kosong menjadi `OMVI` dengan peringatan.
- **Logo perusahaan**: unggah PNG, JPEG, atau WebP maksimal 512 KB. Logo tampil di kuitansi A5 dan, kecil dan hitam-putih, di struk 58 mm. Hanya owner dan super admin yang dapat mengganti atau menghapusnya.
- **Paket layanan**: tambah, ubah, atau nonaktifkan paket (nama, kecepatan, harga per siklus, nama profil PPP di MikroTik). Admin juga boleh mengelolanya. Paket tanpa profil MikroTik diberi peringatan karena layanan itu tidak bisa disinkronkan ke router.
- **Siklus tagihan**, **Isolir** (mode, toleransi hari, nama profil `ISOLIR`, batas masa isolir; toleransi hari menggeser isolir otomatis dan juga daftar kandidat isolir di mode manual, bawaan 0), **Reminder jatuh tempo** (H-2 dan H-1 pukul 09:00 WIB), dan **Job harian penagihan**.
- **Cara pembayaran (halaman publik)**: rekening bank atau e-wallet yang tampil di halaman isolir dan cek tagihan. Kosong bawaan; selama kosong pelanggan diminta menghubungi admin.
- **Fee & cashback**: nominal fee PSB, fee AE, dan cashback (bawaan 0).
- **Inventaris (persetujuan RAB)**: **Batas persetujuan Admin (rupiah)**. RAB dengan total sampai batas ini boleh disetujui Admin; di atasnya hanya owner dan super admin. Isi 0 (bawaan) bila semua persetujuan harus lewat Anda. Total dihitung server dari baris RAB.
- **Work order**: grup WhatsApp teknisi dan **Izinkan Admin ikut memvalidasi work order** (tercentang bawaan pada pemasangan baru; pengaturan yang sudah tersimpan tidak berubah sendiri).
- **Ambang redaman (NOC)**, **Poller NOC**, **Alarm NOC**, **WhatsApp (WAHA)** (batas 200 pesan per hari, jeda 5 sampai 20 detik).

## Menyalakan fitur yang masih mati

Prinsip bersama: nyalakan satu per satu, uji dengan satu pelanggan percobaan, dan ingat bahwa menyalakan kembali dry-run kapan saja menghentikan semua perubahan ke perangkat.

### Kirim otomatis WhatsApp

1. Pastikan layanan WAHA berjalan di server dan sesinya sudah terhubung (kartu status WhatsApp di Pengaturan). Kirim satu pesan percobaan ke nomor uji dari menu **Pesan WhatsApp**.
2. Pada hari H0 (cutover), setelah pesan percobaan berhasil, aktifkan **Aktifkan kirim otomatis** untuk semua template sekaligus. Mode tiap template (otomatis atau manual) tetap diatur di menu **Template Pesan**; pesan alarm NOC memang hanya otomatis. Balasan otomatis kata kunci Inbox tetap mati.
3. **Pesan Ditahan yang basi dibatalkan, bukan dikirim.** Saat Anda menyimpan dengan kirim otomatis berubah dari mati ke nyala, sistem membatalkan pesan Ditahan yang menunggu lebih dari 24 jam, reminder yang tagihannya sudah dibayar, dan pemberitahuan isolir untuk pelanggan yang sudah tidak terisolir. Setelah menyimpan muncul pemberitahuan jumlah pesan yang dibatalkan (alasan "basi saat kirim otomatis dinyalakan", tercatat di audit). Pesan Ditahan yang masih segar ikut terkirim.
4. Awasi menu **Pesan WhatsApp** pada hari pertama (batas 200 pesan per hari). Bila ada yang janggal, matikan kembali **Aktifkan kirim otomatis**: pesan baru kembali Ditahan.
5. Pesan reminder untuk pelanggan yang jatuh tempo **hari ini** memakai template **REMINDER_H0** (jatuh tempo hari ini); H-1 memakai REMINDER_H1 dan H-2 atau lebih memakai REMINDER_H2. Template baru ini muncul di **Template Pesan** setelah seed dijalankan saat update; teks yang sudah Anda ubah tidak pernah ditimpa.

### Router MikroTik live

Prasyarat (`docs/mikrotik.md`): akun API khusus ERP di router dan sertifikat api-ssl (port 8729), sidik jari sertifikat dicatat, profil `ISOLIR` ada di router, dan dry-run sudah diuji.

1. Di **Router MikroTik**, buka router lalu centang **Izinkan mode live**.
2. Di **Pengaturan > MikroTik**, matikan **Mode uji (dry-run)** dan konfirmasi peringatan. Di kartu yang sama ada **Batas perintah tulis per router (per menit)** (10 sampai 600, bawaan 60); perubahan berlaku di job berikutnya tanpa restart.
3. Adopsi ulang secret pelanggan percobaan di **Rekonsiliasi MikroTik** (adopsi saat dry-run hanya simulasi). Lalu uji: isolir, lalu buka isolir. Periksa hasilnya di **Rekonsiliasi MikroTik** dan **Riwayat isolir** pelanggan.

Sistem hanya menyentuh secret PPPoE bertanda ERP, memverifikasi setiap tulisan, dan tidak pernah mengubah alamat IP, rute, firewall, atau antarmuka. Untuk berhenti seketika, nyalakan kembali dry-run.

### OLT live

1. Uji **Tes koneksi** di **Provisioning ONU > OLT & mode**.
2. Matikan dry-run di **Pengaturan > OLT ZTE**. Ini satu-satunya saklar dry-run global untuk OLT; kartu Provisioning ONU tidak punya mode uji sendiri lagi. Aksi tulis ke OLT baru live bila saklar ini mati **dan** OLT itu sendiri diaktifkan live (langkah 3).
3. Nyalakan live untuk OLT yang bersangkutan (**Aktifkan live**; tercatat di audit).
4. Mulai dari satu ONU uji. Sintaks perintah untuk ganti WiFi, reboot ONU, dan baca konfigurasi belum diverifikasi di OLT sungguhan; konfigurasi disimpan dengan `write` setelah provisioning.

### Mode isolir otomatis

Ubah **Mode isolir** ke **Otomatis** hanya bila siap: setelah itu job harian mengisolir kandidat tanpa menunggu admin (layanan yang ditunda dan FASUM tetap dilewati; **Toleransi sebelum isolir otomatis (hari)** menambah jeda). Selama Manual, hanya admin yang mengisolir lewat **Isolir terpilih**.

### Poller NOC dan alarm

Aktifkan **Poller NOC** setelah NOC memverifikasi OID SNMP (`docs/noc-verifikasi-snmp.md`). Di kartu yang sama Anda mengatur batas grafik traffic live: jumlah grafik bersamaan per pengguna (1 sampai 10, bawaan 3), total di server (5 sampai 100, bawaan 30), dan lama satu grafik (1 sampai 30 menit, bawaan 5); berlaku untuk grafik yang dibuka berikutnya. Mesin alarm baru bekerja bila poller aktif. Notifikasi alarm ke grup WhatsApp NOC butuh Chat ID grup diisi di **Pengaturan > WhatsApp** (blok Grup WhatsApp NOC) atau di **Pesan WhatsApp > Grup tujuan**.

### Payment gateway dan portal pelanggan

Gateway (Midtrans atau Xendit) dan portal pelanggan mati sampai Anda memilih penyedia, mengisi kunci, dan memilih akun kas penerima di **Pengaturan**. Simulator hanya untuk uji dan ditolak di produksi. Refund dilakukan manual lewat dashboard penyedia.

## Mengimpor data dari spreadsheet

Menu **Impor Data** (grup Sistem; hanya owner dan super admin) memindahkan data dari export `.xlsx` spreadsheet lama ke ERP tanpa terminal. Berkas hanya hidup di memori server selama sesi dan tidak ditulis ke disk. Setiap penyimpanan didahului simulasi yang tidak menulis apa pun.

**Sebelum mulai**

- Buat cadangan database dengan `pg_dump` lebih dulu. Halaman hanya mengingatkan; ia tidak bisa memeriksa bahwa cadangannya benar ada. Minta pelaksana teknis bila belum tahu caranya.
- Untuk langkah **Pelanggan**, isi **Pengaturan > Password PPPoE** lebih dulu. Bila masih kosong, simulasi Pelanggan tidak bisa disimpan dan halaman menampilkan tautan **Buka Pengaturan**.
- Langkah **Pembayaran**, **Kas**, dan **Stok** mengubah angka keuangan dan stok, dan hanya owner yang bisa menyimpannya (super admin bisa menyimulasikan). Login Anda harus kurang dari 8 jam, juga untuk membuka kunci penyimpanan. Bila login sudah lebih lama, keluar lalu masuk lagi **sebelum** mengunggah berkas: berkas yang sudah diunggah dibuang saat Anda masuk lagi dan harus diunggah ulang.

**Urutan kerja**

1. Tekan **Pilih berkas .xlsx** dan pilih export (boleh beberapa sekaligus). Tiap berkas ditandai "Dikenali sebagai ..." dari nama tab di dalamnya, bukan dari nama berkas. Bila dua berkas mengisi satu sumber yang sama, muncul **Berkas ganda**; hapus salah satunya.
2. Kerjakan langkah dari atas ke bawah: **Topologi**, **Pelanggan**, **Lead**, **Work Order**, **Pembayaran**, **Kas**, **Stok**. Langkah berikutnya terbuka sendiri; bila berkasnya belum lengkap, tab yang belum ada ditulis di bawah tombol. Lead dan Work Order boleh dilewati bila berkasnya memang tidak ada. Pada Topologi, isi **Nama OLT** bila Anda punya lebih dari satu OLT.
3. Tekan **Simulasikan ...** lalu baca hasilnya. Satu kalimat di bagian atas halaman selalu menyatakan langkah berikutnya.
4. Tekan **Buka kunci penyimpanan** (menutup sendiri setelah 4 jam), lalu **Simpan ... perubahan ke database**. Dialog memuat ringkasan baris, dan untuk langkah keuangan angka rupiah, total per akun, frasa yang harus diketik, dan catatan cadangan. Tombol simpan di dialog baru aktif setelah semua isian terpenuhi; Batal atau Escape menutup tanpa menyimpan.
5. Setelah semua langkah wajib tersimpan, jalankan **Bandingkan dengan database** (hanya membaca), unduh laporannya, lalu tekan **Hapus semua berkas** dan kunci kembali penyimpanan.

**Membaca hasil simulasi**

| Yang tampil | Artinya | Yang Anda lakukan |
|---|---|---|
| **error** | Ada data yang tidak bisa diimpor; tidak ada yang bisa disimpan | Buka daftar error (alamat sel tertulis), perbaiki di spreadsheet, export ulang, unggah lagi, simulasikan lagi |
| **peringatan** | Data bisa diimpor tetapi perlu dibaca (mis. nominal berbentuk teks, baris tanpa nama, koordinat dinormalisasi) | Baca satu per satu; dialog meminta Anda mengakui jumlahnya |
| **catatan** | Informasi saja | Tidak perlu tindakan |
| Tidak ada perubahan | Isi export sudah ada di database | Lanjut ke langkah berikutnya |
| Diblokir oleh isi database | Isi database tidak cocok dengan rencana impor | Tidak ada yang disimpan; minta pelaksana teknis memeriksa laporan |

Bila jawaban penyimpanan tidak sampai ke layar (jaringan putus), **jangan menekan Simpan lagi**. Halaman memeriksa status server dan memberi tahu apakah penyimpanan itu tercatat selesai, dibatalkan, atau tidak ada jejak, lengkap dengan tautan laporan bila ada.

Server melayani paling banyak dua sesi impor sekaligus (satu per pengguna; masuk lagi dengan akun yang sama menggantikan sesi lama, bukan menambah sesi). Bila muncul "Dua sesi impor sedang aktif", tunggu salah satunya selesai atau minta rekan menekan **Hapus semua berkas** di sesinya.

## Go-live

Daftar periksa sebelum cutover dari spreadsheet (lihat juga `docs/deploy.md` dan `docs/parallel-run.md`):

- [ ] Sidik jari sertifikat router dicatat dan live per router diaktifkan oleh Anda.
- [ ] Profil `ISOLIR` ada di router dan diuji dengan satu pelanggan percobaan.
- [ ] Alamat IP Nginx Proxy Manager diisi di `.env.production`.
- [ ] Tujuan backup NAS diisi dan uji restore berhasil.
- [ ] Rekening di **Cara pembayaran** diisi bila halaman cek tagihan dibuka ke publik.
- [ ] Nomor WhatsApp admin diisi di **Perusahaan**.
- [ ] Paralel run dengan spreadsheet: kasir mencatat pembayaran di ERP, hasil dibandingkan lewat **Bandingkan dengan database** di **Impor Data** (atau perintah `compare` migrasi).

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Menu Dashboard kosong atau berhenti | Cek **Status Server**; mungkin server baru reboot. Hubungi pengelola server. |
| Pelanggan terisolir setelah bayar | Router dry-run atau perintah gagal; lihat profil pelanggan, **Riwayat**. |
| Angka laporan berbeda dari spreadsheet lama | Tunggakan satu periode per layanan; pembayaran migrasi tidak bisa dibatalkan dari ERP. |
| Staf tidak bisa mengakses menu tertentu | Periksa peran di **Pegawai & Akses**; menu menyesuaikan peran. |
