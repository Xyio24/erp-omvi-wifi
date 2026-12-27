/**
 * Daftar halaman yang dikunjungi crawler, disusun dari berkas kredensial seed-qa (ID contoh) dan role.
 * Tambah halaman baru di sini; setiap rute di apps/web/src/router.tsx harus punya satu entri (atau alasan di docs/qa-tampilan.md).
 */

/** Role yang boleh melihat setiap kelompok halaman hanya dipakai untuk memilih urutan; akses sebenarnya diatur API. */
export function buildPages(seed) {
  const sub = (k) => seed.subscriptions?.[k];
  const wo = (k) => seed.workOrders?.[k];

  const staff = [
    "/",
    "/customers",
    "/customers/new",
    sub("Aktif A") && `/customers/${sub("Aktif A").customerId}`,
    sub("Isolir") && `/customers/${sub("Isolir").customerId}`,
    sub("Menunggu Pasang") && `/customers/${sub("Menunggu Pasang").customerId}`,
    sub("Suspend") && `/customers/${sub("Suspend").customerId}`,
    sub("Berhenti") && `/customers/${sub("Berhenti").customerId}`,
    "/leads",
    "/leads/new",
    seed.leads?.[0] && `/leads/${seed.leads[0]}`,
    "/work-orders",
    "/work-orders/new",
    "/work-orders/validation",
    ...Object.values(seed.workOrders ?? {}).map((id) => `/work-orders/${id}`),
    "/my-tasks",
    "/tickets",
    ...(seed.tickets ?? []).slice(0, 3).map((id) => `/tickets/${id}`),
    "/inbox",
    seed.conversations?.[0] && `/inbox?c=${seed.conversations[0]}`,
    "/messages",
    "/templates",
    "/kasir",
    "/kasir/riwayat",
    "/kasir/setoran",
    "/penagihan",
    "/finance",
    "/inventory",
    "/laporan",
    "/topology",
    seed.areaId && `/topology/areas/${seed.areaId}`,
    "/map",
    "/noc",
    "/noc/alarms",
    "/noc/provisioning",
    "/noc/acs",
    "/network/routers",
    "/network/reconciliation",
    "/voucher-hotspot",
    "/staff",
    "/settings",
    "/system",
    "/go-live",
    "/impor-data",
    "/bantuan",
    "/halaman-tidak-ada",
  ].filter(Boolean);

  // Tab dan sub-halaman yang hanya dibuka lewat parameter URL
  const tabs = [
    ...(sub("Aktif A")
      ? ["layanan", "tagihan", "perangkat", "tiket", "riwayat", "lokasi", "jaringan"].map((t) => `/customers/${sub("Aktif A").customerId}?tab=${t}`)
      : []),
    ...["kas", "transfer", "kategori", "fee", "kasbon", "online", "laporan"].map((t) => `/finance?tab=${t}`),
    ...["saya", "mutasi", "aset", "model", "rab", "supplier"].map((t) => `/inventory?tab=${t}`),
    ...["reminder", "cabut", "riwayat"].map((t) => `/penagihan?tab=${t}`),
    ...["receivables", "customers", "operations", "finance", "inventory"].map((r) => `/laporan?report=${r}`),
    ...["bantuan?p=teknisi", "bantuan?p=kasir", "bantuan?p=owner"].map((p) => `/${p}`),
  ];

  // Lembar cetak: voucher A4, kuitansi A5 dan struk 58mm
  const print = [
    "/voucher-hotspot/cetak",
    seed.voucherBatchId && `/voucher-hotspot/cetak?batchId=${seed.voucherBatchId}`,
    seed.paymentId && `/kuitansi/${seed.paymentId}?layout=a5`,
    seed.paymentId && `/kuitansi/${seed.paymentId}?layout=58mm`,
  ].filter(Boolean);

  const technician = [
    "/teknisi",
    "/teknisi/antrean",
    "/teknisi/akun",
    wo("assigned") && `/teknisi/wo/${wo("assigned")}`,
    wo("in_progress") && `/teknisi/wo/${wo("in_progress")}`,
    wo("in_progress") && `/teknisi/wo/${wo("in_progress")}/isi`,
  ].filter(Boolean);

  // /portal/masuk: halaman masuk portal dibuka langsung (tanpa sesi)
  const publicPages = ["/login", "/isolir", "/cek-tagihan", "/portal", "/portal/masuk", "/halaman-tidak-ada"];
  // Tiket pertama seed milik "Aktif A" dan tiket kedua milik "Aktif B" (urutan seed-qa: open, in_progress, ...)
  // /portal/halaman-tidak-ada: jalur yang tidak dikenal di sesi portal (Halaman tidak ditemukan dengan tombol ke Beranda)
  const portalSignedIn = ["/portal", "/portal/bayar", "/portal/pembayaran", "/portal/gangguan", seed.tickets?.[0] && `/portal/gangguan/${seed.tickets[0]}`, "/portal/wifi", "/portal/profil", "/portal/halaman-tidak-ada"].filter(Boolean);
  // Kuitansi seed milik "Aktif B": halaman cetak portal dan detail tiketnya, di sesi pelanggan itu
  const portalSignedInB = [seed.paymentId && `/portal/kuitansi/${seed.paymentId}`, seed.tickets?.[1] && `/portal/gangguan/${seed.tickets[1]}`].filter(Boolean);

  return { staff, tabs, print, technician, publicPages, portalSignedIn, portalSignedInB };
}

/** Halaman untuk satu role. Owner mendapat semua tab dan lembar cetak; teknisi mendapat PWA. */
export function pagesForRole(role, pages, filt) {
  if (role === "teknisi") return [...filt(pages.technician), ...filt(pages.staff).slice(0, 3)];
  if (role === "owner") return [...filt(pages.staff), ...filt(pages.tabs), ...filt(pages.print), ...filt(pages.technician)];
  if (role === "super_admin" || role === "admin") return [...filt(pages.staff), ...filt(pages.tabs).slice(0, 8), ...filt(pages.print)];
  // Kasir juga membuka kuitansi A5 dan struk 58mm dari riwayat dan layar sukses pembayaran
  if (role === "kasir") return [...firstPerPattern(filt(pages.staff)), ...filt(pages.print).filter((p) => p.startsWith("/kuitansi/"))];
  // Role lain: satu contoh per pola halaman rinci (detail WO, tiket, pelanggan); keadaan lain dicakup owner
  return firstPerPattern(filt(pages.staff));
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Pertahankan hanya halaman pertama untuk setiap pola jalur setelah ID diganti `:id`. */
export function firstPerPattern(list) {
  const seen = new Set();
  return list.filter((p) => {
    const key = p.replace(UUID, ":id").split("?")[0];
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Halaman PWA teknisi memakai target sentuh 48px (rencana 9.1). */
export const isTechnicianPath = (path) => path === "/teknisi" || path.startsWith("/teknisi/");
