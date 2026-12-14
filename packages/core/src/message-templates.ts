/**
 * Template pesan default untuk menu "Template Pesan". Isi diambil dari rumus teks WA di sheet lama
 * (Kasir Pembayaran E12, REMINDER ISOLIR F8, Gambuta Tes Reminder L8, Jadwal New).
 * Saat seed, template ini disalin ke database; setelah itu admin bebas mengubahnya dari UI.
 *
 * Info rekening & nama perusahaan sengaja menjadi variabel ({{info_rekening}}, {{nama_perusahaan}})
 * yang diisi dari Pengaturan, bukan ditulis di kode.
 */

export type TemplateAudience = "customer" | "technician_group" | "noc_group";
export type TemplateSendMode = "auto" | "manual" | "both";

export interface TemplateVariable {
  key: string;
  label: string;
  example: string;
}

export interface MessageTemplateDefinition {
  key: string;
  name: string;
  description: string;
  audience: TemplateAudience;
  defaultMode: TemplateSendMode;
  variables: readonly string[];
  body: string;
}

/** Katalog semua variabel yang dikenal sistem, dengan contoh untuk preview. */
export const TEMPLATE_VARIABLES: Record<string, TemplateVariable> = Object.fromEntries(
  (
    [
      ["nama_perusahaan", "Nama perusahaan", "OMVI NET"],
      ["info_rekening", "Info rekening pembayaran", "- BRI: 0000 0000 0000 000 a/n Nama Pemilik"],
      ["nama", "Nama pelanggan", "Bapak Contoh"],
      ["id_pelanggan", "ID pelanggan", "111137"],
      ["alamat", "Alamat", "Jl. Contoh No. 1 RT 01 RW 02"],
      ["no_wa", "No WhatsApp", "6281234567890"],
      ["paket", "Paket layanan", "15 Mbps"],
      ["nominal", "Nominal (format Rupiah)", "Rp 120.000"],
      ["tanggal_bayar", "Tanggal pembayaran", "07 Des 2026"],
      ["metode_bayar", "Metode pembayaran", "Rekening BRI"],
      ["kasir", "Nama kasir", "Kasir Contoh"],
      ["jatuh_tempo_sebelumnya", "Jatuh tempo sebelumnya", "07/Des/26"],
      ["jatuh_tempo", "Jatuh tempo", "06/Jan/27"],
      ["sisa_hari", "Sisa hari menuju jatuh tempo", "2"],
      ["closing_by", "Closing by", "Sales"],
      ["koordinat", "Titik koordinat", "-6.175392,106.827153"],
      ["link_maps", "Link Google Maps", "https://maps.google.com/?q=-6.175392,106.827153"],
      ["foto_rumah", "Link foto rumah", "https://erp.example/f/abc"],
      ["foto_jalur", "Link foto jalur", "https://erp.example/f/def"],
      ["foto_lokasi", "Link foto lokasi", "https://erp.example/f/ghi"],
      ["area", "Area", "Sukamaju"],
      ["kode_area_port", "Kode port area", "DENG 1.1.1"],
      ["kode_rk", "Kode RK", "DENG 1.1.1.1"],
      ["port_rk", "Port RK", "3"],
      ["kode_odp", "Kode ODP", "DENG 1.1.1.1.3"],
      ["port_odp", "Port ODP", "7"],
      ["teknisi", "Teknisi / PJ", "Teknisi Contoh"],
      ["tanggal_psb", "Tanggal PSB", "14 Des 2026"],
      ["penempatan", "Penempatan", "Tiang Listrik"],
      ["jarak", "Jarak (meter)", "120"],
      ["tipe_kabel", "Tipe kabel", "2 Core Jeltube"],
      ["catatan", "Catatan", "-"],
      ["no_wo", "Nomor work order", "WO-PSB-2612-0001"],
      ["jenis_wo", "Jenis work order", "Gangguan"],
      ["judul_wo", "Judul work order", "Internet mati sejak pagi"],
      ["jadwal", "Jadwal pengerjaan", "15 Des 2026"],
      ["judul_alarm", "Judul alarm", "ODP DENG 1.1.1.1.3 DOWN"],
      ["severity", "Tingkat alarm", "KRITIS"],
      ["lokasi", "Lokasi gangguan", "Sukamaju › RK 1 › ODP 3"],
      ["jumlah_terdampak", "Jumlah pelanggan terdampak", "7"],
      ["waktu_mulai", "Waktu mulai", "14 Des 2026 08:15"],
      ["detail", "Detail tambahan", "7 dari 8 ONU LOS bersamaan"],
    ] as const
  ).map(([key, label, example]) => [key, { key, label, example }]),
);

