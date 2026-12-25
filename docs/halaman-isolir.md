# Halaman isolir & cek tagihan publik

Pelanggan yang diisolir (profil PPP `ISOLIR` di MikroTik) tetap tersambung PPPoE, tetapi semua
lalu lintas webnya dialihkan ke **halaman isolir** ERP yang menampilkan tagihan, cara bayar, dan tombol
WhatsApp admin. Dokumen ini menjelaskan alurnya, cara mengatur MikroTik, dan batasan HTTPS.

> Semua contoh memakai nilai fiktif: pool pelanggan `192.0.2.0/24`, server ERP `198.51.100.10`.
> Ganti dengan milik Anda. **Jangan** menyalin IP atau nama asli ke repo ini (repo publik).

## 1. Cara kerja

```
Pelanggan (profil ISOLIR, IP 192.0.2.x)
   │  membuka http://situs-apa-saja/            (HTTP port 80)
   ▼
MikroTik: dst-nat  address-list "isolir-pelanggan"  ──►  198.51.100.10:8082 (Caddy, LAN)
   ▼
Caddy :8082   path apa saja ──302──► /isolir          (hanya melayani rentang PPPoE pelanggan)
   ▼
GET /api/public/isolir   ── API mengenali pelanggan dari IP sesi PPPoE terbarunya
   ▼
Halaman: nama disamarkan, ID, paket, tagihan, jatuh tempo, terlambat, rekening, tombol WhatsApp
```

Hal penting:

- Pelanggan dikenali dari **IP sesi PPPoE terbaru** (sampel poller NOC di `traffic_samples`, jadi
  **poller NOC harus aktif**; sampel lebih tua dari 30 menit tidak dipakai). IP harus berada di
  `PUBLIC_ISOLIR_TRUSTED_NETS`. Pemanggil yang tidak dikenali melihat halaman generik (tanpa data pelanggan) berisi
  cara bayar, tombol WhatsApp admin, dan tautan ke **Cek tagihan**.
- **Tidak ada header yang dipercaya dari klien** (`X-Forwarded-For`, `Cf-Connecting-Ip`, dll. diabaikan).
  Yang dinilai adalah alamat TCP asli sambungan. Lihat `docs/deploy.md` bagian 6.6.
- Halaman isolir **tidak melewati** Cloudflare/NPM. Isolasi dan pembukaan isolir tetap dilakukan
  lewat ERP (manual atau otomatis sesuai pengaturan *Isolir*); halaman ini hanya menampilkan informasi.
- **Cek tagihan** (`/cek-tagihan`): pelanggan memasukkan ID pelanggan + 4 digit terakhir nomor HP.
  Dapat dibuka dari domain ERP biasa, juga dari listener isolir.
- **Tanpa tombol "Bayar online"** di listener isolir: `/portal` tidak terjangkau dari sana (dialihkan kembali ke
  `/isolir`), jadi API mengembalikan `onlinePayUrl: null` bagi setiap permintaan dari rentang PPPoE
  (`PUBLIC_ISOLIR_TRUSTED_NETS`), baik di `/api/public/isolir` maupun `/api/public/cek-tagihan`. Dari domain ERP
  biasa tombolnya tetap tampil bila portal dan payment gateway aktif. Pelanggan isolir membayar lewat rekening
  atau e-wallet yang tertera di halaman.
- **Nama dan logo perusahaan** di kepala halaman berasal dari `GET /api/public/brand` (`companyName`, `logoUrl`) dan
  `GET /api/public/company/logo`. Logo diunggah owner di **Pengaturan → Perusahaan**; tanpa logo, halaman memakai
  tanda bawaan. Dua endpoint ini boleh di-cache 5 menit dan terjangkau lewat `/api/public/*` di listener isolir.

## 2. Pengaturan di ERP

1. **Pengaturan → Perusahaan**: isi *Nama perusahaan* dan *No. WhatsApp admin* (dipakai tombol WhatsApp
   dengan pesan terisi; kosong = tombol tidak tampil).
2. **Pengaturan → Cara pembayaran (halaman publik)**: rekening bank, e-wallet, dan catatan. Kosong
   bawaan; halaman akan menyuruh pelanggan menghubungi admin. Owner, super admin, dan admin boleh
   mengubahnya; perubahan masuk audit log. **Isi hanya rekening yang boleh diketahui publik.**
