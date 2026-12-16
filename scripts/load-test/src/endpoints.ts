/** Katalog endpoint berat yang diukur. Parameter dinamis (id) ditemukan dari API sebelum pengukuran. */

export interface EndpointSpec {
  /** Nama pendek untuk laporan. */
  name: string;
  /** Kelompok (laporan dikelompokkan per ini). */
  group: string;
  /** Path + query. */
  path: string;
  /** true = termasuk target p95 < 500 ms (daftar & dashboard). */
  target?: boolean;
}

export interface Discovered {
  subscriptionId: string;
  areaId: string;
  odpId: string;
  reports: { id: string; tables: { key: string; paged: boolean }[] }[];
}

/** Waktu ISO untuk rentang grafik NOC. */
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

export function buildCatalog(d: Discovered): EndpointSpec[] {
  const sub = d.subscriptionId;
  const day = 86_400_000;
  const list: EndpointSpec[] = [
    // NOC lebih dulu: ringkasannya hanya melihat sampel segar, jadi diukur selagi data baru dibangkitkan
    { group: "NOC", name: "Ringkasan NOC", path: "/api/noc/summary", target: true },
    { group: "NOC", name: "ONU bermasalah", path: "/api/noc/problem-onus?limit=100", target: true },
    { group: "NOC", name: "Perubahan status ONU 24 jam", path: "/api/noc/state-changes?hours=24&limit=50", target: true },
    { group: "NOC", name: "Grafik redaman 24 jam", path: `/api/noc/subscriptions/${sub}/optical?from=${encodeURIComponent(iso(day))}&to=${encodeURIComponent(iso(0))}` },
    { group: "NOC", name: "Grafik redaman 7 hari", path: `/api/noc/subscriptions/${sub}/optical?from=${encodeURIComponent(iso(7 * day))}&to=${encodeURIComponent(iso(0))}` },
    { group: "NOC", name: "Grafik traffic 24 jam", path: `/api/noc/subscriptions/${sub}/traffic?from=${encodeURIComponent(iso(day))}&to=${encodeURIComponent(iso(0))}` },
    { group: "NOC", name: "Grafik traffic 7 hari", path: `/api/noc/subscriptions/${sub}/traffic?from=${encodeURIComponent(iso(7 * day))}&to=${encodeURIComponent(iso(0))}` },
    { group: "NOC", name: "Riwayat status ONU 7 hari", path: `/api/noc/subscriptions/${sub}/state?from=${encodeURIComponent(iso(7 * day))}&to=${encodeURIComponent(iso(0))}` },
    { group: "Dashboard", name: "Dashboard", path: "/api/dashboard", target: true },
    { group: "Dashboard", name: "Dashboard 12 bulan", path: "/api/dashboard?months=12", target: true },
    { group: "Pelanggan", name: "Daftar pelanggan (halaman 1)", path: "/api/customers?pageSize=25", target: true },
    { group: "Pelanggan", name: "Daftar pelanggan (halaman 40)", path: "/api/customers?pageSize=25&page=40", target: true },
    { group: "Pelanggan", name: "Cari pelanggan: nama", path: `/api/customers?q=${encodeURIComponent("Contoh 12")}`, target: true },
    { group: "Pelanggan", name: "Cari pelanggan: kode", path: "/api/customers?q=LT0012", target: true },
    { group: "Pelanggan", name: "Cari pelanggan: telepon", path: `/api/customers?q=${encodeURIComponent("0812-0000-0123")}`, target: true },
    { group: "Pelanggan", name: "Cari pelanggan: PPPoE", path: "/api/customers?q=lt0012", target: true },
    { group: "Pelanggan", name: "Pelanggan lewat jatuh tempo", path: "/api/customers?due=overdue&sort=nextDueDate&dir=asc", target: true },
    { group: "Pelanggan", name: "Pelanggan per area", path: `/api/customers?areaId=${d.areaId}`, target: true },
    { group: "Peta", name: "Lapisan peta (semua)", path: "/api/map/features" },
    { group: "Peta", name: "Lapisan peta: pelanggan", path: "/api/map/features?layers=customers" },
    { group: "Kasir", name: "Cari pelanggan kasir", path: `/api/cashier/lookup?q=${encodeURIComponent("Contoh 12")}`, target: true },
    { group: "Kasir", name: "Rekap kasir hari ini", path: "/api/payments/recap", target: true },
    { group: "Kasir", name: "Daftar pembayaran", path: "/api/payments?pageSize=25", target: true },
    { group: "Penagihan", name: "Ringkasan penagihan", path: "/api/billing/overview", target: true },
    { group: "Penagihan", name: "Kandidat isolir", path: "/api/billing/isolation-candidates", target: true },
    { group: "Penagihan", name: "Reminder", path: "/api/billing/reminders", target: true },
    { group: "Penagihan", name: "Kandidat cabut", path: "/api/billing/dismantle-candidates", target: true },
    { group: "Alarm", name: "Daftar alarm", path: "/api/alarms", target: true },
    { group: "Alarm", name: "Hitungan alarm", path: "/api/alarms/count", target: true },
    { group: "Alarm", name: "Riwayat alarm", path: "/api/alarms/history", target: true },
    { group: "Alarm", name: "Alarm di peta", path: "/api/alarms/map" },
    { group: "Kotak masuk", name: "Daftar percakapan", path: "/api/inbox/conversations", target: true },
    { group: "Kotak masuk", name: "Percakapan belum dibaca", path: "/api/inbox/conversations?unread=1", target: true },
    { group: "Kotak masuk", name: "Jumlah belum dibaca", path: "/api/inbox/unread-count", target: true },
    { group: "Tiket", name: "Daftar tiket", path: "/api/tickets?pageSize=25", target: true },
    { group: "Tiket", name: "Papan tiket", path: "/api/tickets/board", target: true },
    { group: "Work order", name: "Daftar work order", path: "/api/work-orders?pageSize=25", target: true },
    { group: "Work order", name: "Menunggu validasi", path: "/api/work-orders/pending-validation", target: true },
    { group: "Keuangan", name: "Ringkasan kas", path: "/api/finance/summary", target: true },
    { group: "Keuangan", name: "Buku kas", path: "/api/finance/transactions?pageSize=25", target: true },
    { group: "Topologi", name: "Pohon area", path: `/api/topology/areas/${d.areaId}/tree` },
  ];
  for (const r of d.reports) {
    list.push({ group: "Laporan", name: `Laporan ${r.id}: ringkasan + tabel`, path: `/api/reports/${r.id}`, target: true });
    for (const t of r.tables) {
      list.push({ group: "Laporan", name: `Laporan ${r.id}: tab ${t.key}`, path: `/api/reports/${r.id}?table=${encodeURIComponent(t.key)}&page=1&pageSize=25`, target: true });
    }
  }
  return list;
}
