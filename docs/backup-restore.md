# Backup & restore: pemeriksaan isi dan latihan bulanan

Panduan pemasangan backup (NAS, restic, systemd) ada di [deploy.md](deploy.md) bagian 9. Dokumen ini
menjelaskan **cara membuktikan bahwa backup bisa dipakai**: apa yang diperiksa tiap malam dan tiap
minggu, serta latihan bulanan (restore sungguhan ke database sementara) yang mengukur berapa lama
pemulihan berlangsung (RTO).

Backup yang tidak pernah direstore hanyalah harapan. Tiga lapis pemeriksaan berjalan otomatis; satu lagi
(latihan bulanan) dikerjakan manusia.

| Lapis | Kapan | Siapa | Apa yang dibuktikan |
|---|---|---|---|
| `backup.sh` | tiap malam 02:00 | systemd | dump utuh (`pg_restore --list` lolos), jumlah baris, jumlah migrasi, checksum tabel, dan manifest file storage dicatat **dari snapshot transaksi yang sama dengan dump** |
| `restore-test.sh` | tiap Minggu 04:00 | systemd | snapshot terbaru di NAS direstore ke Postgres sementara (tanpa jaringan); semua catatan di atas dicocokkan dengan hasil restore |
| `restore-drill.sh` | latihan pertama saat parallel run (H-14 s.d. H-7), lalu bulanan | manusia | latihan lokal tanpa restic: dump, restore, bandingkan, dan ukur lama restore |
| Restore darurat | saat kejadian | manusia | [deploy.md](deploy.md) "Restore darurat" |

## 1. Yang dicatat saat backup

`backup.sh` menulis tiga berkas di samping dump (`/srv/omvi/backups/db/`), semuanya dihitung di dalam
satu transaksi `REPEATABLE READ` yang snapshot-nya dipakai `pg_dump`. Akibatnya angka-angka ini harus
**persis sama** dengan hasil restore, walau aplikasi sedang dipakai saat backup berjalan.

| Berkas | Isi |
|---|---|
| `row-counts.tsv` | jumlah baris setiap tabel di skema `public` |
| `checks.tsv` | `migrations`: jumlah migrasi Drizzle yang sudah diterapkan; `checksum:<tabel>`: md5 isi tabel bisnis terpilih (`settings packages customers subscriptions payments cash_transactions work_orders tickets`). Isi tiap baris di-hash, hash diurutkan lalu di-hash lagi, jadi urutan fisik baris tidak berpengaruh |
| `storage-manifest.tsv` | path relatif, ukuran, dan sha256 setiap file upload di `OMVI_STORAGE_DIR` |
| `backup-info.txt` | waktu, versi kode, ukuran dump, jumlah tabel, jumlah migrasi, jumlah file storage |

Tabel time-series (`onu_state_samples`, `onu_optical`, `traffic_samples`) hanya dibandingkan **jumlah
barisnya**: tabel itu besar dan terus bertambah, dan checksum isinya tidak menambah keyakinan.

Pengaturan di `/etc/omvi/backup.env` (semuanya opsional):

| Variabel | Bawaan | Arti |
|---|---|---|
| `BACKUP_CHECKSUM_TABLES` | delapan tabel di atas | tabel yang di-checksum (nama huruf kecil/angka/garis bawah; tabel yang tidak ada dilewati) |
| `BACKUP_STORAGE_HASH` | `1` | `0` = manifest hanya path dan ukuran (bila folder storage sangat besar) |
| `RESTORE_TEST_STORAGE_SAMPLE` | `5` | jumlah file acak yang direstore dari NAS dan dicocokkan ukuran + sha256 (`0` = lewati) |

## 2. Yang diperiksa uji restore mingguan

`restore-test.sh` (hasil tampil di menu **Status Server**) gagal bila salah satu berikut tidak cocok:

1. dump bisa direstore ke container Postgres sementara (TimescaleDB `pre_restore`/`post_restore`);
2. jumlah baris setiap tabel sama dengan `row-counts.tsv`;
3. tabel wajib (`user staff settings`) tidak kosong;
4. jumlah migrasi dan checksum tabel bisnis sama dengan `checks.tsv`;
5. sampel file storage (acak, 5 file) yang direstore dari NAS sama ukuran dan sha256-nya dengan manifest;
6. `.env.production` ada di snapshot (peringatan saja bila tidak ada).

Snapshot yang dibuat sebelum fitur ini (tanpa `checks.tsv` / `storage-manifest.tsv`) tidak gagal;
pemeriksaan yang tidak bisa dilakukan menjadi **peringatan** sampai backup malam berikutnya.
Selisih jumlah file storage (upload yang masuk saat backup berjalan) juga hanya peringatan.

## 3. Latihan bulanan