3. `.env.production` (lihat `docs/deploy.md` bagian 6.6): `ISOLIR_BIND`, `ISOLIR_ALLOWED_NETS`,
   `PUBLIC_ISOLIR_TRUSTED_NETS`. Poller NOC aktif (pengaturan *Poller NOC*) supaya IP sesi tercatat.

## 3. Pengaturan MikroTik

> Perintah di bawah **mengubah router**. Jalankan manual oleh admin jaringan, uji dulu pada satu
> pelanggan percobaan, dan simpan cadangan konfigurasi (`/export`) sebelumnya. ERP sendiri tidak
> menyentuh aturan firewall/NAT (hanya `/ppp/secret` dan `/ppp/active`, lihat `docs/mikrotik.md`).

Placeholder: `ISOLIR` = nama profil isolir (pengaturan *Isolir*), `198.51.100.10` = IP LAN server ERP,
`ether-lan` = antarmuka ke jaringan server, `8082` = `ISOLIR_PORT`.

### 3.1 Tandai pelanggan isolir lewat address-list otomatis

Profil PPP bisa menambahkan IP pelanggan ke address-list saat sesi naik, lalu dihapus saat sesi turun:

```routeros
/ppp profile set [find name=ISOLIR] address-list=isolir-pelanggan
```

Alternatif: pakai `remote-address` dari pool khusus isolir (mis. `pool-isolir` = `192.0.2.200-192.0.2.250`)
pada profil `ISOLIR`, lalu cocokkan berdasarkan `src-address` pool itu pada aturan di bawah.

### 3.2 Alihkan HTTP (port 80) ke halaman isolir

```routeros
# 1) Alihkan HTTP pelanggan isolir ke listener Caddy ERP (Host & path apa saja)
/ip firewall nat add chain=dst-nat action=dst-nat protocol=tcp dst-port=80 \
    src-address-list=isolir-pelanggan dst-address-list=!erp-isolir \
    to-addresses=198.51.100.10 to-ports=8082 comment="isolir: HTTP ke halaman isolir"

# 2) Alamat server ERP sendiri jangan dialihkan (agar halaman bisa dibuka langsung)
/ip firewall address-list add list=erp-isolir address=198.51.100.10
```

**Jangan** menambah `masquerade`/`src-nat` untuk lalu lintas menuju server ERP: Caddy dan API harus
melihat IP asli pelanggan (`192.0.2.x`). Bila server ERP berada di belakang rute yang meng-NAT, atur
agar IP sumber tetap dipertahankan.

### 3.3 Izinkan hanya yang perlu, blokir sisanya

Pelanggan isolir hanya boleh mengakses: DNS, halaman isolir di server ERP, dan (bila dipakai)
domain ERP untuk Cek tagihan. Contoh aturan `forward` (letakkan **di atas** aturan accept umum):

```routeros
# DNS (UDP/TCP 53) agar nama situs bisa di-resolve dan halaman terbuka
/ip firewall filter add chain=forward action=accept protocol=udp dst-port=53 \
    src-address-list=isolir-pelanggan comment="isolir: DNS"
/ip firewall filter add chain=forward action=accept protocol=tcp dst-port=53 \
    src-address-list=isolir-pelanggan comment="isolir: DNS tcp"

# Halaman isolir di server ERP (setelah dst-nat: tujuan = 198.51.100.10:8082)
/ip firewall filter add chain=forward action=accept protocol=tcp dst-port=8082 \
    src-address-list=isolir-pelanggan dst-address=198.51.100.10 comment="isolir: halaman ERP"

# Opsional: domain ERP publik (Cek tagihan lewat HTTPS). Isi alamat IP-nya di address-list.
/ip firewall address-list add list=erp-publik address=203.0.113.20
/ip firewall filter add chain=forward action=accept protocol=tcp dst-port=443 \
    src-address-list=isolir-pelanggan dst-address-list=erp-publik comment="isolir: ERP publik"

# Selain itu: blokir
/ip firewall filter add chain=forward action=drop src-address-list=isolir-pelanggan \
    comment="isolir: blokir sisanya"
```

DNS: pelanggan memakai DNS dari router. Jika memakai DNS publik, izinkan juga ke sana; bila ingin semua
nama menuju halaman isolir, pakai `/ip dns static add regexp=".*" address=198.51.100.10` pada DNS
khusus pelanggan isolir (ini lanjutan; uji dengan hati-hati karena memengaruhi semua klien resolver itu).

