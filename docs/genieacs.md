# GenieACS (TR-069) untuk ONT

Integrasi **opsional** dengan [GenieACS](https://genieacs.com), server ACS (TR-069/CWMP) sumber terbuka. Dengan ACS, ERP dapat
membaca info ONT lintas merek (model, firmware, SSID WiFi, klien yang terhubung, status WAN PPPoE, uptime, daya optik bila
ONT menampilkannya) dan, bila diizinkan, me-reboot ONT atau mengganti SSID/password WiFi.

Prinsip keamanan:

- **Mati bawaan.** Tanpa dinyalakan di Pengaturan, tidak ada satu pun permintaan ke GenieACS.
- **Hanya-baca bawaan.** Setelah dinyalakan, ERP hanya membaca. Tugas tulis (reboot, ganti WiFi) tercatat sebagai
  **dry-run** sampai owner menyalakan **Tugas tulis live** (`liveWrites`). Menyalakan/mematikannya masuk audit log.
- **Daftar putih.** Satu-satunya parameter yang pernah ditulis: SSID dan password WiFi. `factoryReset` dan `download`
  (firmware) diblokir di klien; ERP tidak punya jalur untuk membukanya.
- **NBI tidak pernah publik.** Alamat NBI divalidasi harus jaringan lokal (IP privat, loopback, atau nama internal). Server
  tidak pernah mengambil URL dari input pengguna.
- **Password tidak disimpan di snapshot.** Password WiFi baru hanya ada terenkripsi (AES-256-GCM) di baris antrean sampai
  job selesai, lalu dikosongkan; tidak pernah masuk riwayat, hasil, error, atau audit log.

## Arsitektur

```
ONT ──TR-069 (7547)──▶ genieacs-cwmp ─┐
                        genieacs-fs    ├─ MongoDB (jaringan internal)
ERP worker ──NBI (7557)▶ genieacs-nbi ─┘
ERP API ──▶ antrean "acs-actions" ──▶ worker ──▶ NBI
```

- `apps/worker` menyalin daftar perangkat dari NBI ke tabel `acs_devices` setiap `refreshMinutes` dan menautkannya ke layanan.
- API tidak pernah berbicara dengan GenieACS; ia hanya mencatat permintaan di `acs_action_runs` dan mengantre job.
- NBI hanya dijangkau worker (jaringan compose `acs`); API, Caddy, dan host tidak.

## Pemasangan (compose produksi)

GenieACS dan MongoDB ada di compose profile **`acs`** (mati bawaan). Image GenieACS dibangun dari paket npm resmi `genieacs`
dengan versi dikunci (`GENIEACS_VERSION`, bawaan 1.2.13); MongoDB memakai versi terkunci (`MONGO_IMAGE`).

1. Isi di `.env.production`:

   ```
   COMPOSE_PROFILES=acs            # tambahkan ke profile yang sudah ada, mis. wa,acs
   ACS_CWMP_BIND=<IP LAN/VLAN manajemen server yang bisa dijangkau ONT>
   ACS_CWMP_PORT=7547
   GENIEACS_NBI_URL=http://genieacs-nbi:7557
   ```

2. Bangun dan jalankan:

   ```
   ./infra/prod.sh build genieacs-cwmp
   ./infra/prod.sh up -d
   ./infra/prod.sh ps
   ```

3. Di ERP: **Pengaturan > GenieACS**: isi alamat NBI (tombol saran server mengisi `GENIEACS_NBI_URL`), centang
   **Aktifkan integrasi**, simpan, lalu **Tes koneksi** dan **Sinkron sekarang**.
4. Antarmuka web GenieACS (opsional, untuk membuat preset/provision dan melihat parameter mentah): profile `acs-ui`, hanya di
   `127.0.0.1:3300`. Isi `GENIEACS_JWT_SECRET` (min. 32 karakter acak: `openssl rand -hex 32`), jalankan
   `COMPOSE_PROFILES=acs,acs-ui`, akses lewat SSH tunnel (`ssh -L 3300:127.0.0.1:3300 server`). Buat pengguna admin
   pada akses pertama. Matikan lagi bila tidak dipakai.

Untuk pengembangan lokal tanpa compose produksi, jalankan GenieACS sendiri (mis. paket npm `genieacs` + MongoDB lokal) dan isi
alamat NBI `http://127.0.0.1:7557`.

## Menghubungkan ONT ke ACS

Di ONT (menu **Management > TR-069** pada ZTE F609/F670L/F672Y), isi:

| Kolom | Nilai |
|---|---|
| ACS URL | `http://<IP manajemen server>:7547` |
| ACS username/password | bebas, sama dengan yang dipasang di GenieACS (disarankan unik, bukan password pelanggan) |
| Periodic Inform | aktif, interval 3600 detik (atau sesuai kebutuhan) |
| Connection Request | aktif (agar ACS bisa meminta ONT menghubunginya) |

Cara menerapkan massal (mis. lewat OLT/OMCI atau template ONT) bergantung pada firmware; uji pada satu ONT dulu. Perangkat muncul
di **NOC > Perangkat ACS** setelah inform pertama dan sinkron berikutnya.

## Penautan perangkat ke pelanggan

Setiap sinkron mencocokkan perangkat ACS ke layanan **aktif (belum berhenti)**:

1. **SN ONT** ke `onu_devices.gpon_sn` layanan. Format SN ZTE dikenali: `ZTEGC0E7D839`, heksadesimal 16 digit
   (`5A544547C0E7D839`), dengan awalan `SN:` atau pemisah.
2. **Username PPPoE** yang terbaca di WAN ONT ke `subscriptions.pppoe_username`.

Aturan: satu layanan paling banyak satu perangkat. Bila SN dan PPPoE menunjuk layanan berbeda, atau satu kunci cocok ke lebih
dari satu layanan, perangkat **tidak ditautkan otomatis** dan ditandai konflik (tautkan manual di NOC > Perangkat ACS). Tautan
manual tidak pernah ditimpa sinkron; perangkat yang dilepas manual tidak ditautkan ulang otomatis.

## Pengaturan

| Kunci | Bawaan | Arti |
|---|---|---|
| `enabled` | mati | Nyalakan integrasi. |
| `nbiUrl` | kosong | Alamat NBI (jaringan lokal). |
| `refreshMinutes` | 15 | Interval sinkron perangkat (5-1440). |
| `staleInformHours` | 24 | Inform lebih lama dari ini ditandai basi di NOC. |
| `liveWrites` | mati | Tugas tulis benar-benar dikirim. Mati = dry-run. |
| `wifiChangeVia` | `olt` | Jalur ganti WiFi pelanggan: OLT (CLI) atau ACS. Hanya satu jalur aktif. |

Kredensial NBI (bila NBI di balik proxy ber-Basic-auth) disimpan terenkripsi dan tidak pernah ditampilkan kembali. GenieACS
sendiri **tidak punya otentikasi NBI bawaan**; pertahanan utamanya adalah isolasi jaringan di bawah ini.

## Keamanan jaringan

- **CWMP (7547)** adalah satu-satunya port yang dipublikasikan, ke `ACS_CWMP_BIND`. Ia harus terjangkau **hanya dari
  jaringan ONT/manajemen**. Port yang dipublikasikan Docker **tidak disaring `ufw`**; batasi sumbernya di firewall/MikroTik
  (rantai `DOCKER-USER` atau filter forward di router) ke rentang jaringan ONT saja.
- **Jangan** mengarahkan 7547 lewat Nginx Proxy Manager/Cloudflare ke internet. Tidak ada rute publik untuk ACS; ONT pelanggan
  menjangkaunya lewat jaringan manajemen, bukan lewat domain publik.
- **NBI (7557)** dan **FS (7567)** tidak dipublikasikan. Jangan menambahkan `ports:` untuk keduanya.
- MongoDB hanya di jaringan `data` (internal, tanpa akses keluar) dan tidak dipublikasikan.
- Pasang autentikasi koneksi di GenieACS (ACS username/password pada ONT dan `cwmp.auth` di konfigurasi GenieACS) agar
  hanya ONT milik ERP yang terdaftar; ganti ACS username/password bawaan ONT.

## Verifikasi di lapangan (wajib sebelum liveWrites)

Pemetaan parameter (`packages/genieacs/src/maps.ts`) mengikuti TR-098 (`InternetGatewayDevice.*`, F609/F670L) dan TR-181
(`Device.*`, F672Y). Nama parameter vendor, terutama **daya optik** dan penanda band, berbeda antar firmware. Sebelum
menyalakan `liveWrites`:

1. Hubungkan satu ONT uji, buka dokumen perangkat di UI GenieACS dan cocokkan dengan kartu **Perangkat (ACS)** di profil.
2. Jalankan **Ganti WiFi** dalam dry-run dan periksa daftar parameter yang akan ditulis.
3. Nyalakan `liveWrites` hanya setelah satu ONT uji berhasil diganti WiFi-nya dan terverifikasi (SSID dibaca ulang).

## Pemecahan masalah

| Gejala | Penyebab umum |
|---|---|
| Tes koneksi: "tidak bisa dihubungi" | NBI mati/alamat salah; dari container worker gunakan nama service `genieacs-nbi`. |
| "Kredensial NBI ditolak" | Proxy di depan NBI meminta Basic auth; isi kredensial di Pengaturan. |
| Perangkat tidak muncul | ONT belum inform; periksa ACS URL dan jalur jaringan ONT ke port 7547. |
| Tugas "mengantre" | ONT tidak terjangkau connection request; tugas dijalankan saat ONT inform berikutnya. |
| Perangkat konflik penautan | SN dan username PPPoE menunjuk layanan berbeda; tautkan manual. |

## Keputusan yang menunggu owner

- Jaringan/VLAN ONT mana yang boleh menjangkau port CWMP (nilai `ACS_CWMP_BIND` dan aturan firewall).
- Kapan `liveWrites` dinyalakan (setelah uji pada satu ONT).
- Apakah pembangunan image GenieACS dari paket npm resmi di server produksi dapat diterima (butuh akses internet saat build).