Tujuan: memastikan **orang** yang akan memulihkan sistem tahu langkahnya, dan mengukur RTO nyata.
**Latihan pertama** dilakukan **manual di server produksi selama parallel run, pada rentang H-14 sampai H-7**
sebelum go-live (keputusan #143), oleh **pelaksana teknis dengan pemilik hadir mendampingi** (pemilik melihat langkahnya
dan tahu di mana password restic, kunci enkripsi, dan akses NAS disimpan). Sesudah itu lakukan **sekali sebulan**,
di hari yang tenang, oleh dua orang bergantian (supaya tidak bergantung pada satu orang). Catat hasilnya di tabel
bagian 5, termasuk latihan pertama. Latihan pertama dianggap lulus bila: uji restore otomatis hijau, bagian 3.2
**BERHASIL**, dan RTO terukur masih di bawah target bagian 6 (kalau tidak, catat penyebab dan tindak lanjutnya sebelum
go-live; lihat juga [cutover.md](cutover.md) bagian 2.1 dan 3).

Catatan pengerasan container (keputusan #142): filesystem container Postgres **read-only**, jadi semua skrip di
atas mengalirkan dump lewat stdin/stdout dan tidak menulis ke dalam container; jangan menyalin dump ke `/tmp`
di dalam container (tmpfs kecil di RAM).

### 3.1 Sebelum mulai (5 menit)

```bash
./infra/prod.sh preflight --checks backup      # backup terakhir sukses? uji restore terakhir?
sudo systemctl start omvi-restore-test         # uji restore penuh dari NAS, bukan dari staging
journalctl -u omvi-restore-test -n 80 --no-pager
```

Baca hasilnya di menu **Status Server**: "Uji restore terakhir" harus sukses dan baru saja berjalan.
Bila gagal, **berhenti di sini**: selidiki penyebabnya dulu (bagian 4), latihan tidak ada artinya
sebelum uji restore otomatis hijau.

### 3.2 Latihan restore lokal dengan pengukuran RTO

`restore-drill.sh` mengambil dump dari database yang sedang berjalan, merestorenya ke database
**sementara** di Postgres yang sama (`<nama>_restore_drill`), membandingkan semuanya, lalu menghapus
database sementara itu. Database sumber hanya dibaca. Jalankan di luar jam sibuk (dump dan restore
memakai CPU dan disk).

```bash
sudo ./infra/backup/restore-drill.sh \
  --container omvi-prod-postgres-1 --db omvi --user omvi \
  --storage-dir /srv/omvi/storage
```

(Nama container: `./infra/prod.sh ps` atau `docker ps`.) Opsi `--keep` mempertahankan database
sementara untuk diperiksa manual; hapus sesudahnya dengan
`docker exec <container> dropdb -U omvi omvi_restore_drill`.

Keluaran yang diharapkan (ringkas):

```
[omvi-restore-drill] Sumber: omvi (container ...); sementara: omvi_restore_drill
[omvi-restore-drill] Dump: 41337002 byte dalam 7 detik
[omvi-restore-drill] Restore selesai dalam 21 detik (total 28 detik)
[omvi-restore-drill] Jumlah baris 86 tabel: semua cocok
PEMERIKSAAN    BACKUP    RESTORE    STATUS
migrations     26        26         OK
checksum:...   ...       ...        OK
[omvi-restore-drill] File storage diperiksa: 412, beda: 0
[omvi-restore-drill] Latihan restore BERHASIL: omvi -> omvi_restore_drill utuh (migrasi, jumlah baris, checksum, storage)
```

Exit code 0 = utuh; selain itu skrip mencetak tabel yang **BEDA** atau **HILANG** dan berhenti dengan
pesan "restore TIDAK utuh". Angka "Dump ... detik" dan "Restore selesai dalam ... detik" adalah
perkiraan RTO bagian database; tambahkan waktu menyalin file storage dan menyalakan ulang stack.

Catatan: jumlah baris dan checksum sumber dihitung **sebelum** dump. Bila aplikasi menulis di antara
keduanya, tabel yang aktif (mis. `audit_logs`, sampel poller) bisa terlihat beda; ulangi di saat sepi
atau hentikan `api worker poller` sebentar.

### 3.3 Restore penuh dari NAS (dua kali setahun)

Dua kali setahun (mis. Januari dan Juli), ikuti **seluruh** "Restore darurat" di
[deploy.md](deploy.md) di server cadangan atau VM: ambil snapshot dari NAS dengan password restic dari
password manager, restore database dan storage, jalankan stack, login, buka satu pelanggan, satu foto
lampiran, dan halaman Status Server. Ini satu-satunya latihan yang membuktikan password restic,
akses NAS, dan `OMVI_ENCRYPTION_KEY` yang tersimpan memang bisa dipakai.

### 3.4 Setelah latihan

- Pastikan tidak ada sisa: `docker exec <container> psql -U omvi -c '\l'` tidak menampilkan
  database `*_restore_drill`; folder `/tmp/omvi-restore-drill.*` sudah terhapus.
- Isi satu baris di tabel bagian 5.
- Bila RTO melewati target (bagian 6), catat penyebabnya dan tindak lanjutnya.

## 4. Bila ada yang BEDA

| Gejala | Kemungkinan penyebab | Tindakan |
|---|---|---|
| Satu tabel aktif beda jumlah baris (drill) | aplikasi menulis di antara penghitungan dan dump | ulangi saat sepi; bukan masalah backup |
| `migrations` beda | restore ke image/versi lain, atau dump terpotong | jalankan ulang; bandingkan `backup-info.txt` (git_commit) |
| `checksum:<tabel>` beda, jumlah baris sama | data rusak atau berubah saat disalin; ekstensi/collation Postgres beda antara server dan container uji | **jangan abaikan**; bandingkan versi Postgres/TimescaleDB (`RESTORE_TEST_IMAGE` harus sama dengan produksi) |
| `HILANG` di jumlah baris | tabel tidak ikut terestore (`--exit-on-error` seharusnya menghentikan lebih awal) | cek log `pg_restore`, ruang disk container uji |
| file storage hilang / sha256 beda | file diubah setelah backup, NAS/disk bermasalah | `restic check --read-data-subset=5%` di NAS |
| uji restore: "tabel wajib kosong" | dump dari database kosong (salah container?) | periksa `backup-info.txt` dan nama database |
| Timeout menyalakan Postgres uji | RAM kurang, image belum ada | `RESTORE_TEST_MEM_LIMIT`, `docker pull` image yang sama dengan produksi |

## 5. Catatan latihan

| Tanggal | Pelaksana | Ukuran dump | Dump (dtk) | Restore (dtk) | Migrasi | Beda | Catatan |
|---|---|---|---|---|---|---|---|
| (latihan pertama, produksi, H-14 s.d. H-7; pelaksana teknis + pemilik hadir) | | | | | | | |
| (isi tiap bulan) | | | | | | | |

Hasil pengukuran pada data sintetis (bukan produksi) ada di bagian 7.

## 6. Target

| Ukuran | Target | Alasan |
|---|---|---|
| RTO database + storage (restore ke server yang sama) | di bawah 1 jam | ISP kecil, restore dilakukan manual di luar jam sibuk. **Disetujui pemilik (#143)** |
| RPO (data yang bisa hilang) | maksimal 24 jam | backup malam; transaksi hari itu dicatat ulang dari bukti bayar/kuitansi. **Disetujui pemilik (#143)** |
| Umur backup sukses terakhir | maksimal 36 jam | ditandai terlambat di Status Server |
| Uji restore sukses terakhir | maksimal 14 hari | preflight memberi peringatan bila lebih lama |

## 7. Hasil pengukuran di data sintetis

Dijalankan pada database uji beban (data sintetis, lihat [performa.md](performa.md)) di Postgres 18 +
TimescaleDB dalam Docker di laptop pengembangan.

| Database | Ukuran dump | `pg_dump` | `pg_restore` | Total | Hasil |
|---|---:|---:|---:|---:|---|
| 2.000 pelanggan (0,8 GB, 4,0 juta baris time-series) | 410 MB | 100 detik | 57 detik | 2 menit 37 detik | 74 tabel cocok, 24 migrasi, 8 checksum cocok, 9 file storage cocok |
| 10.000 pelanggan (3,2 GB, 20 juta baris time-series) | 2,0 GB | 73 detik | 450 detik | 8 menit 43 detik | 74 tabel cocok, 24 migrasi, 8 checksum cocok, 9 file storage cocok |

Waktu `pg_dump` bergantung pada pipa Docker ke disk lokal dan mesin yang sibuk (angka 2.000 pelanggan terlihat
lebih lambat dari 10.000 karena derau). `pg_restore` didominasi **pembangunan ulang indeks tabel time-series**
(7,5 juta + 6,1 juta + 6,6 juta baris): inilah bagian yang tumbuh paling cepat. RTO database 10.000 pelanggan
di kisaran 10 menit; tambahkan waktu menyalin file storage dan menyalakan ulang stack. Jalur kegagalan
(baris berbeda, hilang, isi berbeda, file storage rusak atau ekstra) dilindungi tes otomatis di
`apps/api/test/deploy-config.test.ts`.

**Peringatan ruang disk**: dump disalin ke folder sementara di mesin yang menjalankan skrip (`TMPDIR`, bawaan
`/tmp`). Pada database besar siapkan ruang sebesar ukuran dump atau arahkan `TMPDIR` ke disk yang lega
(kegagalan "There is not enough space on the disk" pada percobaan pertama datang dari sini).

Pada produksi angkanya bergantung pada disk server; ukur sendiri lewat bagian 3.2.
