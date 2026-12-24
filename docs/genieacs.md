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

## Keputusan pemasangan (owner, 17 Des 2026)

- **GenieACS DIPASANG di VLAN manajemen ONT** (#119): `ACS_CWMP_BIND` = IP server **di VLAN manajemen itu**, port 7547 dibatasi di
  firewall/MikroTik **hanya dari rentang ONT**, dan **diuji dengan satu ONT dulu**.
- **Bertahap** (#120): satu ONT uji **milik kantor** dibaca dulu (hanya-baca), lalu **dry-run** ganti WiFi; **`liveWrites` dinyalakan
  owner hanya setelah itu berhasil** (bagian "Verifikasi di lapangan").
- **Dibangun sendiri dan diarsipkan** (#121): image dibangun **lokal** dari paket npm `genieacs@1.2.13` (versi dikunci), lalu
  **diarsipkan ke NAS** dengan `docker save` supaya server bisa dipulihkan tanpa npm/internet (`./infra/prod.sh acs-image-archive` dan
  `acs-image-restore`, di bawah).

## Pemasangan (compose produksi)

GenieACS dan MongoDB ada di compose profile **`acs`** (mati bawaan sampai dipasang sesuai langkah ini). Image GenieACS dibangun dari
paket npm resmi `genieacs` dengan versi dikunci (`GENIEACS_VERSION`, bawaan 1.2.13); MongoDB memakai versi terkunci (`MONGO_IMAGE`).

1. Isi di `.env.production` (contoh memakai rentang dokumentasi `192.0.2.0/24`; ganti dengan IP VLAN manajemen ONT yang sebenarnya):

   ```
   COMPOSE_PROFILES=acs            # tambahkan ke profile yang sudah ada, mis. wa,acs
   ACS_CWMP_BIND=192.0.2.50        # IP server DI VLAN manajemen ONT (bukan 0.0.0.0, bukan 127.0.0.1)
   ACS_CWMP_PORT=7547
   GENIEACS_NBI_URL=http://genieacs-nbi:7557
   ```

   Server perlu antarmuka/IP di VLAN itu (mis. sub-interface VLAN di Ubuntu atau port trunk dari switch). `./infra/prod.sh preflight`
   GAGAL bila `ACS_CWMP_BIND=0.0.0.0` dan memberi peringatan untuk container CWMP yang terbuka ke semua antarmuka.

2. **Batasi port 7547 hanya dari rentang ONT** sebelum menyalakan apa pun. Port yang dipublikasikan Docker **melewati `ufw`**, jadi `ufw`
   saja **tidak melindungi** (aturan ufw tidak berlaku untuk port container). Pasang aturan di MikroTik (atau firewall di antara
   VLAN ONT dan server), contoh dengan rentang ONT `192.0.2.64/26` dan server `192.0.2.50`:

   ```
   /ip firewall filter add chain=forward action=accept protocol=tcp dst-address=192.0.2.50 dst-port=7547 src-address=192.0.2.64/26 comment="ACS: hanya rentang ONT"
   /ip firewall filter add chain=forward action=drop protocol=tcp dst-address=192.0.2.50 dst-port=7547 comment="ACS: selain ONT ditolak"
   ```

   Letakkan sebelum aturan accept umum, lalu uji dari komputer di luar rentang ONT: `curl -m 5 http://192.0.2.50:7547/` harus gagal/timeout.
   Bila server dan ONT satu segmen L2 tanpa router di antaranya, pasang pembatasan yang sama di host (rantai `DOCKER-USER` iptables/nftables).

3. Bangun, arsipkan ke NAS, dan jalankan:

   ```
   ./infra/prod.sh build genieacs-cwmp                         # butuh internet sekali (npm); versi dikunci GENIEACS_VERSION
   ./infra/prod.sh acs-image-archive /mnt/nas-omvi/acs-image   # docker save + gzip + .sha256 ke folder NAS
   ./infra/prod.sh up -d --wait
   ./infra/prod.sh ps                                          # mongodb, genieacs-cwmp, genieacs-nbi, genieacs-fs healthy
   ```

   Memulihkan image di server baru (tanpa internet): `./infra/prod.sh acs-image-restore /mnt/nas-omvi/acs-image/omvi-genieacs-1.2.13.tar.gz`.
   Perintah itu memeriksa checksum (`.sha256` di samping arsip) lalu `docker load`; compose memakai `pull_policy: never` untuk image ini,
   jadi **harus** sudah ada di server sebelum `up -d`. Ulangi `acs-image-archive` setiap kali `GENIEACS_VERSION` dinaikkan.

4. Uji **satu ONT milik kantor** (bukan pelanggan) dengan urutan di bagian "Verifikasi di lapangan": arahkan ACS URL ONT itu, uji hanya-baca,
   lalu dry-run ganti WiFi, dan **baru sesudah itu** owner menyalakan `liveWrites`. ONT pelanggan baru dihubungkan setelah uji ini berhasil.

5. Di ERP: **Pengaturan > Jaringan & pengaman > GenieACS (TR-069) untuk ONT**: isi alamat NBI (tombol saran server
   mengisi `GENIEACS_NBI_URL`), centang **Aktifkan integrasi**, simpan, lalu **Tes koneksi** dan **Sinkron sekarang**.
   Saklar `liveWrites` ada di blok **Saklar perangkat live** di bagian yang sama, bersama saklar router dan OLT.
6. Antarmuka web GenieACS (opsional, untuk membuat preset/provision dan melihat parameter mentah): profile `acs-ui`, hanya di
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

Di halaman **Perangkat ACS**, tombol **Lepas tautan** (bertulisan, bukan ikon saja) meminta konfirmasi lebih dulu; yang
berubah hanya tautan di ERP, ONT tidak disentuh. Dialog **Tautkan** punya kolom cari berlabel dan menulis keadaannya:
memuat, gagal (dengan "Coba lagi"), atau tidak ada kandidat.

## Mode tugas tulis di layar

Di bawah judul **Perangkat ACS** ada strip **Mode perangkat** untuk GenieACS: "Simulasi" (isian abu bertepi putus-putus)
selama `liveWrites` mati dan "LIVE" (chip merah padat) bila menyala. Strip hanya tampil selama integrasi menyala: bila
integrasi mati halaman menulis "Integrasi GenieACS belum diaktifkan" tanpa strip, dan bila status gagal dimuat halaman
hanya menampilkan galat dengan tombol "Coba lagi" (tanpa strip "Mode tidak diketahui"). Kartu ACS di profil pelanggan memakai label yang sama pada tombolnya: **Simulasikan reboot ONT** dan
**Simulasikan ganti WiFi** (biru) saat simulasi, **Reboot ONT (LIVE)** dan **Ganti WiFi (LIVE)** (merah) saat live.
Riwayat tugas memakai status "Diantrekan", "Simulasi", "Berhasil", "Gagal", dan seterusnya, dengan chip mode per tugas.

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
- MongoDB hanya di jaringan `acsdb` (internal, tanpa akses keluar, terpisah dari jaringan `data` milik Postgres/Valkey) dan tidak dipublikasikan.
- Pasang autentikasi koneksi di GenieACS (ACS username/password pada ONT dan `cwmp.auth` di konfigurasi GenieACS) agar
  hanya ONT milik ERP yang terdaftar; ganti ACS username/password bawaan ONT.

## Verifikasi di lapangan (wajib sebelum liveWrites; satu ONT kantor dulu)

Urutan bertahap (keputusan #120): **1.** satu ONT uji milik kantor **dibaca** (hanya-baca, `liveWrites` mati); **2.** **dry-run** ganti WiFi pada
ONT itu; **3.** setelah keduanya cocok, **owner** menyalakan `liveWrites` dan mengganti WiFi ONT uji itu dengan benar-benar; **4.** baru ONT
lain/pelanggan.


Pemetaan parameter (`packages/genieacs/src/maps.ts`) mengikuti TR-098 (`InternetGatewayDevice.*`, F609/F670L) dan TR-181
(`Device.*`, F672Y). Nama parameter vendor, terutama **daya optik** dan penanda band, berbeda antar firmware. Sebelum
menyalakan `liveWrites`:

1. Hubungkan satu ONT uji, buka dokumen perangkat di UI GenieACS dan cocokkan dengan kartu **Perangkat (ACS)** di profil.
2. Jalankan **Simulasikan ganti WiFi** (dry-run) dan periksa daftar parameter yang akan ditulis.
3. Nyalakan `liveWrites` hanya setelah satu ONT uji berhasil diganti WiFi-nya dan terverifikasi (SSID dibaca ulang).

## Pemecahan masalah

| Gejala | Penyebab umum |
|---|---|
| Tes koneksi: "tidak bisa dihubungi" | NBI mati/alamat salah; dari container worker gunakan nama service `genieacs-nbi`. |
| "Kredensial NBI ditolak" | Proxy di depan NBI meminta Basic auth; isi kredensial di Pengaturan. |
| Perangkat tidak muncul | ONT belum inform; periksa ACS URL dan jalur jaringan ONT ke port 7547. |
| Tugas "mengantre" | ONT tidak terjangkau connection request; tugas dijalankan saat ONT inform berikutnya. |
| Perangkat konflik penautan | SN dan username PPPoE menunjuk layanan berbeda; tautkan manual. |

## Keputusan dan yang masih diisi saat deploy

Sudah diputuskan owner: GenieACS dipasang di VLAN manajemen ONT (#119), bertahap dengan satu ONT kantor (#120), image dibangun sendiri dari
`genieacs@1.2.13` dan diarsipkan ke NAS (#121; pembangunan di server butuh internet sekali).

Diisi saat deploy ([deploy.md](deploy.md) bagian 4, "Isian saat deploy"):

- IP server di VLAN manajemen ONT (nilai `ACS_CWMP_BIND`) dan rentang ONT yang boleh menjangkau port 7547 (aturan firewall).
- Tanggal `liveWrites` dinyalakan owner (setelah uji satu ONT berhasil).
