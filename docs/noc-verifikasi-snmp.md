# Verifikasi OID SNMP OLT ZTE untuk poller NOC

Poller NOC (`apps/poller`) membaca status dan redaman ONU dari OLT ZTE lewat SNMP. Peta OID dan
rumus konversinya (`packages/zte/src/snmp.ts`) berasal dari referensi komunitas ZXA10 C3xx dan
**belum dicocokkan dengan OLT OMVI**; firmware berbeda bisa memakai tabel atau skala berbeda.
Karena itu profil bawaan bertanda `verified=false` dan poller **nonaktif** secara bawaan.

Dokumen ini menjelaskan cara NOC memverifikasi (atau mengoreksi) profil tersebut sebelum poller
diaktifkan. Semua langkah **hanya membaca** OLT (SNMP GET/GETBULK); tidak ada perintah tulis.

> Contoh di bawah memakai nilai fiktif (nama `OLT-CONTOH`, IP `192.0.2.10`). Jangan menyalin
> community, IP, atau hasil keluaran asli ke repo ini (repo publik).

## 1. Prasyarat

1. Di menu **Topologi**, OLT sudah punya **alamat manajemen** (mis. `192.0.2.10`, atau
   `192.0.2.10:161` bila port SNMP bukan 161) dan **SNMP community** (v2c). Community tersimpan
   terenkripsi dan tidak pernah ditampilkan.
2. Port PON OLT sudah terdaftar di Topologi (agar perintah tahu PON mana yang dibaca), atau beri
   `--pon` secara manual.
3. Server NOC bisa menjangkau OLT di jaringan lokal (UDP 161). Akses jarak jauh lewat VPN.
4. Di OLT, SNMP agent aktif dan community punya hak baca (`snmp-server community ... view ... ro`).

## 2. Menjalankan perintah verifikasi

Dari folder repo di server NOC:

```bash
corepack pnpm --filter @omvi/poller verify-snmp -- --olt OLT-CONTOH
```

Opsi:

| Opsi | Keterangan |
|------|------------|
| `--olt <nama\|id>` | OLT terdaftar (wajib). |
| `--pon 1/1/1` | Hanya PON ini (boleh diulang). Bawaan: semua PON OLT di database. |
| `--discover` | Walk seluruh tabel phase state untuk melihat `ifIndex` apa saja yang ada dan PON mana yang dikenali. Berguna bila hasilnya kosong. |
| `--limit 20` | Maksimal 20 ONU per PON yang dicetak. |
| `--json` | Keluaran JSON (nilai mentah + konversi) alih-alih tabel. |

Di server produksi (image Docker) perintah yang sama tersedia sebagai bundel:
`docker compose ... run --rm --entrypoint node api /app/apps/poller/dist/verify-snmp.mjs --olt OLT-CONTOH`
(jalankan di jaringan yang bisa menjangkau OLT).

## 3. Membaca keluaran

Contoh (nilai fiktif):

```
Verifikasi SNMP OLT OLT-CONTOH (192.0.2.10:161) (hanya membaca; tidak ada perintah tulis)
sysDescr : ZXA10 C320 ...
uptime   : 86400 detik

Profil model C320 (verified=false)
  phase state : 1.3.6.1.4.1.3902.1012.3.28.2.1.4.<ifIndex>.<onu>  nilai: 1=logging, 2=los, ...
  onuRxPower  : ...  dBm = mentah * 0.002 + -30  (tidak valid: 65535)
  ...

=== PON 1/1/1 (ifIndex 268501248) | 3 ONU ===
Bandingkan di OLT: show gpon onu state gpon-olt_1/1/1
ONU | terdaftar | state mentah | state | onuRx mentah | onuRx dBm | oltRx mentah | oltRx dBm | ...
1   | ya        | 4            | working | 5000       | -20.00    | -21549       | -21.55    | ...
2   | tidak     | 2            | los     | 65535      | -         | -80000       | -         | ...
Cocokkan redaman di OLT (bandingkan Rx/Tx dengan kolom dBm di atas):
  show pon power attenuation gpon-onu_1/1/1:1
```

Kolom penting:

- **state mentah / state**: angka dari SNMP dan hasil terjemahannya (working, los, dying_gasp, ...).
- **onuRx / oltRx / onuTx mentah dan dBm**: angka mentah dan hasil rumus `dBm = mentah x scale + offset`.
  `-` berarti tidak ada bacaan valid (mis. ONU mati) atau di luar rentang wajar -50..+10 dBm.
- **terdaftar**: `ya` bila ada layanan aktif di ERP dengan (PON, nomor ONU) tersebut. `tidak`
  = ONU ada di OLT tetapi belum terhubung ke layanan (poller hanya mencatatnya di log).
