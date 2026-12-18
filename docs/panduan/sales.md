# Panduan Sales / AE

Untuk peran **Sales / AE**. Sales mencatat calon pelanggan (lead), memeriksa apakah rumahnya terjangkau jaringan, dan memantau lead miliknya sampai dipasang.

## Menu yang tersedia

- **Dashboard**: hitungan pelanggan dan jaringan (tanpa nominal uang).
- **Lead & Sales**: daftar lead milik Anda dan form untuk menambah lead.
- **Pelanggan**: boleh dibaca (daftar dan profil), tetapi sales tidak pernah boleh mengubah data pelanggan. Sales tidak melihat tagihan, riwayat isolir, lampiran, audit, NIK, dan foto KTP.
- **Work Order**: hanya work order yang tertaut ke lead milik Anda, baca saja.
- **Topologi FTTH** dan **Peta Jaringan**: untuk melihat ODP dan cakupan jaringan.
- **Bantuan**. Menu **Template Pesan**, **Pegawai & Akses**, dan **Pengaturan** tidak tampil untuk sales.

Sales tidak punya Laporan dan tidak bisa menjadwalkan, memasang, atau membatalkan pemasangan; itu tugas admin.

## Menambah lead

### Dari HP di lapangan (Form cepat)

1. Buka **Lead & Sales**, tekan **Form cepat**. Tampilannya satu kolom, mudah dipakai dengan satu tangan.
2. Isi **Nama calon pelanggan** dan **No. WhatsApp** (contoh: `0812-0000-0001`).
3. Isi **Alamat** dan **Titik rumah (koordinat)**. Paling mudah dengan tombol **Ambil lokasi saya (GPS)**: berdirilah di depan rumah calon pelanggan di tempat terbuka. Bila akurasi rendah (lebih dari ±30 m), muncul peringatan; coba lagi. Alternatif: tempel koordinat atau Plus Code dari Google Maps, atau **Pilih di peta** lalu klik lokasi rumah.
4. Pilih **Paket** (atau tulis di **Minat paket (catatan)** bila belum pasti) dan **Rencana tanggal pasang**.
5. Isi **Catatan** bila perlu, termasuk **Info cashback** bila ada program.
6. Tekan **Simpan lead** di bilah bawah yang selalu terlihat. Layar **Lead tersimpan** menampilkan hasil **Cek coverage**. Tekan **Input lead lagi** untuk lead berikutnya.

Sumber lead otomatis **Form sales** atau **Form AE**, dan nama Anda tercatat sebagai **Sales / closing**.

### Dari komputer

**Lead & Sales > Tambah lead** memakai form yang sama dengan semua kolom.

Bila titik rumah belum diisi, muncul "Titik rumah belum diisi, jadi coverage belum dicek". Lengkapi dari halaman detail lead nanti.

## Cek coverage

**Cek coverage** menghitung ODP terdekat yang masih punya port kosong dari titik rumah:

- **Ter-cover**: ada ODP dalam radius (bawaan 250 meter, garis lurus). Daftar menampilkan sampai 5 kandidat ODP beserta jaraknya. Jarak aktual kabel biasanya lebih jauh dari garis lurus, jadi jangan menjanjikan biaya atau waktu sebelum survei.
- **Belum ter-cover**: tidak ada ODP berport kosong dalam radius. Tetap catat lead supaya admin bisa menindaklanjuti.

Tombol **Lihat di peta** membuka Peta Jaringan di titik tersebut dengan lingkaran radius dan ODP kandidat.

Hasil ini perkiraan; keputusan pemasangan tetap lewat survei dan work order.

## Memantau lead

Daftar **Lead & Sales** hanya menampilkan lead milik Anda. Filter: **Cari lead**, tombol status (jumlah per status tertulis di tombolnya), **Sumber**, jenis dan rentang tanggal, dan titik rumah sudah atau belum diisi. Di HP filter dibuka lewat tombol **Filter**. Pilih tampilan **Papan** (satu lajur per status) atau **Daftar**; di HP bawaannya **Daftar**. Lajur papan yang berisi lebih banyak lead daripada yang muat menampilkan tombol **Lihat n lainnya di daftar**.

| Status | Artinya |
|---|---|
| **Baru** | Baru dicatat; belum diproses admin. Anda masih boleh mengubah datanya atau membatalkan. |
| **Dijadwalkan** | Admin sudah membuat work order pemasangan. Data tidak bisa diubah sales. |
| **Jadi pelanggan** | Sudah dipasang dan diaktifkan. |
| **Ditolak** | Admin menolak (misalnya di luar jangkauan). |
| **Dibatalkan** | Dibatalkan oleh Anda atau admin. |

Buka lead untuk melihat **Data lead**, **Foto rumah & KTP**, **Work order**, dan **Riwayat** perubahan. Bila lead sudah menjadi pelanggan, ada tautan ke profil pelanggan.

### Mengubah atau membatalkan

- Selama status **Baru** Anda dapat mengubah data dan menekan **Simpan perubahan**. Setelah diproses admin, halaman diberi tanda **Hanya baca**.
- Anda dapat membatalkan lead **Baru** milik sendiri lewat menu **Aksi lain** > **Batalkan lead**. Lead yang sudah dijadwalkan atau tertaut ke work order tidak bisa dihapus dan hanya admin yang membatalkan atau menolaknya.

## Apa yang terjadi setelah lead masuk

1. Admin meninjau lead lalu **Konversi ke WO PSB**: pelanggan dibuat dengan status Menunggu pasang, port ODP dipesan, dan work order dikirim ke teknisi.
2. Teknisi memasang dan mengirim hasil; super admin memvalidasi. Layanan menjadi Aktif dan lead berstatus **Jadi pelanggan**.
3. Fee AE per closing dicatat otomatis saat validasi. Nominalnya diatur owner dan saat ini 0 sampai diisi (fee 0 tidak dicatat).

Pesan konfirmasi dan aktivasi ke pelanggan dikirim admin secara manual lewat WhatsApp selama kirim otomatis mati.

## Hal yang perlu diingat

- Jangan menulis data pribadi yang tidak perlu di kolom **Catatan**. Foto KTP diunggah di bagian **Foto rumah & KTP** pada detail lead; isinya hanya bisa dibuka owner, super admin, admin, dan kasir.
- Nomor WhatsApp ditulis dengan format Indonesia (`0812...` atau `62812...`).
- Peta dan topologi menampilkan ID dan nama pelanggan untuk semua peran; perlakukan sebagai data internal.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Tombol **Ambil lokasi saya (GPS)** tidak bekerja | Izinkan lokasi di browser, aktifkan GPS HP, buka dari tempat terbuka. Alternatif: **Pilih di peta**. |
| "Belum ter-cover" padahal ada jaringan di dekatnya | ODP terdekat mungkin penuh atau lebih dari 250 m. Hubungi admin untuk survei. |
| Lead tidak bisa diubah | Status bukan **Baru**. Minta admin yang mengubah. |
| Lead tidak muncul di daftar | Daftar hanya berisi lead dengan **Sales / closing** atas nama Anda. Minta admin memeriksa penugasan. |
