# Keamanan OMVI ERP: model ancaman, daftar periksa, dan temuan

Dokumen ini hasil review keamanan menyeluruh (gelombang 5). Isinya: siapa yang kita lawan (model ancaman),
daftar periksa dengan status tiap butir, dan semua temuan lengkap dengan tingkat keparahan serta commit perbaikannya.
Kebijakan pelaporan celah ada di [`SECURITY.md`](../SECURITY.md). Repo ini **publik**: tidak ada rahasia atau data
pelanggan di dalamnya (lihat bagian "Rahasia").

Tidak ada fitur baru di review ini. Perilaku hanya diubah bila ada bug nyata, dan tiap perbaikan punya tes regresi.
Kolom "Sementara dipakai" di ROADMAP tetap berlaku; keputusan yang butuh jawaban pemilik ada di bagian
"Pertanyaan untuk pemilik" di akhir.

## 1. Model ancaman

### Aset yang dilindungi

| Aset | Mengapa penting |
|---|---|
| Data pelanggan (nama, HP, alamat, KTP, titik koordinat) | Data pribadi; KTP paling sensitif |
| Kredensial perangkat (MikroTik, OLT, GenieACS, superadmin ONT) dan password PPPoE | Bisa dipakai mengambil alih jaringan |
| Kunci enkripsi `OMVI_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, kunci payment gateway & WAHA | Membuka semua rahasia lain / memalsukan pembayaran |
| Data keuangan (tagihan, pembayaran, kas) | Integritas pembukuan |
| Ketersediaan jaringan pelanggan | Aksi salah (isolir massal, hapus secret) memutus layanan |

### Batas kepercayaan dan penyerang

1. **Aplikasi staf (LAN, di belakang NPM).** Pengguna terautentikasi dengan peran berbeda. Ancaman: pegawai
   menaikkan hak sendiri atau mengakses data di luar perannya, akun dicuri (password lemah, brute force), halaman
   web lain memaksa browser staf mengirim permintaan (CSRF), XSS lewat data pelanggan.
2. **Halaman publik dan portal pelanggan (internet).** Tanpa login (halaman isolir, cek tagihan) atau dengan OTP WA
   (portal). Ancaman: enumerasi pelanggan, brute force OTP, scraping data pribadi, beban berlebih, pelanggan A
   melihat data pelanggan B.
3. **Webhook (internet, tanpa sesi).** Payment gateway (Midtrans/Xendit) dan WAHA. Ancaman: pembayaran palsu,
   pengiriman ulang (replay), banjir permintaan.
4. **Akses ke perangkat (keluar dari server).** MikroTik, OLT ZTE, GenieACS, WAHA, payment gateway. Ancaman:
   SSRF (admin mengisi alamat perangkat yang menunjuk layanan internal atau metadata cloud), aksi tulis tak
   sengaja ke perangkat produksi, kredensial bocor lewat log atau respons.
5. **Infrastruktur.** Container, jaringan Docker, dependensi npm, CI. Ancaman: layanan data terbuka ke jaringan,
   container berjalan sebagai root, dependensi rentan.

Di luar cakupan: keamanan fisik server, keamanan akun GitHub/Cloudflare pemilik, dan serangan terhadap perangkat
pelanggan sendiri.

### Prinsip pertahanan

- **Berlapis**: peran di API (bukan hanya di menu web), validasi zod di setiap batas, kredensial terenkripsi
  saat disimpan, jaringan Docker internal.
- **Aman secara bawaan**: dry-run menyala, portal mati, pendaftaran publik mati, semua perubahan rahasia dicatat
  di audit log tanpa nilainya.
- **Tes sebagai pagar**: tabel otorisasi deklaratif (`apps/api/test/authz-table.ts`) dipakai tes yang menelusuri
  semua route terdaftar; route baru tanpa entri membuat tes gagal.

## 2. Daftar periksa

Status: **OK** = sudah benar dan diuji; **DIPERBAIKI** = ada temuan, sudah diperbaiki (lihat bagian 3);
**DITERIMA** = risiko dipahami dan sengaja dibiarkan (alasan di bagian 4); **TERBUKA** = menunggu keputusan pemilik.

### Otorisasi dan akses objek

| Butir | Status | Bukti / catatan |
|---|---|---|
| Semua route x semua peran dalam satu tabel deklaratif | OK | `authz-matrix.test.ts`: 358 route; tanpa login 401, tanpa role 403, peran di luar tabel 403; entri usang atau route baru tanpa entri gagal |
| Daftar route terbuka (tanpa sesi) eksplisit | OK | Hanya `public`, `webhooks`, `portal` (OTP), `auth`; sisanya wajib sesi. `public` = isolir, cek tagihan, dan merek (`GET /api/public/brand`, `GET /api/public/company/logo`: hanya nama perusahaan dan logo, cache publik 5 menit, batas laju per IP) |
| "Bayar online" di listener isolir | OK | Alamat TCP asli dari rentang PPPoE (`PUBLIC_ISOLIR_TRUSTED_NETS`, via `resolveIsolirCaller`) membuat API mengembalikan `onlinePayUrl: null`; header klien tidak pernah dibaca |
| Penanda LIVE (`GET /api/system/device-modes`) | OK | Hanya owner, super admin, admin, NOC; hanya nama perangkat dan mode efektif, tanpa host atau kredensial |
| Akun tanpa role | DIPERBAIKI | F-01: kini 403 di semua route kecuali `ROLELESS_ALLOWED`: `GET /api/me` dan `GET /api/map/features` (keputusan owner: peta tanpa identitas pelanggan, tetap berlaku) |
| Pagar menu sebelum validasi body (WO, Tiket) | DIPERBAIKI | F-02 |
| Route `:id` memakai `uuidParam`; objek yang tidak ada = 404 | OK | Divalidasi di tiap route; portal selalu di-scope ke pelanggan sesi |
| Mass assignment | OK | Skema zod eksplisit per route; field tak dikenal dibuang |
| PATCH parsial tidak menimpa dengan default | DIPERBAIKI | F-05 |
| Admin tidak bisa menaikkan hak atau mengambil alih owner | DIPERBAIKI | F-04 |
| Batas ukuran halaman (pagination) | OK | Semua daftar punya `max`; laporan memakai `REPORT_MAX_PAGE_SIZE` |
| Pengaturan sensitif hanya owner/super admin | OK | `PUT /api/settings/:key` per kunci; hanya `payment_instructions` boleh admin; sakelar dry-run MikroTik/OLT dicatat di audit |

### Sesi, CSRF, password

| Butir | Status | Bukti / catatan |
|---|---|---|
| CSRF untuk API staf berbasis cookie | DIPERBAIKI | F-03: `middleware/csrf.ts` menolak `Sec-Fetch-Site: cross-site`, Origin asing/`null`; diuji di semua route staf |
| Cookie sesi | OK | `HttpOnly`, `SameSite=Lax`; produksi `Secure` + awalan `__Secure-` |
| Cookie portal | OK | Sesi terpisah dari staf; cookie staf pada route portal = 401; guard CSRF portal sendiri |
| Keluar (logout) mencabut sesi di server | OK | Diuji; PWA teknisi menghapus data lokal dan cache API setelah keluar |
| Akun nonaktif tidak bisa login/memakai sesi lama | OK | Diuji |
| Reset password / ganti password mencabut semua sesi | DIPERBAIKI | F-06 |
| Kebijakan password | DIPERBAIKI | F-07: minimum 8 (diturunkan dari 10 atas keputusan owner #128), maksimum 128, tolak password umum/berurutan/mengandung email atau nama; daftar password umum diperluas dengan variasi 8-9 karakter |
| Pembatas login | DIPERBAIKI | F-08: 5 gagal per (email, IP) per 15 menit, 20 gagal per email per jam (diperketat dari 50 atas keputusan owner #134), badan maks 4 KB |
| Pembatas OTP portal dan cek tagihan publik | OK | Pembatas per IP dan per identitas (`PUBLIC_LIMITS`, `limited()` di portal) |
| Pengungkapan rahasia (reveal) tercatat di audit | OK | Reveal password PPPoE hanya NOC/owner/super admin, dicatat di transaksi yang sama (`reveal_pppoe_password`), tanpa cache |
| Respons API tidak di-cache browser/proxy | DIPERBAIKI | F-09: `Cache-Control: no-store` bawaan untuk `/api/*` |
| Service worker tidak menyimpan data sensitif | OK | `sw-policy.ts`: daftar putih data teknisi saja; sesi, lampiran/KTP, `no-store`, `Set-Cookie` tidak pernah di-cache. Worker portal pelanggan (`public/portal-sw.js`, scope `/portal`) tidak memakai Cache Storage sama sekali dan tidak mencegat permintaan; dijaga `apps/web/tools/portal-sw.test.ts` |

### Input dan output

| Butir | Status | Bukti / catatan |
|---|---|---|
| SQL mentah | OK | Drizzle berparameter; `sql.raw` hanya dengan konstanta (nama tabel kabel dari peta enum) |
| Path traversal penyimpanan | OK | Kunci lampiran divalidasi regex + pemeriksaan path berada di dalam folder penyimpanan |
| Unggahan | OK | Ukuran dibatasi, jenis file diperiksa lewat magic bytes (bukan ekstensi/Content-Type klien), KTP hanya peran berwenang |
| XSS | OK | Tidak ada `dangerouslySetInnerHTML`; popup peta dan formatter ECharts di-escape; CSP `script-src 'self'` |
| Formula injection di ekspor | OK | CSV memberi awalan `'` pada sel berawalan `= + - @`; XLSX memakai teks inline |
| Open redirect | DIPERBAIKI | F-10: tujuan login hanya path internal, tanpa `//`, `\` atau karakter kontrol |
| SSRF alamat perangkat | DIPERBAIKI | F-11: link-local 169.254/16 (metadata cloud), 0.x, multicast, `fe80::/10`, hostname metadata ditolak untuk router, OLT, GenieACS NBI; loopback dan jaringan privat tetap boleh (perangkat memang di LAN) |
| Klien HTTP keluar tidak mengikuti redirect | DIPERBAIKI | F-12: payment gateway `redirect: "error"`; WAHA dan GenieACS sudah |
| Header keamanan | OK | Caddy: CSP ketat (lebih ketat lagi untuk portal dan isolir), HSTS, `frame-ancestors 'none'`, `nosniff`, Referrer-Policy |
| Pemindai barcode iPhone | OK | Dekoder JS murni `@zxing/library` 0.23.0 (dikunci tepat), dimuat malas hanya di pemindai teknisi; tanpa WebAssembly/`eval`/`new Function`, jadi CSP `script-src 'self'` tidak dilonggarkan (tanpa `wasm-unsafe-eval`). `Permissions-Policy` sudah `camera=(self)`; gambar kamera diproses di perangkat dan tidak dikirim ke server |

### Rahasia dan log

| Butir | Status | Bukti / catatan |
|---|---|---|
| Rahasia terenkripsi saat disimpan (AES-256-GCM) | OK | Kolom `*_enc`; tes skema memastikan kolom bernama password/secret/token/api key/credential selalu `_enc` atau `_hash` (`security.test.ts`) |
| Rahasia tidak pernah dikirim balik atau dicatat | OK | Respons memakai penanda "sudah diisi"; audit log menyamarkan field rahasia; tes di network/acs/olt memeriksa respons |
| Log error tanpa nilai parameter | DIPERBAIKI | F-13: `DrizzleQueryError` memuat nilai parameter query; kini dicatat lewat `formatErrorForLog` |
| Rotasi kunci enkripsi | OK | Menemukan kolom `*_enc` otomatis dari `information_schema`; diuji (`key-rotation.test.ts`) |
| `.env*.example` tanpa nilai asli | OK | Semua rahasia kosong atau placeholder; tes `deploy-config` memastikan; CI memindai dengan gitleaks |
| Token sesi tersimpan apa adanya di tabel `session` | DITERIMA | Standar better-auth; DB tidak terbuka keluar |

### Impor Data (unggahan spreadsheet dari web)

Cara kerja dan kontrak API ada di [migrasi.md](migrasi.md#impor-lewat-web-menu-impor-data). Menu ini menerima berkas dari pengguna dan bisa mengubah data pelanggan dan keuangan, jadi kontrol utama di bawah dicabut satu per satu dan dipastikan ada tes bernama yang gagal.

| Butir | Status | Bukti / catatan |
|---|---|---|
| Siapa yang boleh memakai | OK | Sembilan route `/api/sheet-import/*` hanya untuk owner dan super admin (`requireRole()` tanpa peran tambahan); admin dan peran lain 403, tanpa login 401. Ada di `authz-table.ts` dan daftar tulis-tangan `authz-matrix.test.ts` |
| Menyimpan dibatasi per tingkat | OK | Kunci penyimpanan tertutup secara bawaan, menutup sendiri setelah 4 jam, dicek ulang DI DALAM transaksi penyimpanan. Langkah keuangan dan mode timpa hanya untuk peran `owner` (super admin 403 `owner_only`), butuh login tidak lebih tua dari 8 jam, frasa yang diketik, dan catatan cadangan. Diuji di `sheet-import-apply.test.ts`. Kunci itu sendiri (`PUT /lock`) hanya bisa diubah peran `owner` (super admin 403 `owner_only`), membukanya butuh login tidak lebih tua dari 8 jam (`reauth_required`), dan penolakannya diaudit sebagai `sheet_import.lock_rejected` tanpa data lain; diuji di `sheet-import.test.ts` (blok "kunci penyimpanan") |
| Simulasi sekali pakai yang terikat | OK | Satu `reviewId` per simulasi, terikat pada langkah, mode, sidik jari berkas, rencana, dan digest; habis setelah dipakai atau 30 menit. Rencana dihitung ulang di dalam transaksi (`plan_changed`), digest hasil tulis dibandingkan (`digest_changed`) |
| Simulasi tidak menyimpan dan tidak menggantung | OK | Satu jalur transaksi di seluruh server (`pg_try_advisory_xact_lock`, yang kedua dijawab `busy`), `lock_timeout` 3 detik, `statement_timeout` 30 detik, selalu di-rollback; tabel yang dikunci proses lain tidak membuat run menunggu |
| Berkas jahat | OK | Dibaca di proses anak terpisah (heap 160 MB, dihentikan paksa setelah 20 detik, lingkungan tanpa `DATABASE_URL`/kunci enkripsi, satu pembacaan sekaligus). Pra-pindai zip dan XML menolak rasio kompresi, jumlah entri, DOCTYPE/ENTITY, makro, tag baris/sel yang tidak kanonik, dan melebihi batas baris, kolom, atau sel. Lebih dari 25 kasus jahat diuji lewat proses anak sungguhan (`sheet-import.test.ts`, `sheet-import-parse-host.test.ts`, `packages/sheet-import/test/parse.test.ts`) |
| Galat database tidak bocor | OK | `formatImportError` hanya menerjemahkan kode PostgreSQL (tanpa SQL, nilai parameter, atau isi sel); galat tak terduga dijawab `internal` dengan nomor permintaan saja |
| Audit tanpa data pelanggan | OK | Tipe `ImportAuditFacts` hanya membolehkan hitungan, kode, digest, dan 8 karakter pertama hash berkas; tes memindai semua baris audit impor untuk nama berkas, isi sel, dan password |
| Kunci penyimpanan tidak bisa dibaca atau ditulis lewat pengaturan | OK | `sheet_import_lock` disaring dari `GET /api/settings` dan ditolak oleh `PUT /api/settings/:key` |
| Laju dan ukuran | OK | Per pengguna per 10 menit: unggah 10, simulasi 20, simpan 10, kunci 10, sesi 30 (Valkey); unggahan maksimal 5 MiB per berkas (badan 5 MiB + 64 KiB), badan JSON 16 KiB, 8 berkas dan 300.000 sel per sesi, 2 sesi di server |
| Berkas tidak tersimpan permanen | OK | Isi berkas hanya di memori proses API sampai sesi habis; tidak ditulis ke disk dan tidak masuk laporan atau log. Password PPPoE bersama tidak pernah muncul di hasil, laporan, atau audit |
| Sesi impor tidak tertinggal setelah keluar akun | OK | Satu sesi per pengguna, terikat pada sesi login yang membukanya: login baru milik pengguna yang sama membuang sesi lama beserta berkasnya (server tidak punya hook keluar), login yang lebih lama tidak membuang sesi login yang lebih baru, dan sesi yang sedang menjalankan run tidak dibuang. Menu Keluar juga menghapus sesi impor lebih dulu (`endImportSession`). Diuji di `sheet-import.test.ts` (blok "sesi impor") dan `import-session.test.ts` |

### Webhook

| Butir | Status | Bukti / catatan |
|---|---|---|
| Verifikasi tanda tangan | OK | Midtrans (SHA-512), Xendit (token), WAHA (HMAC); perbandingan waktu-konstan (`timingSafeEqual`) |
| Perlindungan replay | OK | Payment gateway: tabel `paymentGatewayEvents` (event yang sama diproses sekali); WAHA: dedupe id pesan dan ack monoton |
| Batas ukuran badan | OK | `bodyLimit` di webhook (gateway dan WAHA), login, cek tagihan publik, dan unggahan |
| Batas laju webhook | DIPERBAIKI | F-14: payments 300/menit, WAHA 1200/menit per sumber |
| WAHA tanpa cap waktu | DITERIMA | Lihat bagian 4 |

### Laju dan biaya

| Butir | Status | Bukti / catatan |
|---|---|---|
| Laporan dan ekspor berbatas | OK | Ukuran halaman maksimum (`REPORT_MAX_PAGE_SIZE`), ekspor maksimum 50.000 baris (`REPORT_EXPORT_ROW_LIMIT`), rentang grafik NOC dibatasi (`NOC_MAX_RANGE_MS`) |
| Grafik live NOC berbatas | OK | Maks 3 per pengguna, 30 total, 5 menit per sambungan (`liveStreamLimiter`) |
| Halaman publik berbatas | OK | Isolir 60/menit, cek tagihan 10 per 5 menit per IP + batas per identitas |

### Dependensi dan container

| Butir | Status | Bukti / catatan |
|---|---|---|
| `pnpm audit --prod` | OK | "No known vulnerabilities found" (versi mayor sama, Hono tetap 4.x) |
| Container berjalan non-root | OK | api (`omvi`), web (`caddy`), genieacs (`node`) |
| `read_only` dan `cap_drop: ALL` | OK | api, worker, poller, caddy, GenieACS, dan sejak keputusan #142 juga **Postgres, Valkey, WAHA** (R-05 selesai, diuji start di server lokal; tanpa `cap_add`). CI memeriksa `ReadonlyRootfs` dan `CapDrop` pada container yang berjalan |
| Hanya Caddy yang dipublikasikan, di 127.0.0.1 secara bawaan | OK | Diuji di `deploy-config.test.ts`; hanya CWMP/UI GenieACS (profile `acs`) tambahan |
| Postgres, Valkey, WAHA, GenieACS NBI tidak terbuka | OK | Jaringan `data` internal; WAHA tanpa port publik; NBI hanya dijangkau worker. Valkey juga **berpassword** di produksi (R-03 selesai, #131) |
| GenieACS terisolasi dari jaringan data | DIPERBAIKI | F-15: MongoDB di jaringan `acsdb` (internal); GenieACS tidak lagi satu jaringan dengan Postgres/Valkey |
| Image dikunci versi | Sebagian | Postgres, Valkey, MongoDB, GenieACS dikunci; WAHA dikunci **versi + digest saat deploy** (#35/#129; default compose `:latest` hanya untuk uji); `cloudflared` tidak dipakai (NPM, #32) |
| GitHub Actions dikunci SHA | OK | Semua `uses:` berupa SHA commit 40 hex + komentar versi (#132, R-06 selesai); Dependabot `github-actions` tetap memperbarui; diuji di `deploy-config.test.ts` |

### Keamanan perangkat

| Butir | Status | Bukti / catatan |
|---|---|---|
| Mode dry-run ditentukan server | OK | MikroTik, OLT: mode dari pengaturan global + `liveMode` per perangkat; dry-run global = sakelar mati. Tes: parameter `mode`, `dryRun`, `live`, `username`, `profile`, `command`, `routerId` di body aksi jaringan diabaikan (`network.test.ts`) |
| Aksi hanya dari daftar tetap | OK | Aksi jaringan memakai `z.enum(NETWORK_JOB_ACTIONS)`; username dan profil berasal dari data ERP, bukan dari klien |
| Mengaktifkan live hanya owner/super admin | OK | `PUT settings/mikrotik`, `PUT settings/zte`, `liveMode` pada route router (`checkLiveModePermission`, diaudit), `PUT olt/olts/:id/live`; mode live router mewajibkan TLS |
| Aksi GenieACS dari daftar tetap | OK | `action` berupa `z.enum(ACS_ACTIONS)`; tulis ke ONT mengikuti mode dry-run/live yang ditentukan server |

## 3. Temuan yang sudah diperbaiki

Keparahan: **Tinggi** (eksploitasi mudah dengan dampak besar), **Sedang**, **Rendah**.

| ID | Temuan | Keparahan | Perbaikan |
|---|---|---|---|
| F-01 | Akun tanpa role bisa memanggil semua route yang hanya mensyaratkan login | Sedang | `270cf00`, `320ce1f` (peta tanpa identitas tetap boleh, sesuai keputusan owner) |
| F-02 | Pagar menu Work Order dan Tiket berjalan setelah validasi body, sehingga penolakan tersamar 400 dan peran tak berwenang bisa menguji bentuk data | Rendah | `270cf00` |
| F-03 | Tidak ada perlindungan CSRF untuk API staf (hanya `SameSite=Lax`) | Tinggi | `1eb8c3e` |
| F-04 | Admin bisa mereset password atau menonaktifkan owner/super admin (eskalasi hak); sejak keputusan owner #133 SEMUA data akun owner hanya bisa diubah owner sendiri dan akun super admin hanya oleh owner/super admin | Tinggi | `1eb8c3e`, keputusan #133 |
| F-05 | `PATCH` parsial mengisi nilai bawaan skema: mengubah satu field pegawai mengosongkan role dan mengaktifkan akun; hal yang sama pada paket, barang, templat pesan, status RK/ODP, dan OLT (zod 4 `.partial()` tetap menerapkan `.default()`) | Tinggi | `230e5cf` (`patchSchema` di `lib/validate.ts`) |
| F-06 | Reset password tidak mencabut sesi yang sedang aktif | Sedang | `1eb8c3e` |
| F-07 | Password minimum 8 tanpa batas atas dan tanpa daftar password lemah (kini minimum 8 lagi atas keputusan owner #128, dengan batas atas 128 dan daftar password lemah) | Sedang | `1eb8c3e`, keputusan #128 |
| F-08 | Pembatas login hanya per IP (mudah dihindari); tanpa batas ukuran badan | Sedang | `1eb8c3e` |
| F-09 | Respons API tanpa `Cache-Control` (dapat di-cache perantara/browser bersama) | Rendah | `1eb8c3e` |
| F-10 | Open redirect pada tujuan login lewat `/\evil` (backslash dinormalisasi browser) | Sedang | `94af7cd` |
| F-11 | Alamat router, OLT (`mgmtHost` tanpa validasi), dan GenieACS NBI boleh menunjuk 169.254.x (metadata cloud) dan alamat khusus lain | Sedang | `74b3e1e`, `230e5cf` |
| F-12 | Klien payment gateway mengikuti redirect (header Authorization membawa kunci server) | Rendah | `74b3e1e` |
| F-13 | Log error memuat nilai parameter query (nama, HP, rahasia) lewat `DrizzleQueryError` | Tinggi | `e6d22ee` (api, worker, poller) |
| F-14 | Webhook tanpa batas laju (banjir permintaan sebelum tanda tangan diperiksa) | Rendah | `94af7cd` |
| F-15 | GenieACS dan MongoDB satu jaringan dengan Postgres/Valkey | Sedang | `94af7cd` |

Tes regresi: `apps/api/test/authz-matrix.test.ts`, `apps/api/test/security.test.ts`, `network.test.ts`,
`packages/core/test/{safe-log,password-policy,device-host}.test.ts`, `packages/payment-gateway/test/http.test.ts`,
`apps/web/src/pwa/landing.test.ts`, dan `deploy-config.test.ts` (commit tes `270cf00`, `48d9e88`, `d605983`).

## 4. Risiko yang diterima atau terbuka

| ID | Hal | Alasan / mitigasi |
|---|---|---|
| R-01 | Webhook WAHA tidak membawa cap waktu, sehingga replay penuh tidak bisa ditolak berdasarkan umur | Tanda tangan HMAC tetap wajib; replay dibatasi oleh dedupe id pesan masuk dan ack yang hanya maju |
| R-02 | `GET /api/settings` terbaca semua peran staf | DITUTUP (keputusan owner #130/#153): sejak itu hanya owner, super admin, admin, dan NOC; kasir, sales, teknisi 403. Kunci rahasia (kredensial ACS, status sinkron) tetap disaring. Menu Pegawai & Akses, Template Pesan, Pengaturan disembunyikan bagi kasir/sales/teknisi |
| ~~R-03~~ | ~~Valkey tanpa password~~ **SELESAI (#131)** | Produksi: `VALKEY_PASSWORD` wajib (compose menolak mulai bila kosong, preflight GAGAL bila kosong/lemah); password dimuat dari berkas di tmpfs, bukan baris perintah. Pengembangan lokal dan CI tetap tanpa password (jaringan lokal/service container) |
| R-04 | `waha:latest` di default compose | Diputuskan #35/#129: **dikunci versi + digest lewat `WAHA_IMAGE` saat deploy** (langkah di deploy.md bagian 7 dan `.env.production.example`); `cloudflared` tidak dipakai (NPM). Tetap terbuka sampai nilai itu benar-benar diisi di server |
| ~~R-05~~ | ~~Postgres, Valkey, WAHA tanpa `read_only`/`cap_drop`~~ **SELESAI (#142)** | Ketiganya kini `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, dengan tmpfs seperlunya (`/tmp`; Postgres juga `/run/postgresql`). **Diuji dengan menjalankan service sungguhan** (project compose terpisah, env sementara): Postgres 18 + TimescaleDB/PostGIS healthy, query, restart, dump/restore lewat stdin dan `restore-drill.sh` berhasil; Valkey menjawab `PONG` dengan password dan `NOAUTH` tanpa; WAHA CORE (NOWEB) start, `/ping` dan `/api/version` menjawab. **Tidak satu pun butuh capability tambahan**: Valkey dijalankan langsung sebagai user `valkey` (tanpa root yang menurunkan hak), Postgres sebagai `postgres`. Konsekuensi: jangan menulis berkas besar ke filesystem container; alirkan lewat stdin/stdout (deploy.md bagian 9) |
| ~~R-06~~ | ~~GitHub Actions dikunci per tag, bukan SHA~~ **SELESAI (#132)** | Dikunci ke SHA commit dengan komentar versi; Dependabot memperbarui SHA-nya |
| R-07 | Kunci 20 gagal login per email per jam (keputusan owner #134, sebelumnya 50) bisa dipakai penyerang mengunci akun korban | Hanya 1 jam dan hanya login password; owner tetap bisa reset. Pertukaran yang disengaja melawan tebakan terdistribusi |
| R-08 | Admin boleh mengubah data biasa (nomor HP, nama) milik owner | DITUTUP (keputusan owner #133): admin tidak boleh mengubah apa pun pada akun owner atau super admin; akun owner hanya oleh owner sendiri |
| R-09 | **Satu password PPPoE bersama untuk semua pelanggan** (keputusan pemilik #40, 17 Des 2026; menggantikan keputusan #3 "password unik per layanan") | Pemilik sudah diberi tahu risikonya: username PPPoE = ID pelanggan sehingga mudah ditebak, dan pelanggan yang diisolir bisa masuk memakai ID tetangga (profil isolir bisa dipakai dengan ID aktif orang lain). Mitigasi: **`only-one=yes` di semua profil PPP MikroTik termasuk ISOLIR** (satu username tidak bisa login dua kali; lihat [mikrotik.md](mikrotik.md) bagian 3.3); password bersama tersimpan terenkripsi AES-256-GCM, tidak pernah dikirim ke browser, perubahannya diaudit tanpa nilai, dan hanya owner/super admin yang mengubahnya; membuka password layanan hanya owner/super admin/NOC (diaudit). Mode "unik per layanan" masih tersedia di Pengaturan > Password PPPoE bila keputusan berubah |
| R-10 | Sesi impor, batas "2 sesi", dan antrean pembaca berkas ada di memori satu proses API | Sengaja: deploy menjalankan SATU API. Dengan lebih dari satu replika, sesi tidak terbagi (unggah dan simpan harus ke replika yang sama) dan batas berlaku per proses; kunci advisory database tetap mencegah dua penyimpanan bersamaan lintas replika. Restart API menghapus unggahan yang belum disimpan, tanpa merusak data |
| R-11 | Menu Impor Data mengubah data keuangan dan stok dari browser pemilik yang sedang login | Pagar berlapis di atas (owner saja, login baru, frasa, catatan cadangan, kunci 4 jam, simulasi terikat). Catatan cadangan hanya pengakuan: sistem tidak memeriksa bahwa `pg_dump` benar dibuat, dan cadangan ke NAS belum berjalan (pembuatan manual, di luar fitur ini). Terbuka sampai cadangan otomatis aktif |

## 5. Cara menjaga agar tetap aman

- Route baru: tambahkan entri di `apps/api/test/authz-table.ts` (tes gagal bila lupa). Untuk `PATCH`, pakai `patchSchema()`.
- Kolom rahasia baru: beri akhiran `_enc` (enkripsi lewat `SecretBox`) atau `_hash`. Tes skema akan menolak sisanya.
- Jangan `console.error(err)` mentah; pakai `formatErrorForLog(label, err)` dari `@omvi/core`.
- Alamat perangkat dari admin: lewat `deviceHostIssue()` dan klien HTTP dengan `redirect: "error"`.
- Variabel lingkungan baru: masukkan ke skema env, `.env.example`, dan `.env.production.example`.
- Sebelum rilis: `corepack pnpm audit --prod` dan tinjau ulang bagian 4.

## 6. Pertanyaan untuk pemilik

1. ~~Kebijakan password minimum 10 karakter~~ Dijawab (#128): minimum 8 karakter, daftar password lemah tetap.
2. ~~Kunci image `waha` dan `cloudflared` per digest saat go-live?~~ Dijawab (#35/#129): WAHA dikunci versi + digest saat deploy; `cloudflared` tidak dipakai.
3. ~~Batasi `GET /api/settings`~~ Dijawab (#130/#153): hanya owner, super admin, admin, dan NOC.
4. ~~Pasang password Valkey?~~ Dijawab (#131): dipasang di produksi.
5. ~~Kunci GitHub Actions per SHA?~~ Dijawab (#132): sudah dikunci, Dependabot tetap memperbarui.
6. ~~Admin boleh mengubah data biasa milik owner~~ Dijawab (#133): tidak; akun owner hanya oleh owner sendiri, akun super admin oleh owner/super admin.
7. ~~Kunci 50 gagal login per email per jam~~ Dijawab (#134): diperketat menjadi 20 gagal per jam (5 per email+IP per 15 menit tetap).