### 3.4 Alternatif: web-proxy

MikroTik web-proxy dapat mengalihkan ke URL tertentu tanpa dst-nat:

```routeros
/ip proxy set enabled=yes port=8080
/ip proxy access add src-address=192.0.2.0/24 action=deny redirect-to=198.51.100.10:8082/isolir
/ip firewall nat add chain=dst-nat action=redirect protocol=tcp dst-port=80 \
    src-address-list=isolir-pelanggan to-ports=8080
```

Dst-nat (3.2) lebih sederhana dan tidak membebani router; web-proxy hanya bila Anda sudah memakainya.

### 3.5 Firewall server ERP

Port Docker melewati ufw, jadi pembatasan utama ada di Caddy (`ISOLIR_ALLOWED_NETS`, selain itu
`403`). Tetap batasi di firewall jaringan agar hanya pelanggan isolir yang menjangkau
`198.51.100.10:8082`.

## 4. Batasan HTTPS

Pengalihan hanya bekerja untuk **HTTP (port 80)**. Situs HTTPS (port 443) **tidak dapat dialihkan**:
browser akan menolak sertifikat palsu dan sebagian besar aplikasi menampilkan "tidak ada koneksi".
Karena itu:

- Banyak ponsel/laptop mendeteksi koneksi lewat alamat HTTP (`connectivitycheck`, `captive.apple.com`
  dan sejenisnya). Pengalihan ini memicu notifikasi **"Masuk ke jaringan"** sehingga halaman isolir terbuka
  otomatis; itu cara paling andal.
- Bila notifikasi tidak muncul, minta pelanggan membuka **alamat HTTP** biasa, mis. `http://neverssl.com`,
  atau langsung `http://198.51.100.10:8082/isolir`.
- Jangan membuat sertifikat palsu/penyadapan HTTPS (tidak aman dan melanggar privasi).

Yang perlu disampaikan ke pelanggan (contoh pesan WhatsApp/pengumuman):

> Internet Anda sedang diisolir karena tagihan belum dibayar. Buka alamat http:// (bukan https://) mana
> pun, atau buka http://198.51.100.10:8082/isolir, untuk melihat tagihan dan cara pembayaran. Setelah
> membayar, kirim bukti ke admin; layanan dibuka kembali setelah pembayaran dikonfirmasi.

(Ganti alamat contoh dengan alamat/domain yang sebenarnya dipakai.)

## 5. Uji

1. Dari komputer di LAN dengan IP yang termasuk `ISOLIR_ALLOWED_NETS`:
   `curl -i http://198.51.100.10:8082/isolir` harus `200`; `curl -i http://198.51.100.10:8082/apa-saja`
   harus `302` ke `/isolir`; `curl -i http://198.51.100.10:8082/api/health` harus `302` (API lain tidak terjangkau).
2. Dari IP di luar rentang: `403`.
3. Isolasikan pelanggan percobaan (dry-run dimatikan hanya setelah siap), lalu buka sembarang situs HTTP:
   halaman isolir harus memuat nama samaran dan ID pelanggan tersebut.
4. Setelah pembayaran dicatat di Kasir, layanan dibuka kembali oleh ERP dan halaman tidak lagi muncul.

## 6. Keamanan & privasi

- Respons publik **tanpa** UUID internal, alamat, NIK, atau nomor HP. Nama disamarkan
  (`Bu*i S.`). Tidak di-cache (`Cache-Control: no-store`) dan tidak diindeks. Pengecualian: merek
  (`/api/public/brand`, `/api/public/company/logo`) hanya memuat nama perusahaan dan logo, sehingga boleh
  di-cache publik 5 menit.
- **Cek tagihan** memakai satu pesan error generik untuk semua kegagalan (ID tidak ada, 4 digit salah,
  tanpa layanan), pembanding waktu-konstan, batas laju per IP, dan batas tebakan salah per ID
  pelanggan. Kegagalan dicatat di log API **tanpa** IP, ID, maupun nomor HP.
- Karena hanya 4 digit yang ditebak, jangan menurunkan batas laju. Pelanggan yang terkunci karena
  tebakan salah berulang dapat mencoba lagi sekitar satu jam kemudian atau menghubungi admin.
