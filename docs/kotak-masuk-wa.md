# Kotak Masuk WhatsApp

Pesan pelanggan yang masuk ke WhatsApp kantor (WAHA) disimpan di menu **Inbox WhatsApp** (Kotak Masuk WA), bisa dibalas staf,
dan (opsional) dijawab otomatis berdasarkan kata kunci. Tiket gangguan bisa dibuat dari pesan.

## Alur

1. WAHA mengirim event `message` ke `POST /api/webhooks/waha` (tanda tangan HMAC SHA-512 wajib, sama dengan `message.ack`).
   Aktifkan event `message` (cukup `message`; `message.any` juga aman karena pesan sendiri diabaikan) di konfigurasi webhook WAHA.
2. Diabaikan: pesan sendiri (`fromMe`), grup, status/story, channel, sesi lain, dan nomor yang tidak terbaca.
   Pengiriman ulang dengan id pesan WAHA yang sama tidak diproses dua kali (indeks unik `inbox_messages.waha_id`).
3. Nomor pengirim dinormalisasi (62...) lalu dicocokkan ke pelanggan: tepat satu pelanggan = dikenali;
   beberapa pelanggan memakai nomor yang sama = ambigu; tidak ada = tidak dikenal. Staf bisa menautkan manual.
   Hanya metadata media (jenis, nama berkas, ukuran) yang disimpan; berkas tidak diunduh.

## Tampilan di aplikasi

- Dua panel setinggi layar: daftar percakapan di kiri dan utas yang dibuka di kanan (di HP satu panel bergantian, tombol
  **Kembali ke daftar**). Kotak **Isi balasan** dan tombol **Balas** selalu terlihat di dasar utas; pesan lama digulir di dalam utas.
- Saringan daftar: pencarian **Cari percakapan**, status **Terbuka** / **Selesai** / **Semua**, dan tombol saring **Belum dibaca**
  dan **Milik saya** (di HP dikumpulkan di tombol **Filter**). Jumlah pesan belum dibaca tampil sebagai angka di baris percakapan.
- Pesan masuk tampil di gelembung putih di kiri; balasan kantor di gelembung biru muda di kanan. Status balasan memakai label
  yang sama dengan menu Pesan WhatsApp (mis. **Menunggu kirim manual**, **Ditahan**, **Terkirim**, **Gagal**).
- Selama kirim otomatis belum menyala, balasan tidak terkirim sendiri: tampil catatan "Kirim otomatis WhatsApp belum menyala"
  dengan tombol **Buka WhatsApp** dan **Salin**, lalu **Tandai terkirim** di gelembungnya setelah dikirim manual.

## Balasan otomatis (Pengaturan › WhatsApp › Kotak Masuk WhatsApp)

Bawaan MATI. Bila dinyalakan, kata PERTAMA pesan dicocokkan dengan kata kunci:

| Kata kunci bawaan | Aksi |
| --- | --- |
| `TAGIHAN`, `CEK` | Status tagihan (template `INBOX_TAGIHAN`), hanya untuk nomor yang cocok dengan satu pelanggan; nama disamarkan |
| `GANGGUAN` | Tiket `internet_mati` (saluran WhatsApp) + balasan `TIKET_DIBUAT`; bila pelanggan sudah punya tiket aktif, ditambah komentar internal |
| `MENU` atau pesan lain | Menu (`INBOX_MENU`); di luar jam layanan: `INBOX_DILUAR_JAM` |

Nomor tak dikenal atau ambigu yang menanyakan tagihan/gangguan hanya menerima `INBOX_TIDAK_DIKENAL` (tanpa data apa pun).
Batas `perSenderLimitPerHour` (bawaan 5) mencegah spam dan perulangan antar bot. Semua balasan lewat antrean pesan
(`enqueueTemplateMessage`): selama kirim otomatis WhatsApp belum menyala, balasan berstatus manual (teks + tautan wa.me) dan tidak terkirim sendiri.
Teks balasan diubah di menu Template Pesan.

## Privasi

- Isi pesan adalah data pelanggan: hanya owner, super admin, admin, kasir, noc. Unduh percakapan (JSON) hanya owner/super admin/admin dan tercatat di audit log.
- Retensi: pengaturan `retentionMonths` (bawaan 12 bulan). Worker menghapus pesan yang lewat masa simpan tiap malam 03:30 WIB
  (dan sekali saat worker start), beserta percakapan yang sudah kosong.
