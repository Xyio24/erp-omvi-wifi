/**
 * Voucher Hotspot: profil, batch, daftar voucher (jual / cetak / tarik), dan laporan penjualan.
 * Perubahan di router dikerjakan worker (simulasi sampai pemilik mengaktifkan live), jadi status "Siap jual"
 * baru muncul setelah voucher terbukti ada di router.
 *
 * Halaman konsol NOC yang juga dibuka kasir (jual dan cetak): judul ringkas, strip mode router dari
 * GET /hotspot/options SAJA (kasir tidak boleh memanggil endpoint pengaturan, OLT, atau device-modes), lalu tab.
 * Titik fokus per tab: tabel voucher, kartu batch, dan angka kunci "Pendapatan" di tab Penjualan.
 * Setiap tombol yang menulis ke router menyebut modenya: "... (LIVE)" merah atau "Simulasikan ..." biru.
 * Sales dan teknisi melihat ForbiddenState tanpa satu permintaan pun.
 *
 * Ikon tombol (R-04): Plus = menambah data baru, Printer = membuka halaman cetak kartu, Download = berkas CSV,
 * RefreshCw = kirim/baca ulang dari router, Ban = menarik voucher dari router. Tombol lain tanpa ikon.
 */
import { formatRupiah, hotspotPermissions, VOUCHER_STATUSES, VOUCHER_STATUS_LABELS, type VoucherStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Ban, Download, Plus, Printer, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { writeActionLabel, writeActionVariant } from "../../components/olt/modes";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  Checkbox,
  CommandBlock,
  DataTable,
  DeviceNotice,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  Input,
  KeyFigure,
  LoadingState,
  ModeChip,
  ModeStrip,
  PageHeader,
  Pagination,
  QuerySelect,
  Select,
  Stat,
  StatRow,
  StatusTag,
  StickyActionBar,
  TabPanel,
  Tabs,
  Textarea,
  type Column,
  type QueryLike,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import {
  hotspotMetaQuery,
  hotspotOptionsQuery,
  hotspotProfilesQuery,
  hotspotRunsQuery,
  hotspotSalesQuery,
  newIdempotencyKey,
  saleReportQuery,
  voucherBatchesQuery,
  voucherBatchQuery,
  vouchersQuery,
  type HotspotOptions,
  type HotspotProfile,
  type HotspotRun,
  type HotspotSale,
  type VoucherBatch,
  type VoucherItem,
} from "../../lib/hotspot";
import { meQuery, useApiMutation } from "../../lib/queries";
import { DEVICE_RUN_STATUS, PAYMENT_STATUS } from "../../lib/status";
import { formatDate, formatDateTime, formatNumber } from "../../lib/utils";
import { BATCH_STATUS_META, confirmModeOf, hotspotModeEntries, hotspotRouterReason, hotspotWriteMode, VOUCHER_STATUS_META, type HotspotWriteMode } from "./modes";

type TabKey = "voucher" | "batch" | "profil" | "penjualan";

const PAGE_SIZE = 50;
const ID_BASE = "hotspot";

type OptionsQuery = QueryLike<HotspotOptions>;

function today(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
}

function usageLabel(v: VoucherItem): string {
  if (!v.firstUsedAt) return "–";
  const hours = Math.floor(v.usedUptimeSec / 3600);
  const minutes = Math.floor((v.usedUptimeSec % 3600) / 60);
  const mb = Math.round(v.usedBytes / 1024 / 1024);
  return `${hours} j ${minutes} m · ${formatNumber(mb)} MB`;
}

/** Turunan QueryLike dengan data yang sudah dipetakan (untuk QuerySelect dari sebagian respons). */
function mapQuery<T, U>(q: QueryLike<T>, pick: (data: T) => U): QueryLike<U> {
  return { data: q.data === undefined ? undefined : pick(q.data), error: q.error, isPending: q.isPending, isError: q.isError, refetch: q.refetch };
}

/** Chip mode + kalimat penjelas di badan dialog (permukaan buram, bukan kaca). */
function WriteModeLine({ mode, className }: { mode: HotspotWriteMode; className?: string }) {
  return (
    <p className={cn("flex flex-wrap items-center gap-2 text-sm text-ink-soft", className)}>
      <ModeChip mode={mode.mode} device={mode.device ?? undefined} />
      <span>{hotspotRouterReason(mode.mode)}</span>
    </p>
  );
}

const header = (
  <PageHeader title="Voucher Hotspot" description="Voucher WiFi tamu lewat hotspot MikroTik. Worker mengirim voucher ke router; dalam mode simulasi tidak ada yang ditulis ke router." />
);

export function HotspotPage() {
  const me = useQuery(meQuery);
  // Hak akses dari peran sesi (aturan @omvi/core yang sama dengan API): tanpa hak, tidak ada permintaan 403
  const allowed = me.data ? hotspotPermissions(me.data.roles).view : false;
  const meta = useQuery({ ...hotspotMetaQuery, enabled: allowed });
  const options = useQuery({ ...hotspotOptionsQuery, enabled: allowed });
  const [tab, setTab] = useState<TabKey>("voucher");

  if (me.isPending)
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  if (me.isError)
    return (
      <Page>
        {header}
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      </Page>
    );
  if (!allowed)
    return (
      <Page>
        {header}
        <ForbiddenState message="Voucher Hotspot hanya untuk admin, NOC, kasir, super admin, dan owner." />
      </Page>
    );
  if (meta.isPending)
    return (
      <Page>
        {header}
        <LoadingState label="Memuat voucher hotspot…" />
      </Page>
    );
  if (meta.isError)
    return (
      <Page>
        {header}
        <ErrorBlock error={meta.error} onRetry={() => void meta.refetch()} />
      </Page>
    );
  const perm = meta.data.permissions;
  const tabs = [
    { key: "voucher" as const, label: "Voucher" },
    { key: "batch" as const, label: "Batch" },
    ...(perm.manage ? [{ key: "profil" as const, label: "Profil & harga" }] : []),
    { key: "penjualan" as const, label: "Penjualan" },
  ];

  return (
    <Page>
      {header}
      <div className="-mt-4 mb-5 space-y-3">
        <ModeStrip devices={hotspotModeEntries(options.data?.routers)} />
        {options.isError && <ErrorState title="Daftar router gagal dimuat" error={options.error} onRetry={() => void options.refetch()} />}
        {!meta.data.settings.allowSaleUnsynced && (
          <DeviceNotice tone="info">Voucher baru bisa dijual setelah terbukti ada di router (status “Siap jual”). Selama router disimulasikan, voucher tetap berstatus “Dibuat”.</DeviceNotice>
        )}
      </div>
      <Tabs items={tabs} value={tab} onChange={setTab} idBase={ID_BASE} label="Bagian voucher hotspot" className="mb-5" />
      <TabPanel idBase={ID_BASE} tabKey={tab}>
        {tab === "voucher" && <VoucherTab canSell={perm.sell} canPrint={perm.print} canManage={perm.manage} options={options} />}
        {tab === "batch" && <BatchTab canManage={perm.manage} canPrint={perm.print} options={options} />}
        {tab === "profil" && perm.manage && <ProfileTab options={options} />}
        {tab === "penjualan" && <SalesTab canManage={perm.manage} />}
      </TabPanel>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Voucher
// ---------------------------------------------------------------------------

function VoucherTab({ canSell, canPrint, canManage, options }: { canSell: boolean; canPrint: boolean; canManage: boolean; options: OptionsQuery }) {
  const batches = useQuery(voucherBatchesQuery);
  const { confirm } = useConfirm();
  const [batchId, setBatchId] = useState("");
  const [status, setStatus] = useState<VoucherStatus | "">("");
  const [code, setCode] = useState("");
  const [page, setPage] = useState(1);
  // id voucher -> id batch (untuk mengetahui router mana yang disentuh saat ditarik)
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(new Map());
  const [selling, setSelling] = useState(false);

  const codeQuery = code.trim().length >= 4 ? code.trim() : undefined;
  const list = useQuery({ ...vouchersQuery({ batchId: batchId || undefined, status, code: codeQuery, page, pageSize: PAGE_SIZE }), placeholderData: (p) => p });
  const items = list.data?.items ?? [];
  const filterCount = (batchId ? 1 : 0) + (status ? 1 : 0) + (codeQuery ? 1 : 0);
  const clearFilters = () => {
    setBatchId("");
    setStatus("");
    setCode("");
    setPage(1);
  };

  const routerIds = useMemo(() => {
    if (!batches.data) return undefined;
    const ids = [...new Set(selected.values())].map((b) => batches.data.find((x) => x.id === b)?.routerId);
    return ids.every((x): x is string => Boolean(x)) ? ids : undefined;
  }, [batches.data, selected]);
  const retireMode: HotspotWriteMode = routerIds ? hotspotWriteMode(options.data?.routers, routerIds) : { mode: "unknown", device: null };

  const retire = useApiMutation({
    fn: () => api<{ requested: number; skipped: number }>("/hotspot/vouchers/retire", { method: "POST", body: { voucherIds: [...selected.keys()] } }),
    invalidate: [["hotspot"]],
    success: (r) => `${r.requested} voucher diminta ditarik dari router${r.skipped ? ` (${r.skipped} dilewati)` : ""}`,
    onSuccess: () => setSelected(new Map()),
  });

  const toggle = (v: VoucherItem) =>
    setSelected((s) => {
      const n = new Map(s);
      if (n.has(v.id)) n.delete(v.id);
      else n.set(v.id, v.batchId);
      return n;
    });
  const allOnPage = items.length > 0 && items.every((i) => selected.has(i.id));
  const toggleAll = () =>
    setSelected((s) => {
      const n = new Map(s);
      for (const i of items) {
        if (allOnPage) n.delete(i.id);
        else n.set(i.id, i.batchId);
      }
      return n;
    });
  const printHref = selected.size ? `/voucher-hotspot/cetak?ids=${[...selected.keys()].join(",")}` : null;

  const columns: Column<VoucherItem>[] = [
    {
      key: "pilih",
      header: <span className="sr-only">Pilih</span>,
      headerClassName: "relative w-10",
      mobile: "title",
      cell: (v) => (
        // Label 44px di layar sentuh: seluruh area bisa diketuk; nama tetap "Pilih voucher <no>" (sr-only)
        <label className="relative inline-flex min-h-6 min-w-6 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <input type="checkbox" className="size-5 shrink-0 rounded-chip accent-primary-strong" checked={selected.has(v.id)} onChange={() => toggle(v)} />
          <span className="sr-only">Pilih voucher {v.seq}</span>
        </label>
      ),
    },
    { key: "kode", header: "Kode", mobile: "title", cell: (v) => <span className="font-mono">{v.codeMasked}</span> },
    { key: "no", header: "No", numeric: true, cell: (v) => v.seq },
    {
      key: "batch",
      header: "Batch / profil",
      cell: (v) => (
        <span className="inline-flex flex-col">
          <span className="font-mono text-ink">{v.batchCode}</span>
          <span className="text-xs text-ink-muted">{v.profileName}</span>
        </span>
      ),
    },
    { key: "harga", header: "Harga", numeric: true, cell: (v) => formatRupiah(v.price) },
    {
      key: "status",
      header: "Status",
      mobile: "title",
      cell: (v) => (
        <span className="inline-flex flex-col items-start gap-1">
          <span className="inline-flex flex-wrap gap-1">
            <StatusTag meta={VOUCHER_STATUS_META[v.status]} />
            {v.retireRequestedAt && v.status !== "disabled" && <StatusTag meta={{ label: "Menunggu ditarik", family: "neutral", glyph: "clock" }} />}
          </span>
          {/* danger-strong: tetap 5,87:1 di baris terpilih (#EBF5FF); danger biasa hanya 4,38:1 di sana */}
          {v.syncError && <span className="max-w-xs text-xs text-danger-strong [overflow-wrap:anywhere]">{v.syncError}</span>}
        </span>
      ),
    },
    { key: "terjual", header: "Terjual", cell: (v) => (v.soldAt ? formatDateTime(v.soldAt) : "–") },
    { key: "pakai", header: "Pemakaian", cell: (v) => usageLabel(v) },
  ];

  return (
    <div className="space-y-4">
      <FilterBar
        search={{ label: "Cari kode lengkap", value: code, onChange: (s) => { setCode(s); setPage(1); }, placeholder: "Kode utuh, min. 4 karakter" }}
        filters={
          <>
            <Field label="Batch" className="min-w-48">
              {(id) => (
                <QuerySelect
                  id={id}
                  query={batches}
                  placeholder="Semua batch"
                  emptyLabel="Semua batch"
                  value={batchId}
                  onChange={(e) => { setBatchId(e.target.value); setPage(1); }}
                  optionValue={(b) => b.id}
                  optionLabel={(b) => `${b.code} · ${b.profileName}`}
                />
              )}
            </Field>
            <Field label="Status" className="min-w-48">
              {(id) => (
                <Select id={id} value={status} onChange={(e) => { setStatus(e.target.value as VoucherStatus | ""); setPage(1); }}>
                  <option value="">Semua status</option>
                  {VOUCHER_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {VOUCHER_STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </>
        }
        activeCount={filterCount}
        resultCount={list.data ? `${formatNumber(list.data.total)} voucher` : undefined}
        onClear={clearFilters}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Checkbox label="Pilih semua di halaman ini" checked={allOnPage} disabled={items.length === 0} onChange={toggleAll} />
        {canSell && <Button onClick={() => setSelling(true)}>Jual voucher</Button>}
      </div>

      <DataTable
        label="Daftar voucher"
        columns={columns}
        rows={list.data?.items}
        rowKey={(v) => v.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        isSelected={(v) => selected.has(v.id)}
        empty={
          filterCount > 0 ? (
            <FilteredEmptyState onClearFilter={clearFilters} />
          ) : (
            <EmptyState title="Belum ada voucher">{canManage ? "Buat batch voucher lewat tab Batch." : "Admin atau NOC membuat batch voucher lebih dulu."}</EmptyState>
          )
        }
        pagination={list.data && list.data.total > PAGE_SIZE ? <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPageChange={setPage} /> : undefined}
      />

      {selected.size > 0 && (
        <StickyActionBar summary={<span className="font-medium">{selected.size} voucher dipilih</span>}>
          {canSell && (
            <Button size="sm" onClick={() => setSelling(true)}>
              Jual
            </Button>
          )}
          {canPrint && printHref && (
            <a href={printHref} target="_blank" rel="noreferrer" className={buttonClass("outline", "sm")}>
              <Printer className="size-4" aria-hidden /> Cetak kartu
            </a>
          )}
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              loading={retire.isPending}
              onClick={async () => {
                const ok = await confirm({
                  title: `Tarik ${selected.size} voucher dari router?`,
                  message: `Voucher yang belum dipakai dihapus dari router, selebihnya dinonaktifkan. ${retireMode.mode === "dry_run" ? "Router disimulasikan: perintah hanya dicatat." : retireMode.mode === "unknown" ? "Mode router belum diketahui; worker memeriksa ulang saat perintah dikirim." : ""}`.trim(),
                  confirmLabel: "Tarik dari router",
                  destructive: true,
                  mode: confirmModeOf(retireMode),
                });
                if (ok) retire.mutate(undefined);
              }}
            >
              <Ban className="size-4" aria-hidden /> Tarik dari router
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Map())}>
            Batal pilih
          </Button>
        </StickyActionBar>
      )}

      {selling && (
        <SellDialog
          selectedIds={[...selected.keys()]}
          defaultBatchId={batchId}
          batches={batches}
          options={options}
          onClose={(done) => {
            setSelling(false);
            if (done) setSelected(new Map());
          }}
        />
      )}
    </div>
  );
}

type SellMode = "terpilih" | "kode" | "rentang";

function SellDialog({
  selectedIds,
  defaultBatchId,
  batches,
  options,
  onClose,
}: {
  selectedIds: string[];
  defaultBatchId: string;
  batches: QueryLike<VoucherBatch[]>;
  options: OptionsQuery;
  onClose: (done: boolean) => void;
}) {
  const meta = useQuery(hotspotMetaQuery);
  const [mode, setMode] = useState<SellMode>(selectedIds.length ? "terpilih" : "kode");
  const [codes, setCodes] = useState("");
  const [batchId, setBatchId] = useState(defaultBatchId);
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState("1");
  const [accountId, setAccountId] = useState("");
  const [reseller, setReseller] = useState("");
  const [notes, setNotes] = useState("");
  // Satu kunci per percobaan: klik ganda / kirim ulang tidak membuat dua penjualan
  const [key] = useState(newIdempotencyKey);

  const accounts = options.data?.cashAccounts ?? [];
  const account = accountId || accounts[0]?.id || "";
  const codeList = useMemo(() => codes.split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean), [codes]);
  const activeBatches = mapQuery(batches, (list) => list.filter((b) => b.status === "active"));

  const body = () => {
    const common = { cashAccountId: account, resellerStaffId: reseller || null, notes: notes || null };
    if (mode === "terpilih") return { ...common, voucherIds: selectedIds };
    if (mode === "kode") return { ...common, codes: codeList };
    return { ...common, batchId, from: Number(from), to: Number(to) };
  };
  const valid = Boolean(account) && (mode === "terpilih" ? selectedIds.length > 0 : mode === "kode" ? codeList.length > 0 : Boolean(batchId) && Number(from) >= 1 && Number(to) >= Number(from));

  const sell = useApiMutation({
    fn: () => api<{ total: number; voucherCount: number; replayed: boolean }>("/hotspot/sales", { method: "POST", body: body(), headers: { "Idempotency-Key": key } }),
    invalidate: [["hotspot"], ["finance"]],
    success: (r) => `${r.voucherCount} voucher terjual, total ${formatRupiah(r.total)}${r.replayed ? " (sudah tercatat sebelumnya)" : ""}`,
    onSuccess: () => onClose(true),
  });

  const commission = meta.data?.settings.resellerCommissionPercent ?? 0;
  return (
    <Dialog
      open
      wide
      onClose={() => onClose(false)}
      title="Jual voucher"
      description="Uang masuk dicatat ke buku kas (kategori Voucher hotspot). Router tidak diubah saat menjual."
      footer={
        <>
          <Button variant="outline" onClick={() => onClose(false)}>
            Batal
          </Button>
          <Button loading={sell.isPending} disabled={!valid} onClick={() => sell.mutate(undefined)}>
            Catat penjualan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Tabs
          value={mode}
          onChange={setMode}
          label="Cara memilih voucher"
          items={[
            ...(selectedIds.length ? [{ key: "terpilih" as const, label: `Terpilih (${selectedIds.length})` }] : []),
            { key: "kode", label: "Scan / ketik kode" },
            { key: "rentang", label: "Rentang nomor" },
          ]}
        />
        {mode === "terpilih" && <p className="text-sm text-ink-muted">{selectedIds.length} voucher yang dipilih di tabel akan dicatat terjual.</p>}
        {mode === "kode" && (
          <Field label="Kode voucher" hint="Satu atau beberapa kode, dipisah spasi atau baris baru.">
            {/* data-autofocus: fokus awal saat dialog dibuka di tab ini; autoFocus: saat pindah ke tab ini di dialog yang sudah terbuka */}
            {(id, describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={3} value={codes} onChange={(e) => setCodes(e.target.value)} placeholder="ABCD2345" autoFocus data-autofocus />}
          </Field>
        )}
        {mode === "rentang" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Batch" className="sm:col-span-3">
              {(id) => (
                <QuerySelect
                  id={id}
                  query={activeBatches}
                  placeholder="Pilih batch"
                  emptyLabel="Belum ada batch aktif"
                  value={batchId}
                  onChange={(e) => setBatchId(e.target.value)}
                  optionValue={(b) => b.id}
                  optionLabel={(b) => `${b.code} · ${b.profileName} (${b.count})`}
                />
              )}
            </Field>
            <Field label="Dari nomor">{(id) => <Input id={id} type="number" min={1} value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
            <Field label="Sampai nomor">{(id) => <Input id={id} type="number" min={1} value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Masuk ke akun kas">
            {(id) => (
              <QuerySelect
                id={id}
                query={mapQuery(options, (o) => o.cashAccounts)}
                placeholder="Pilih akun kas"
                emptyLabel="Belum ada akun kas aktif"
                value={account}
                onChange={(e) => setAccountId(e.target.value)}
                optionValue={(a) => a.id}
                optionLabel={(a) => a.name}
              />
            )}
          </Field>
          <Field label="Reseller (opsional)" hint={commission > 0 ? `Komisi ${commission}%` : "Komisi reseller belum diaktifkan (0%)"}>
            {(id, describedBy) => (
              <QuerySelect
                id={id}
                aria-describedby={describedBy}
                query={mapQuery(options, (o) => o.resellers)}
                placeholder="Tanpa reseller"
                emptyLabel="Tanpa reseller"
                value={reseller}
                onChange={(e) => setReseller(e.target.value)}
                optionValue={(r) => r.id}
                optionLabel={(r) => r.name}
              />
            )}
          </Field>
        </div>
        <Field label="Catatan (opsional)">{(id) => <Input id={id} value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Batch
// ---------------------------------------------------------------------------

function BatchTab({ canManage, canPrint, options }: { canManage: boolean; canPrint: boolean; options: OptionsQuery }) {
  const batches = useQuery(voucherBatchesQuery);
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {canManage && (
        <div className="flex justify-end">
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden /> Buat batch voucher
          </Button>
        </div>
      )}
      {batches.isPending ? (
        <LoadingState label="Memuat batch voucher…" rows={3} />
      ) : batches.isError ? (
        <ErrorBlock error={batches.error} onRetry={() => void batches.refetch()} />
      ) : batches.data.length === 0 ? (
        <EmptyState title="Belum ada batch">
          {canManage ? "Buat profil dan harga lebih dulu (tab Profil & harga), lalu buat batch voucher." : "Admin atau NOC membuat batch voucher lebih dulu."}
        </EmptyState>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" aria-label="Daftar batch voucher">
          {batches.data.map((b) => (
            <li key={b.id} className="min-w-0">
              {/* Satu kartu div per batch (spec 11 mencari div berisi kode batch dan tautan "Cetak") */}
              <Card className="h-full p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="font-mono text-base font-semibold text-ink">{b.code}</h2>
                    <p className="mt-0.5 text-sm text-ink-muted">
                      {b.profileName} · {formatNumber(b.count)} voucher · {formatDateTime(b.createdAt)}
                    </p>
                  </div>
                  <StatusTag meta={BATCH_STATUS_META[b.status]} />
                </div>
                <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={`Status voucher batch ${b.code}`}>
                  {VOUCHER_STATUSES.filter((s) => (b.statusCounts[s] ?? 0) > 0).map((s) => (
                    <li key={s}>
                      <StatusTag meta={VOUCHER_STATUS_META[s]} label={`${VOUCHER_STATUS_LABELS[s]}: ${formatNumber(b.statusCounts[s] ?? 0)}`} />
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setDetailId(b.id)}>
                    Detail & riwayat
                  </Button>
                  {canPrint && b.status === "active" && (
                    <>
                      <a href={`/voucher-hotspot/cetak?batchId=${b.id}`} target="_blank" rel="noreferrer" className={buttonClass("outline", "sm")}>
                        <Printer className="size-4" aria-hidden /> Cetak
                      </a>
                      <a href={`/api/hotspot/export.csv?batchId=${b.id}`} className={buttonClass("outline", "sm")}>
                        <Download className="size-4" aria-hidden /> CSV
                      </a>
                    </>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {creating && <BatchDialog options={options} onClose={() => setCreating(false)} />}
      {detailId && <BatchDetailDialog id={detailId} canManage={canManage} options={options} onClose={() => setDetailId(null)} />}
    </div>
  );
}

function BatchDialog({ options, onClose }: { options: OptionsQuery; onClose: () => void }) {
  const profiles = useQuery(hotspotProfilesQuery);
  const [profileId, setProfileId] = useState("");
  const [count, setCount] = useState("20");
  const [prefix, setPrefix] = useState("");
  const [length, setLength] = useState("8");
  const [notes, setNotes] = useState("");
  const activeProfiles = mapQuery(profiles, (list) => list.filter((p) => p.active));
  const active = activeProfiles.data ?? [];
  const profile = profileId || active[0]?.id || "";
  const chosen = active.find((p) => p.id === profile);
  const mode = chosen ? hotspotWriteMode(options.data?.routers, [chosen.routerId]) : ({ mode: "unknown", device: null } satisfies HotspotWriteMode);
  const create = useApiMutation({
    fn: () => api("/hotspot/batches", { method: "POST", body: { profileId: profile, count: Number(count), prefix, codeLength: Number(length), notes } }),
    invalidate: [["hotspot"]],
    success: mode.mode === "dry_run" ? "Batch dibuat; pengiriman ke router disimulasikan oleh worker" : "Batch dibuat; voucher dikirim ke router oleh worker",
    onSuccess: onClose,
  });
  const valid = Boolean(profile) && Number(count) >= 1 && Number(count) <= 500 && Number(length) >= 4 && Number(length) <= 12 && /^[A-Za-z0-9]{0,6}$/.test(prefix);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Buat batch voucher"
      description="Kode dibuat acak tanpa karakter yang mudah tertukar (0/O, 1/I/L). Voucher dicatat di ERP lalu dikirim ke router oleh worker."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          {/* Kata kerja "Buat" tetap: batch tercatat di ERP walau router disimulasikan (seperti isolir) */}
          <Button variant={writeActionVariant(mode.mode)} loading={create.isPending} disabled={!valid} onClick={() => create.mutate(undefined)}>
            {mode.mode === "live" ? "Buat batch (LIVE)" : "Buat batch"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <WriteModeLine mode={mode} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Profil & harga" className="sm:col-span-2">
            {(id) => (
              <QuerySelect
                id={id}
                query={activeProfiles}
                placeholder="Pilih profil"
                emptyLabel="Belum ada profil aktif"
                value={profile}
                onChange={(e) => setProfileId(e.target.value)}
                optionValue={(p) => p.id}
                optionLabel={(p) => `${p.name} · ${formatRupiah(p.price)} · ${p.uptimeLabel}`}
              />
            )}
          </Field>
          <Field label="Jumlah (maks. 500)">{(id) => <Input id={id} type="number" min={1} max={500} value={count} onChange={(e) => setCount(e.target.value)} />}</Field>
          <Field label="Panjang kode" hint="4 sampai 12 karakter">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="number" min={4} max={12} value={length} onChange={(e) => setLength(e.target.value)} />}
          </Field>
          <Field label="Awalan (opsional)" hint="Huruf atau angka, maks. 6, otomatis huruf besar">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={prefix} maxLength={6} onChange={(e) => setPrefix(e.target.value.toUpperCase())} />}
          </Field>
          <Field label="Catatan (opsional)">{(id) => <Input id={id} value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} />}</Field>
        </div>
        {activeProfiles.data && active.length === 0 && <DeviceNotice tone="warning">Belum ada profil aktif. Buat di tab Profil & harga.</DeviceNotice>}
      </div>
    </Dialog>
  );
}

function RunItem({ run }: { run: HotspotRun }) {
  const detail = typeof run.result?.detail === "string" ? run.result.detail : (run.error ?? "");
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{run.actionLabel}</span>
        <StatusTag map={DEVICE_RUN_STATUS} value={run.status} />
        <span className="text-xs text-ink-muted">
          {formatDateTime(run.createdAt)} · {run.actorLabel}
        </span>
      </div>
      {detail && <p className="mt-1 text-ink [overflow-wrap:anywhere]">{detail}</p>}
      {run.commands.length > 0 && (
        <details className="mt-1">
          <summary className="text-xs font-medium text-ink-soft pointer-coarse:py-3">Perintah ({run.commands.length})</summary>
          <div className="mt-1">
            <CommandBlock label={`Perintah ${run.actionLabel}`} commands={run.commands} maxHeight="max-h-40" />
          </div>
        </details>
      )}
    </li>
  );
}

/** Daftar riwayat aksi router dengan keadaan memuat, galat, dan kosong (R-27). */
function RunList({ runs, limit, emptyText }: { runs: QueryLike<HotspotRun[]>; limit?: number; emptyText: string }) {
  if (runs.isPending) return <LoadingState label="Memuat riwayat router…" className="py-4" />;
  if (runs.isError || !runs.data) return <ErrorState title="Riwayat router gagal dimuat" error={runs.error} onRetry={() => void runs.refetch()} />;
  if (runs.data.length === 0) return <p className="text-sm text-ink-muted">{emptyText}</p>;
  return <ul className="divide-y divide-outline">{(limit ? runs.data.slice(0, limit) : runs.data).map((r) => <RunItem key={r.id} run={r} />)}</ul>;
}

function BatchDetailDialog({ id, canManage, options, onClose }: { id: string; canManage: boolean; options: OptionsQuery; onClose: () => void }) {
  const batch = useQuery(voucherBatchQuery(id));
  const { confirm } = useConfirm();
  const b = batch.data;
  const mode: HotspotWriteMode = b ? hotspotWriteMode(options.data?.routers, [b.routerId]) : { mode: "unknown", device: null };
  const resync = useApiMutation({
    fn: () => api(`/hotspot/batches/${id}/sync`, { method: "POST" }),
    invalidate: [["hotspot"]],
    success: mode.mode === "dry_run" ? "Kirim ulang diantrekan (simulasi: perintah hanya dicatat)" : "Kirim ulang diantrekan ke router",
  });
  const cancel = useApiMutation({
    fn: () => api<{ retiring: number }>(`/hotspot/batches/${id}/cancel`, { method: "POST" }),
    invalidate: [["hotspot"]],
    success: (r) => `Batch dibatalkan; ${r.retiring} voucher belum terjual ditarik dari router`,
  });
  const runs = mapQuery(batch, (d) => d.runs);
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={b ? `Batch ${b.code}` : "Batch"}
      description={b ? `${b.profile.name} · ${formatRupiah(b.profile.price)} · router ${b.routerName}` : undefined}
      footer={
        canManage && b ? (
          <>
            <Button variant={writeActionVariant(mode.mode)} loading={resync.isPending} onClick={() => resync.mutate(undefined)}>
              <RefreshCw className="size-4" aria-hidden /> {writeActionLabel(mode.mode, "Kirim ulang yang belum di router", "Simulasikan kirim ulang")}
            </Button>
            {b.status === "active" && (
              <Button
                variant="danger"
                loading={cancel.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Batalkan batch ini?",
                    message: `Voucher yang belum terjual ditarik dari router; yang sudah terjual tetap berlaku.${mode.mode === "dry_run" ? " Router disimulasikan: penarikan hanya dicatat." : ""}`,
                    confirmLabel: "Batalkan batch",
                    destructive: true,
                    mode: confirmModeOf(mode),
                  });
                  if (ok) cancel.mutate(undefined);
                }}
              >
                Batalkan batch
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {batch.isPending ? (
        <LoadingState label="Memuat batch…" />
      ) : batch.isError || !b ? (
        <ErrorState title="Batch gagal dimuat" error={batch.error} onRetry={() => void batch.refetch()} />
      ) : (
        <div className="space-y-4">
          <WriteModeLine mode={mode} />
          <ul className="flex flex-wrap gap-1.5" aria-label="Jumlah voucher per status">
            {VOUCHER_STATUSES.filter((s) => (b.statusCounts[s] ?? 0) > 0).map((s) => (
              <li key={s}>
                <StatusTag meta={VOUCHER_STATUS_META[s]} label={`${VOUCHER_STATUS_LABELS[s]}: ${formatNumber(b.statusCounts[s] ?? 0)}`} />
              </li>
            ))}
          </ul>
          <section aria-labelledby="riwayat-batch">
            <h3 id="riwayat-batch" className="text-sm font-semibold text-ink">
              Riwayat pengiriman ke router
            </h3>
            <RunList runs={runs} emptyText="Belum ada pengiriman untuk batch ini." />
          </section>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------------

function ProfileTab({ options }: { options: OptionsQuery }) {
  const profiles = useQuery(hotspotProfilesQuery);
  const runs = useQuery(hotspotRunsQuery);
  const [editing, setEditing] = useState<HotspotProfile | "new" | null>(null);
  const refresh = useApiMutation({
    fn: (routerId: string) => api("/hotspot/usage/refresh", { method: "POST", body: { routerId } }),
    invalidate: [["hotspot"]],
    success: "Pembacaan pemakaian diminta",
  });
  const columns: Column<HotspotProfile>[] = [
    {
      key: "nama",
      header: "Nama",
      mobile: "title",
      cell: (p) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{p.name}</span>
          {!p.active && <StatusTag meta={{ label: "Nonaktif", family: "neutral" }} />}
        </span>
      ),
    },
    {
      key: "router",
      header: "Router / profil router",
      cell: (p) => (
        <span className="inline-flex flex-col">
          <span>
            {p.routerName} · <span className="font-mono">{p.mikrotikProfile}</span>
          </span>
          <span className="text-xs text-ink-muted">
            {p.sharedUsers} perangkat{p.rateLimit ? ` · ${p.rateLimit}` : ""}
          </span>
        </span>
      ),
    },
    { key: "batas", header: "Batas", cell: (p) => `${p.uptimeLabel} · ${p.quotaLabel}` },
    { key: "harga", header: "Harga", numeric: true, mobile: "title", cell: (p) => formatRupiah(p.price) },
    { key: "berlaku", header: "Berlaku", cell: (p) => (p.validityDays ? `${p.validityDays} hari` : "–") },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      headerClassName: "relative",
      className: "text-right",
      cell: (p) => (
        <Button size="sm" variant="ghost" aria-label={`Ubah profil ${p.name}`} onClick={() => setEditing(p)}>
          Ubah
        </Button>
      ),
    },
  ];
  const routers = options.data?.routers ?? [];
  return (
    <div className="space-y-8">
      <section aria-labelledby="judul-profil" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="judul-profil" className="text-base font-semibold text-ink">
              Profil & harga
            </h2>
            <p className="mt-1 text-sm text-ink-muted">Perubahan batas atau harga hanya berlaku untuk batch baru.</p>
          </div>
          <Button onClick={() => setEditing("new")}>
            <Plus className="size-4" aria-hidden /> Tambah profil
          </Button>
        </div>
        <DataTable
          label="Profil hotspot"
          columns={columns}
          rows={profiles.data}
          rowKey={(p) => p.id}
          loading={profiles.isPending}
          error={profiles.isError ? profiles.error : undefined}
          onRetry={() => void profiles.refetch()}
          empty={
            <EmptyState title="Belum ada profil">
              Profil menghubungkan harga jual dengan user-profile hotspot di router. User-profile (kecepatan, shared users) dibuat dulu di router; lihat panduan Voucher Hotspot.
            </EmptyState>
          }
        />
      </section>

      <section aria-labelledby="judul-aksi-router" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="judul-aksi-router" className="text-base font-semibold text-ink">
            Aksi router terakhir
          </h2>
          <div className="flex flex-wrap gap-2">
            {routers.map((r) => (
              <Button key={r.id} size="sm" variant="outline" loading={refresh.isPending && refresh.variables === r.id} onClick={() => refresh.mutate(r.id)}>
                <RefreshCw className="size-4" aria-hidden /> Baca pemakaian {r.name}
              </Button>
            ))}
          </div>
        </div>
        {options.isPending && <LoadingState label="Memuat daftar router…" className="py-2" />}
        {options.isError && <ErrorState title="Daftar router gagal dimuat" error={options.error} onRetry={() => void options.refetch()} />}
        {options.data && routers.length === 0 && <p className="text-sm text-ink-muted">Belum ada router aktif. Tambahkan di menu Router MikroTik.</p>}
        <RunList runs={runs} limit={8} emptyText="Belum ada aksi router untuk voucher." />
      </section>
      {editing && <ProfileDialog profile={editing === "new" ? null : editing} options={options} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ProfileDialog({ profile, options, onClose }: { profile: HotspotProfile | null; options: OptionsQuery; onClose: () => void }) {
  const meta = useQuery(hotspotMetaQuery);
  const [f, setF] = useState({
    routerId: profile?.routerId ?? "",
    name: profile?.name ?? "",
    mikrotikProfile: profile?.mikrotikProfile ?? "default",
    serverName: profile?.serverName ?? "",
    uptimeLimit: profile?.uptimeLimit ?? "",
    quotaMb: profile?.quotaBytes ? String(Math.round(profile.quotaBytes / 1024 / 1024)) : "",
    sharedUsers: String(profile?.sharedUsers ?? 1),
    rateLimit: profile?.rateLimit ?? "",
    price: String(profile?.price ?? 0),
    validityDays: profile?.validityDays ? String(profile.validityDays) : "",
    active: profile?.active ?? true,
    notes: profile?.notes ?? "",
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const routerId = f.routerId || meta.data?.settings.defaultRouterId || options.data?.routers[0]?.id || "";
  const save = useApiMutation({
    fn: () => {
      const body = {
        routerId,
        name: f.name,
        mikrotikProfile: f.mikrotikProfile,
        serverName: f.serverName || null,
        uptimeLimit: f.uptimeLimit || null,
        quotaBytes: f.quotaMb ? Math.round(Number(f.quotaMb) * 1024 * 1024) : null,
        sharedUsers: Number(f.sharedUsers),
        rateLimit: f.rateLimit || null,
        price: Number(f.price),
        validityDays: f.validityDays ? Number(f.validityDays) : null,
        active: f.active,
        notes: f.notes,
      };
      return profile ? api(`/hotspot/profiles/${profile.id}`, { method: "PATCH", body }) : api("/hotspot/profiles", { method: "POST", body });
    },
    invalidate: [["hotspot"]],
    success: "Profil disimpan",
    onSuccess: onClose,
  });
  const valid = Boolean(routerId && f.name.trim() && f.mikrotikProfile.trim()) && Number(f.price) >= 0 && /^\d+$/.test(f.price);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={profile ? `Ubah profil ${profile.name}` : "Tambah profil hotspot"}
      description="Perubahan batas atau harga hanya berlaku untuk batch baru; voucher yang sudah dibuat tidak berubah. Profil hanya disimpan di ERP; router tidak diubah."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nama (tampil di kartu)">{(id) => <Input id={id} value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Voucher 3 Jam" />}</Field>
        <Field label="Router">
          {(id) => (
            <QuerySelect
              id={id}
              query={mapQuery(options, (o) => o.routers)}
              placeholder="Pilih router"
              emptyLabel="Belum ada router aktif"
              value={routerId}
              disabled={Boolean(profile)}
              onChange={(e) => set("routerId", e.target.value)}
              optionValue={(r) => r.id}
              optionLabel={(r) => r.name}
            />
          )}
        </Field>
        <Field label="User-profile di router" hint="Sudah dibuat di router (ERP tidak membuat atau mengubah profil)">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={f.mikrotikProfile} onChange={(e) => set("mikrotikProfile", e.target.value)} />}
        </Field>
        <Field label="Server hotspot (opsional)" hint="Kosong = pengaturan hotspot atau “all”">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={f.serverName} onChange={(e) => set("serverName", e.target.value)} />}
        </Field>
        <Field label="Batas waktu pakai" hint="Format RouterOS: 30m, 3h, 1d. Kosong = tanpa batas">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={f.uptimeLimit} onChange={(e) => set("uptimeLimit", e.target.value)} placeholder="3h" />}
        </Field>
        <Field label="Kuota (MB)" hint="Kosong = tanpa kuota">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="number" min={0} value={f.quotaMb} onChange={(e) => set("quotaMb", e.target.value)} />}
        </Field>
        <Field label="Perangkat bersamaan (info)">{(id) => <Input id={id} type="number" min={1} max={100} value={f.sharedUsers} onChange={(e) => set("sharedUsers", e.target.value)} />}</Field>
        <Field label="Batas kecepatan (info)" hint="Diatur di profil router, mis. 2M/2M">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={f.rateLimit} onChange={(e) => set("rateLimit", e.target.value)} />}
        </Field>
        <Field label="Harga (Rp)">{(id) => <Input id={id} inputMode="numeric" value={f.price} onChange={(e) => set("price", e.target.value)} />}</Field>
        <Field label="Masa berlaku (hari)" hint="Sejak pertama dipakai; kosong = tanpa batas">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="number" min={1} value={f.validityDays} onChange={(e) => set("validityDays", e.target.value)} />}
        </Field>
        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />}
        </Field>
        <Checkbox label="Profil aktif (bisa dipakai untuk batch baru)" checked={f.active} onChange={(e) => set("active", e.target.checked)} />
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Penjualan
// ---------------------------------------------------------------------------

function SalesTab({ canManage }: { canManage: boolean }) {
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const report = useQuery(saleReportQuery(from, to));
  const sales = useQuery(hotspotSalesQuery(from, to));
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const voidSale = useApiMutation({
    fn: () => api(`/hotspot/sales/${voiding}/void`, { method: "POST", body: { reason } }),
    invalidate: [["hotspot"], ["finance"]],
    success: "Penjualan dibatalkan; baris kas dikoreksi",
    onSuccess: () => {
      setVoiding(null);
      setReason("");
    },
  });

  const columns: Column<HotspotSale>[] = [
    {
      key: "isi",
      header: "Penjualan",
      mobile: "title",
      cell: (s) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className={cn("font-medium text-ink", s.voidedAt && "line-through")}>
            {formatNumber(s.voucherCount)} voucher · {formatRupiah(s.total)}
          </span>
          {s.voidedAt && <StatusTag map={PAYMENT_STATUS} value="void" />}
        </span>
      ),
    },
    { key: "waktu", header: "Waktu", cell: (s) => formatDateTime(s.soldAt) },
    { key: "penjual", header: "Penjual", cell: (s) => s.soldByLabel },
    { key: "reseller", header: "Reseller", cell: (s) => s.resellerName ?? "–" },
    { key: "catatan", header: "Alasan batal", cell: (s) => s.voidReason ?? "–" },
    ...(canManage
      ? [
          {
            key: "aksi",
            header: <span className="sr-only">Aksi</span>,
            headerClassName: "relative",
            className: "text-right",
            cell: (s: HotspotSale) =>
              s.voidedAt ? null : (
                <Button size="sm" variant="outline" aria-label={`Batalkan penjualan ${formatDateTime(s.soldAt)}`} onClick={() => setVoiding(s.id)}>
                  Batalkan
                </Button>
              ),
          },
        ]
      : []),
  ];

  const r = report.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Dari">{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="Sampai">{(id) => <Input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
      </div>

      {report.isPending ? (
        <LoadingState label="Memuat ringkasan penjualan…" />
      ) : report.isError || !r ? (
        <ErrorBlock error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <section aria-label="Ringkasan penjualan" className="space-y-6">
          <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
            <KeyFigure label="Pendapatan" value={formatRupiah(r.totals.revenue)} sub={`${formatDate(r.from)} sampai ${formatDate(r.to)}`} />
            <StatRow>
              <Stat label="Voucher terjual" value={formatNumber(r.totals.vouchers)} />
              <Stat label="Transaksi" value={formatNumber(r.totals.sales)} />
              <Stat label="Komisi reseller" value={formatRupiah(r.totals.commission)} />
            </StatRow>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <Breakdown title="Per hari" rows={r.byDay.map((d) => [formatDate(d.day), d.vouchers, d.revenue])} />
            <Breakdown title="Per penjual" rows={r.bySeller.map((d) => [d.seller, d.vouchers, d.revenue])} />
            <Breakdown title="Per profil" rows={r.byProfile.map((d) => [d.profile, d.vouchers, d.revenue])} />
          </div>
        </section>
      )}

      <section aria-labelledby="judul-transaksi" className="space-y-3">
        <h2 id="judul-transaksi" className="text-base font-semibold text-ink">
          Transaksi
        </h2>
        <DataTable
          label="Transaksi penjualan voucher"
          columns={columns}
          rows={sales.data}
          rowKey={(s) => s.id}
          loading={sales.isPending}
          error={sales.isError ? sales.error : undefined}
          onRetry={() => void sales.refetch()}
          empty={<EmptyState title="Belum ada penjualan pada rentang ini" />}
        />
      </section>

      <Dialog
        open={voiding !== null}
        onClose={() => setVoiding(null)}
        title="Batalkan penjualan"
        description="Hanya bisa bila semua voucher belum dipakai. Baris kas dikoreksi dan voucher kembali bisa dijual. Router tidak diubah."
        footer={
          <>
            <Button variant="outline" onClick={() => setVoiding(null)}>
              Kembali
            </Button>
            <Button variant="danger" loading={voidSale.isPending} disabled={reason.trim().length < 3} onClick={() => voidSale.mutate(undefined)}>
              Batalkan penjualan
            </Button>
          </>
        }
      >
        <Field label="Alasan" hint="Minimal 3 karakter">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </Dialog>
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: (string | number)[][] }) {
  return (
    <Card className="p-4">
      {/* h2: setingkat "Transaksi", langsung di bawah h1 halaman (tanpa melompati tingkat) */}
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">Tidak ada penjualan.</p>
      ) : (
        <ul className="mt-2 divide-y divide-outline text-sm">
          {rows.map(([label, n, amount], i) => (
            <li key={i} className="flex justify-between gap-3 py-1.5">
              <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{label}</span>
              <span className="shrink-0 text-ink-muted tabular-nums">
                {n} · {formatRupiah(Number(amount))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