- **Temuan otomatis** di bagian bawah: dugaan masalah profil (OID tidak terbaca, nilai state di
  luar tabel, semua daya gagal konversi, `ifIndex` tidak dikenali).

## 4. Mencocokkan dengan CLI OLT

Untuk setiap PON, login ke OLT (telnet di jaringan lokal) lalu jalankan perintah yang dicetak:

1. **Status**: `show gpon onu state gpon-olt_1/1/1`. Cocokkan kolom *Phase State* tiap ONU
   (working / LOS / DyingGasp / OffLine) dengan kolom **state**.
2. **Redaman**: `show pon power attenuation gpon-onu_1/1/1:<nomor ONU>` untuk 3 sampai 5 ONU
   (sertakan satu ONU yang sinyalnya jelek bila ada). Bandingkan:
   - *down Rx* (daya diterima ONU) dengan **onuRx dBm**,
   - *up Rx* (daya diterima OLT dari ONU) dengan **oltRx dBm**,
   - *up Tx* (daya pancar ONU) dengan **onuTx dBm** bila ada.
   Selisih sampai ±0,1 dBm masih wajar (waktu pembacaan berbeda).
3. Catat hasilnya per ONU: cocok / tidak cocok.

## 5. Bila ada yang tidak cocok

Gejala dan perbaikan yang umum:

| Gejala | Kemungkinan penyebab | Perbaikan |
|--------|----------------------|-----------|
| Tabel kosong, tidak ada baris | OID tabel berbeda di firmware ini, community tanpa hak baca, atau nomor port salah | Jalankan `--discover`; jalankan `snmpwalk -v2c -c <community> <ip-olt> 1.3.6.1.4.1.3902.1012.3.28.2.1.4` dan cari tabel phase state yang benar |
| `--discover` menampilkan `TIDAK DIKENALI` | Encoding `ifIndex` berbeda | Koreksi `ifIndex.base / shelfStep / slotStep / portStep` |
| State salah (mis. working tampil `los`) | Pemetaan angka phase state berbeda | Koreksi `onuPhaseState.values` |
| Daya salah selisih konstan | `offset` berbeda | Koreksi `offset` |
| Daya salah berbanding kali | `scale` berbeda | Koreksi `scale` |
| Daya terbaca tetapi semua `-` | `scale/offset` atau `invalidRaw` salah | Cek nilai mentah, koreksi |

Koreksi disimpan di pengaturan **`noc_snmp_profile`** per model OLT (`C320` atau `C300`),
tanpa mengubah kode. Hanya kunci yang diubah yang perlu ditulis; sisanya tetap bawaan. Contoh
isi (JSON):

```json
{
  "C320": {
    "onuRxPower": { "scale": 0.002, "offset": -30 },
    "verified": true
  }
}
```

Simpan lewat API (hanya owner / super admin), mis. dengan `curl` setelah login, atau minta
pengembang menyimpannya:

```
PUT /api/settings/noc_snmp_profile
```

Kunci yang boleh diubah: `enterpriseOid`, `verified`, `ifIndex`, `onuPhaseState`,
`onuRxPower`, `onuTxPower`, `oltRxPower` (lihat `ZteSnmpProfile` di `packages/zte/src/snmp.ts`).
Isi yang tidak valid ditolak dengan pesan Indonesia. Poller membaca perubahan dalam sekitar
30 detik (perintah `verify-snmp` langsung memakainya).

Setelah menyimpan, jalankan `verify-snmp` lagi dan cocokkan ulang dengan CLI sampai semua cocok.

## 6. Setelah semua cocok

1. Set `"verified": true` pada override model OLT tersebut (agar peringatan "OID belum
   terverifikasi" di log poller hilang).
2. Uji satu putaran tanpa menyimpan: `corepack pnpm --filter @omvi/poller poll-once -- --olt OLT-CONTOH`.
3. Aktifkan poller di **Pengaturan > Poller NOC** (`Aktifkan poller NOC`).
4. Pantau menu **NOC**: status ONU dan perangkat harus terisi dalam beberapa menit.

## 7. Keamanan

- `verify-snmp` dan poller hanya mengirim SNMP GET/GETBULK; tidak ada SET.
- SNMP community dibuka dari database memakai `OMVI_ENCRYPTION_KEY`, tidak pernah dicetak
  (keluaran dan log menyamarkannya).
- Jangan menjalankan perintah ini ke OLT dari jaringan yang tidak tepercaya; SNMP v2c tidak
  terenkripsi. Gunakan jaringan lokal atau VPN.
