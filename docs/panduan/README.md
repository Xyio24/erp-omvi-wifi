# Panduan pengguna OMVI ERP

Panduan berbahasa Indonesia untuk pengguna harian. Berkas di folder ini **sekaligus** menjadi isi menu **Bantuan** di aplikasi:
dibundel saat build (`apps/web/src/lib/help.ts`), disaring menurut peran pengguna, dan bisa dicari lewat judul dan bagiannya.

| Berkas | Untuk siapa | Isi |
|---|---|---|
| [mulai-cepat.md](mulai-cepat.md) | Semua | Masuk dan keluar, tata letak layar (menu, laci menu di HP, penanda LIVE dan reboot), efek kaca, dan hal yang perlu diketahui sejak awal |
| [owner.md](owner.md) | Owner | Memantau bisnis, keputusan, menyalakan fitur yang masih mati, go-live |
| [super-admin.md](super-admin.md) | Super Admin | Validasi work order, pengaturan, akun, kesehatan sistem |
| [admin-cs.md](admin-cs.md) | Admin / CS | Pelanggan, PSB, work order, validasi, tiket, inbox, penagihan |
| [kasir.md](kasir.md) | Kasir (dan Admin) | Pembayaran, kuitansi, setoran, penagihan harian |
| [teknisi.md](teknisi.md) | Teknisi (dan Admin) | Aplikasi teknisi di HP: pasang, offline, antrean, bentrok, iPhone |
| [noc.md](noc.md) | NOC (dan Admin) | Alarm, provisioning ONU, router MikroTik, reboot server |
| [sales.md](sales.md) | Sales / AE (dan Admin) | Lead, cek coverage, memantau calon pelanggan |
| [istilah.md](istilah.md) | Semua | Glosarium (PSB, RK, ODP, PON, redaman, isolir, FASUM, dry-run/live, dan lainnya) |
| [faq.md](faq.md) | Semua | Masalah yang sering muncul |

Owner dan Super Admin melihat semua panduan di menu Bantuan; peran lain melihat panduan umum dan panduan miliknya
(daftar peran per panduan ada di `GUIDE_DEFS` pada `apps/web/src/lib/help.ts`).

## Menulis dan mengubah panduan

- Satu berkas = satu panduan; judul tingkat 1 (`# ...`) menjadi judul di daftar. Panduan baru harus didaftarkan di `GUIDE_DEFS`
  (slug = nama berkas tanpa `.md`).
- Id jangkar dibuat dari teks judul (huruf kecil, spasi menjadi `-`). Mengubah teks judul mengubah id; tautan antarpanduan
  (`kasir.md#mencatat-pembayaran`) dan tautan "?" di aplikasi (`HELP_TARGETS` di `apps/web/src/lib/help-path.ts`) diuji
  otomatis (`corepack pnpm --filter @omvi/web test`) supaya tidak patah.
- Markdown yang didukung: judul, paragraf, daftar (bersarang, bernomor, kotak centang), tabel, kutipan, blok kode, **tebal**, *miring*,
  `kode`, dan tautan. HTML mentah tidak ditampilkan (di-escape); tautan hanya `http(s)`, jalur relatif, `berkas.md#bagian`, atau `#bagian`.
- Tulis label menu dan tombol persis seperti di aplikasi (huruf tebal), dan jelaskan perilaku **saat ini** untuk hal yang bergantung pada
  keputusan owner (lihat "Butuh keputusan Anda" di `ROADMAP.md`) tanpa menjanjikan yang belum ada.
- Contoh data selalu fiktif (`Pelanggan Contoh`, `0812-0000-0001`, `ZTEG00000001`); jangan menulis data nyata, password, atau alamat IP asli.
