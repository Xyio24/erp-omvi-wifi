/**
 * Registri ikon (R-04): ikon menu per modul, masing-masing dengan alasan relevansinya. lucide-react tetap
 * dipakai karena sudah dipakai di 123 berkas dan di-tree-shake; goresan 2px-nya serasi dengan bobot system-ui.
 * Ikon dekoratif selalu aria-hidden; ikon pada tombol ikon saja diberi nama lewat aria-label tombolnya.
 * Glyph status BUKAN Lucide: SVG sendiri di status-tag.tsx (lingkaran, segitiga, persegi, cincin, gembok, jam).
 */
import {
  Banknote,
  BarChart3,
  BellRing,
  BookOpen,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  Handshake,
  Inbox,
  Landmark,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  Map as MapIcon,
  MessageCircle,
  MessageSquareText,
  Network,
  PlugZap,
  RadioTower,
  Router as RouterIcon,
  Scale,
  Server,
  Settings,
  Siren,
  Smartphone,
  Ticket,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface IconEntry {
  icon: LucideIcon;
  /** Satu baris alasan relevansi (bukti R-04). */
  why: string;
}

/** Ikon per tujuan menu (kunci = path rute). */
export const NAV_ICONS = {
  "/": { icon: LayoutDashboard, why: "Dasbor: susunan panel ringkasan." },
  "/customers": { icon: Users, why: "Pelanggan adalah orang." },
  "/leads": { icon: Handshake, why: "Lead: calon pelanggan yang sedang didekati sales." },
  "/work-orders": { icon: ClipboardList, why: "Work order: daftar pekerjaan lapangan." },
  "/work-orders/validation": { icon: ClipboardCheck, why: "Validasi: daftar pekerjaan yang diperiksa dan dicentang." },
  "/tickets": { icon: LifeBuoy, why: "Tiket: permintaan bantuan pelanggan." },
  "/inbox": { icon: Inbox, why: "Kotak masuk pesan WhatsApp pelanggan." },
  "/my-tasks": { icon: ClipboardCheck, why: "Tugas teknisi yang harus diselesaikan." },
  "/teknisi": { icon: Smartphone, why: "Aplikasi teknisi untuk HP." },
  "/kasir": { icon: Banknote, why: "Kasir menerima uang tunai dan transfer." },
  "/penagihan": { icon: BellRing, why: "Penagihan: pengingat jatuh tempo." },
  "/finance": { icon: Landmark, why: "Keuangan: kas dan buku besar." },
  "/inventory": { icon: Boxes, why: "Inventaris: stok barang dan perangkat." },
  "/laporan": { icon: BarChart3, why: "Laporan berisi tabel dan grafik angka." },
  "/topology": { icon: Network, why: "Topologi: pohon PON, RK, ODP." },
  "/map": { icon: MapIcon, why: "Peta jaringan." },
  "/noc": { icon: RadioTower, why: "NOC memantau perangkat pemancar/jaringan." },
  "/noc/alarms": { icon: Siren, why: "Alarm gangguan jaringan." },
  "/noc/provisioning": { icon: PlugZap, why: "Provisioning: menyambungkan ONU baru ke OLT." },
  "/noc/acs": { icon: Cpu, why: "Perangkat ACS: modem pelanggan yang dikelola jarak jauh." },
  "/network/routers": { icon: RouterIcon, why: "Router MikroTik." },
  "/voucher-hotspot": { icon: Ticket, why: "Voucher hotspot dicetak seperti karcis." },
  "/network/reconciliation": { icon: Scale, why: "Rekonsiliasi: menimbang data ERP dengan router." },
  "/messages": { icon: MessageCircle, why: "Riwayat pesan WhatsApp keluar." },
  "/templates": { icon: MessageSquareText, why: "Template teks pesan." },
  "/staff": { icon: UserCog, why: "Pegawai dan pengaturan akses akun." },
  "/settings": { icon: Settings, why: "Pengaturan aplikasi." },
  "/system": { icon: Server, why: "Status server dan layanan." },
  "/go-live": { icon: ListChecks, why: "Kesiapan go-live adalah daftar periksa (bukan roket)." },
  "/bantuan": { icon: BookOpen, why: "Bantuan: buku panduan per peran." },
} as const satisfies Record<string, IconEntry>;

export type NavIconKey = keyof typeof NAV_ICONS;
