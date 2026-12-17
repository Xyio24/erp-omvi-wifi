# Kebijakan Keamanan

## Melaporkan celah keamanan

**Jangan membuka issue publik untuk celah keamanan.** Laporkan secara privat lewat
[GitHub Private Vulnerability Reporting](../../security/advisories/new)
(tab **Security → Report a vulnerability** di repo ini).

Sertakan:
- deskripsi celah dan dampaknya,
- langkah reproduksi (endpoint, payload, versi/commit),
- saran perbaikan bila ada.

Laporan akan ditanggapi secepatnya. Mohon beri waktu perbaikan sebelum mempublikasikan detailnya.

Model ancaman, daftar periksa, dan riwayat temuan review keamanan ada di [`docs/keamanan.md`](docs/keamanan.md).

## Versi yang didukung

Proyek masih dalam pengembangan aktif. Perbaikan keamanan hanya diterapkan pada branch `main`.

## Prinsip keamanan di repo ini

Repo ini **publik**, sehingga:

- **Tidak ada rahasia di dalam kode.** Semua kredensial (database, secret auth, kunci enkripsi,
  API key WAHA, info rekening) dibaca dari `.env` yang tidak di-commit. Contohnya ada di
  [`.env.example`](.env.example) tanpa nilai asli.
- **Tidak ada data pelanggan.** Export spreadsheet dan file impor disimpan di `data/` yang
  di-ignore. Tes hanya memakai data fiktif (nama "Contoh", nomor telepon fiktif, koordinat sintetis).
- **Kredensial perangkat terenkripsi.** Password OLT/MikroTik, password PPPoE, dan kredensial
  superadmin ONT disimpan dengan AES-256-GCM memakai `OMVI_ENCRYPTION_KEY`, dan tidak pernah
  dikirim balik ke browser.
- **Audit log** mencatat setiap perubahan data penting; field rahasia otomatis disamarkan.
- **Akses berbasis peran (RBAC).** Pendaftaran publik dimatikan; akun dibuat oleh owner/admin.
- **Port layanan hanya di-bind ke `127.0.0.1`.** Akses dari luar lewat reverse proxy (Caddy) atau
  Cloudflare Tunnel.
- **CI memindai rahasia** di setiap push dengan [gitleaks](https://github.com/gitleaks/gitleaks).

## Bila rahasia terlanjur ter-commit

1. **Anggap rahasia itu bocor**: segera ganti (rotate) password/kunci di sistem aslinya.
2. Hapus dari kode dan pindahkan ke `.env`.
3. Menghapus dari riwayat git (mis. `git filter-repo`) tidak cukup sendirian, karena
   salinan/fork mungkin sudah ada. Rotasi tetap wajib.
