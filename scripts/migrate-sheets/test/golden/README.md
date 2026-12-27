# Rekaman golden CLI migrate:sheets

`transcripts.json` adalah keluaran CLI LAMA (`scripts/migrate-sheets/src/index.ts` pada commit `f969329`, sebelum
logikanya dipindah ke `packages/sheet-import`) untuk 52 perintah dengan data sintetis. `cli.golden.test.ts`
memutar ulang perintah yang sama lewat `runCli` dan membandingkan stdout, stderr, kode keluar, dan isi laporan.
Tujuannya: bukti bahwa CLI "persis seperti sekarang" setelah refaktor.

Cara merekam (sudah dilakukan sekali, jangan diulang kecuali perilaku CLI memang sengaja diubah):

1. Pakai CLI lama (checkout `f969329`), database kosong yang sudah dimigrasi dan diisi data referensi
   (`seedDatabase`), tanpa berkas `.env` (semua environment diberikan eksplisit).
2. Bangun folder `.xlsx` dari workbook sintetis `goldenFolders()` (`golden-scenarios.ts`) memakai `workbookToXlsx`.
3. Jalankan tiap perintah di `GOLDEN_SCRIPT` berurutan sebagai proses terpisah (`node --import tsx src/index.ts ...`)
   terhadap database yang sama, simpan stdout, stderr, kode keluar, dan isi laporan yang dicetak.
4. Normalisasi bagian yang berubah tiap jalan (`golden-normalize.ts`): folder kerja menjadi `<BASE>`, path laporan
   menjadi `<LAPORAN>`, cap waktu ISO menjadi `<CAP-WAKTU>`.

Kolom `now` di `transcripts.json` adalah jam saat merekam; tes memakainya sebagai `io.now()` supaya tanggal acuan
status ("Status dihitung per tanggal ...") sama dengan rekaman.

Semua isi berkas ini sintetis (area TSTM, pelanggan contoh, koordinat sekitar Monas, kunci dan sandi uji fiktif).