export const DEFAULT_MESSAGE_TEMPLATES: readonly MessageTemplateDefinition[] = [
  {
    key: "KONFIRMASI_BAYAR",
    name: "Konfirmasi Pembayaran",
    description: "Dikirim ke pelanggan setelah kasir mencatat pembayaran.",
    audience: "customer",
    defaultMode: "both",
    variables: ["tanggal_bayar", "metode_bayar", "id_pelanggan", "nama", "nominal", "paket", "jatuh_tempo_sebelumnya", "jatuh_tempo", "kasir", "info_rekening"],
    body: [
      "*Konfirmasi Pembayaran Layanan Internet*",
      "",
      "Pembayaran untuk layanan internet Anda telah kami terima pada tanggal {{tanggal_bayar}} melalui metode pembayaran {{metode_bayar}}. Terima kasih atas kepercayaan Anda menggunakan layanan kami.",
      "",
      "*Rincian Pelanggan:*",
      "ID Pelanggan : {{id_pelanggan}}",
      "Nama Pelanggan : {{nama}}",
      "",
      "*Rincian Pembayaran:*",
      "Nominal : {{nominal}}",
      "Paket : {{paket}}",
      "Jatuh Tempo Sebelumnya : {{jatuh_tempo_sebelumnya}}",
      "Jatuh Tempo Berikutnya : {{jatuh_tempo}}",
      "Kasir : {{kasir}}",
      "",
      "Pembayaran berikutnya dapat dilakukan melalui rekening berikut:",
      "{{info_rekening}}",
      "",
      "Dan Jangan lupa memberikan Bukti Transfer dengan Keterangan atau deskripsi sesuai *ID Customer*",
      "",
      "Terima kasih telah menggunakan layanan kami..",
    ].join("\n"),
  },
  {
    key: "REMINDER_H2",
    name: "Reminder Jatuh Tempo H-2",
    description: "Dikirim otomatis 2 hari sebelum jatuh tempo.",
    audience: "customer",
    defaultMode: "both",
    variables: ["nama", "nama_perusahaan", "sisa_hari", "id_pelanggan", "alamat", "paket", "nominal", "jatuh_tempo", "info_rekening"],
    body: [
      "Halo {{nama}}",
      "",
      "Terima kasih atas kepercayaan Anda menggunakan layanan {{nama_perusahaan}}.",
      "Kami informasikan tagihan Anda akan jatuh tempo {{sisa_hari}} hari lagi.",
      "",
      "Berikut detail pelanggan:",
      "Nama Pelanggan : {{nama}}",
      "ID Pelanggan : {{id_pelanggan}}",
      "Alamat : {{alamat}}",
      "Paket Layanan : {{paket}}",
      "Harga Layanan : {{nominal}}",
      "Jatuh Tempo : {{jatuh_tempo}}",
      "",
      "Segera lakukan pembayaran melalui nomor rekening berikut:",
      "",
      "{{info_rekening}}",
      "",
      "",
      "Mohon konfirmasi ulang jika sudah melakukan pembayaran dengan mengirim bukti transfernya ke nomor ini yaa Kak😊🙏🏼 Terima Kasih",
    ].join("\n"),
  },
  {
    key: "REMINDER_H1",
    name: "Reminder Jatuh Tempo H-1",
    description: "Dikirim otomatis 1 hari sebelum jatuh tempo.",
    audience: "customer",
    defaultMode: "both",
    variables: ["nama_perusahaan", "id_pelanggan", "jatuh_tempo", "sisa_hari", "nominal"],
    body: [
      "Selamat pagi Bapak/Ibu,",
      "",
      "Kami dari {{nama_perusahaan}}. Kami mengingatkan bahwa layanan WiFi dengan *ID Pelanggan {{id_pelanggan}}* akan memasuki masa isolir pada {{jatuh_tempo}} ({{sisa_hari}} hari lagi).",
      "",
      "Tagihan layanan Anda sebesar {{nominal}}.",
      "",
      "Mohon segera melakukan pembayaran agar layanan tetap aktif dan tidak terisolir.",
      "",
      "Silakan konfirmasi pesan ini jika Bapak/Ibu sudah melakukan pembayaran. Terima kasih 🙏",
    ].join("\n"),
  },
  {
    key: "ISOLIR",
    name: "Pemberitahuan Isolir",
    description: "Dikirim saat layanan pelanggan diisolir otomatis.",
    audience: "customer",
    defaultMode: "both",
    variables: ["nama", "nama_perusahaan", "id_pelanggan", "jatuh_tempo", "nominal", "paket", "info_rekening"],
    body: [
      "Halo {{nama}},",
      "",
      "Layanan internet {{nama_perusahaan}} dengan *ID Pelanggan {{id_pelanggan}}* saat ini *terisolir* karena telah melewati jatuh tempo {{jatuh_tempo}}.",
      "",
      "Tagihan: {{nominal}} ({{paket}})",
      "Silakan lakukan pembayaran melalui:",
      "{{info_rekening}}",
      "",
      "Layanan akan aktif kembali otomatis setelah pembayaran dikonfirmasi. Terima kasih 🙏",
    ].join("\n"),
  },
  {
    key: "AKTIVASI",
    name: "Selamat Datang / Aktivasi",
    description: "Dikirim setelah WO PSB divalidasi dan layanan aktif.",
    audience: "customer",
    defaultMode: "both",
    variables: ["nama_perusahaan", "nama", "id_pelanggan", "paket", "jatuh_tempo"],
    body: [
      "Selamat datang di {{nama_perusahaan}}, {{nama}}! 🎉",
      "",
      "Layanan internet Anda sudah aktif.",
      "ID Pelanggan : {{id_pelanggan}}",
      "Paket : {{paket}}",
      "Jatuh Tempo Pertama : {{jatuh_tempo}}",
      "",
      "Simpan ID Pelanggan ini untuk pembayaran dan laporan gangguan. Terima kasih 🙏",
    ].join("\n"),
  },
  {
    key: "WO_PSB",
    name: "Work Order PSB ke Grup Teknisi",
    description: "Dikirim ke grup WA teknisi saat WO pasang baru dibuat.",
    audience: "technician_group",
    defaultMode: "both",
    variables: ["no_wo", "closing_by", "nama", "id_pelanggan", "alamat", "no_wa", "koordinat", "link_maps", "foto_rumah", "foto_jalur", "paket", "kode_odp", "port_odp", "teknisi", "tanggal_psb"],
    body: [
      "*WORK ORDER PSB* {{no_wo}}",
      "Closing By : {{closing_by}}",
      "Nama Pelanggan : {{nama}}",
      "ID Pelanggan : {{id_pelanggan}}",
      "Alamat : {{alamat}}",
      "No WA : {{no_wa}}",
      "Titik Koordinat : {{koordinat}}",
      "Maps : {{link_maps}}",
      "Foto Rumah : {{foto_rumah}}",
      "Foto Jalur : {{foto_jalur}}",
      "Paket Layanan : {{paket}}",
      "ODP : {{kode_odp}}",
      "Port : {{port_odp}}",
      "Teknisi : {{teknisi}}",
      "Tanggal PSB : {{tanggal_psb}}",
    ].join("\n"),
  },
  {
    key: "WO_RK",
    name: "Work Order RK ke Grup Teknisi",
    description: "Dikirim ke grup WA teknisi saat WO pembangunan RK dibuat.",
    audience: "technician_group",
    defaultMode: "both",
    variables: ["no_wo", "teknisi", "kode_rk", "kode_area_port", "koordinat", "link_maps", "penempatan", "jarak", "tipe_kabel", "foto_lokasi", "catatan"],
    body: [
      "*WORK ORDER RK* {{no_wo}}",
      "PJ Teknisi : {{teknisi}}",
      "Kode RK : {{kode_rk}}",
      "Kode Port Area : {{kode_area_port}}",
      "Kordinat : {{koordinat}}",
      "Maps : {{link_maps}}",
      "Penempatan : {{penempatan}}",
      "Jarak : {{jarak}} m",
      "Tipe Kabel : {{tipe_kabel}}",
      "Foto Lokasi : {{foto_lokasi}}",
      "Catatan : {{catatan}}",
    ].join("\n"),
  },
  {
    key: "WO_ODP",
    name: "Work Order ODP ke Grup Teknisi",
    description: "Dikirim ke grup WA teknisi saat WO pembangunan ODP dibuat.",
    audience: "technician_group",
    defaultMode: "both",
    variables: ["no_wo", "teknisi", "kode_odp", "kode_rk", "area", "port_rk", "koordinat", "link_maps", "penempatan", "jarak", "tipe_kabel", "foto_lokasi", "catatan"],
    body: [
      "*WORK ORDER ODP* {{no_wo}}",
      "PJ Teknisi : {{teknisi}}",
      "Kode ODP : {{kode_odp}}",
      "Kode RK : {{kode_rk}}",
      "Area : {{area}}",
      "Port RK : {{port_rk}}",
      "Kordinat : {{koordinat}}",
      "Maps : {{link_maps}}",
      "Penempatan : {{penempatan}}",
      "Jarak : {{jarak}} m",
      "Tipe Kabel : {{tipe_kabel}}",
      "Foto Lokasi : {{foto_lokasi}}",
      "Catatan : {{catatan}}",
    ].join("\n"),
  },
  {
    key: "WO_UMUM",
    name: "Work Order Lain ke Grup Teknisi",
    description: "Dikirim ke grup WA teknisi untuk WO gangguan, cabut, pindah alamat, ganti perangkat, dan buka area.",
    audience: "technician_group",
    defaultMode: "both",
    variables: ["jenis_wo", "no_wo", "judul_wo", "teknisi", "jadwal", "nama", "id_pelanggan", "alamat", "no_wa", "link_maps", "catatan"],
    body: [
      "*WORK ORDER {{jenis_wo}}* {{no_wo}}",
      "{{judul_wo}}",
      "Teknisi : {{teknisi}}",
      "Jadwal : {{jadwal}}",
      "Pelanggan : {{nama}} ({{id_pelanggan}})",
      "Alamat : {{alamat}}",
      "No WA : {{no_wa}}",
      "Maps : {{link_maps}}",
      "Catatan : {{catatan}}",
    ].join("\n"),
  },
  {
    key: "ALARM_NOC",
    name: "Alarm Gangguan ke Grup NOC",
    description: "Dikirim ke grup WA NOC saat alarm ODP/RK/PON/OLT terdeteksi.",
    audience: "noc_group",
    defaultMode: "auto",
    variables: ["judul_alarm", "severity", "lokasi", "jumlah_terdampak", "waktu_mulai", "detail"],
    body: [
      "🚨 *{{judul_alarm}}*",
      "Tingkat : {{severity}}",
      "Lokasi : {{lokasi}}",
      "Terdampak : {{jumlah_terdampak}} pelanggan",
      "Mulai : {{waktu_mulai}}",
      "{{detail}}",
    ].join("\n"),
  },
];

/** Contoh nilai untuk preview template di editor. */
export function exampleTemplateValues(): Record<string, string> {
  return Object.fromEntries(Object.values(TEMPLATE_VARIABLES).map((v) => [v.key, v.example]));
}
