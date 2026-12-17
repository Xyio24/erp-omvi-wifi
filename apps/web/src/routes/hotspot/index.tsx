/**
 * Voucher Hotspot: profil, batch, daftar voucher (jual / cetak / tarik), dan laporan penjualan.
 * Perubahan di router dikerjakan worker (dry-run sampai pemilik mengaktifkan live), jadi status "Siap jual"
 * baru muncul setelah voucher terbukti ada di router.
 */
import { formatRupiah, VOUCHER_STATUSES, VOUCHER_STATUS_LABELS, type VoucherStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Ban, Download, FileText, Plus, Printer, RefreshCw, ShoppingCart, Ticket, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Tabs,
  Textarea,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import {
  hotspotMetaQuery,
  hotspotOptionsQuery,
  hotspotProfilesQuery,
  hotspotRunsQuery,
  hotspotSalesQuery,
  newIdempotencyKey,
  RUN_STATUS_TONE,
  saleReportQuery,
  voucherBatchesQuery,
  voucherBatchQuery,
  vouchersQuery,
  VOUCHER_STATUS_TONE,
  type HotspotProfile,
  type HotspotRun,
  type VoucherBatch,
  type VoucherItem,
} from "../../lib/hotspot";
import { useApiMutation } from "../../lib/queries";
import { formatDate, formatDateTime, formatNumber } from "../../lib/utils";

type TabKey = "voucher" | "batch" | "profil" | "penjualan";

const PAGE_SIZE = 50;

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

export function HotspotPage() {
  const meta = useQuery(hotspotMetaQuery);
  const [tab, setTab] = useState<TabKey>("voucher");

  if (meta.isPending) return <Page><LoadingBlock /></Page>;
  if (meta.isError) return <Page><ErrorBlock error={meta.error} onRetry={() => void meta.refetch()} /></Page>;
  const perm = meta.data.permissions;

  return (
    <Page>
      <PageHeader
        title="Voucher Hotspot"
        description="Voucher WiFi tamu lewat hotspot MikroTik (VLAN hotspot). Voucher dikirim ke router oleh worker; selama mode dry-run belum ada yang benar-benar ditulis ke router."
      />
      {!meta.data.settings.allowSaleUnsynced && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Voucher hanya bisa dijual setelah terbukti ada di router (status “Siap jual”). Saat router masih dry-run, voucher tetap berstatus “Dibuat”.
        </div>
      )}
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { key: "voucher", label: "Voucher" },
          { key: "batch", label: "Batch" },
          ...(perm.manage ? [{ key: "profil" as const, label: "Profil & harga" }] : []),
          { key: "penjualan", label: "Penjualan" },
        ]}
      />
      {tab === "voucher" && <VoucherTab canSell={perm.sell} canPrint={perm.print} canManage={perm.manage} />}
      {tab === "batch" && <BatchTab canManage={perm.manage} canPrint={perm.print} />}
      {tab === "profil" && perm.manage && <ProfileTab />}
      {tab === "penjualan" && <SalesTab canManage={perm.manage} />}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Voucher
// ---------------------------------------------------------------------------

function VoucherTab({ canSell, canPrint, canManage }: { canSell: boolean; canPrint: boolean; canManage: boolean }) {
  const batches = useQuery(voucherBatchesQuery);
  const { confirm } = useConfirm();
  const [batchId, setBatchId] = useState("");
  const [status, setStatus] = useState<VoucherStatus | "">("");
  const [code, setCode] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selling, setSelling] = useState(false);

  const list = useQuery({ ...vouchersQuery({ batchId: batchId || undefined, status, code: code.trim().length >= 4 ? code.trim() : undefined, page, pageSize: PAGE_SIZE }), placeholderData: (p) => p });
  const items = list.data?.items ?? [];
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE_SIZE));

  const retire = useApiMutation({
    fn: () => api<{ requested: number; skipped: number }>("/hotspot/vouchers/retire", { method: "POST", body: { voucherIds: [...selected] } }),
    invalidate: [["hotspot"]],
    success: (r) => `${r.requested} voucher diminta ditarik dari router${r.skipped ? ` (${r.skipped} dilewati)` : ""}`,
    onSuccess: () => setSelected(new Set()),
  });

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allOnPage = items.length > 0 && items.every((i) => selected.has(i.id));
  const printHref = selected.size ? `/voucher-hotspot/cetak?ids=${[...selected].join(",")}` : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="grid gap-3 sm:grid-cols-4">
          <Field label="Batch">
            {(id) => (
              <Select id={id} value={batchId} onChange={(e) => { setBatchId(e.target.value); setPage(1); }}>
                <option value="">Semua batch</option>
                {(batches.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.profileName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Status">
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
          <Field label="Cari kode lengkap" hint="Ketik/scan kode utuh (min. 4 karakter)">
            {(id) => <Input id={id} value={code} onChange={(e) => { setCode(e.target.value); setPage(1); }} placeholder="ABCD2345" autoComplete="off" />}
          </Field>
          <div className="flex flex-wrap items-end gap-2">
            {canSell && (
              <Button onClick={() => setSelling(true)}>
                <ShoppingCart className="size-4" /> Jual voucher
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-4 py-2 text-sm">
          <span className="font-medium text-brand-900">{selected.size} dipilih</span>
          {canSell && (
            <Button size="sm" onClick={() => setSelling(true)}>
              <ShoppingCart className="size-3.5" /> Jual
            </Button>
          )}
          {canPrint && printHref && (
            <a href={printHref} target="_blank" rel="noreferrer" className={buttonClass("outline", "sm")}>
              <Printer className="size-3.5" /> Cetak kartu
            </a>
          )}
          {canManage && (
            <Button size="sm" variant="outline" loading={retire.isPending} onClick={async () => {
              const ok = await confirm({
                title: `Tarik ${selected.size} voucher dari router?`,
                message: "Voucher yang belum dipakai dihapus dari router, selebihnya dinonaktifkan.",
                confirmLabel: "Tarik dari router",
                destructive: true,
              });
              if (ok) retire.mutate(undefined);
            }}>
              <Ban className="size-3.5" /> Tarik dari router
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Batal pilih
          </Button>
        </div>
      )}

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={<Ticket className="size-8" />} title="Belum ada voucher">
          Buat batch voucher lewat tab Batch (admin/NOC).
        </EmptyState>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-8 px-3 py-2">
                    <input type="checkbox" aria-label="Pilih semua di halaman" className="size-4 accent-brand-700" checked={allOnPage} onChange={() => setSelected((s) => { const n = new Set(s); items.forEach((i) => (allOnPage ? n.delete(i.id) : n.add(i.id))); return n; })} />
                  </th>
                  <th className="px-3 py-2">No</th>
                  <th className="px-3 py-2">Kode</th>
                  <th className="px-3 py-2">Batch / profil</th>
                  <th className="px-3 py-2 text-right">Harga</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Terjual</th>
                  <th className="px-3 py-2">Pemakaian</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2">
                      <input type="checkbox" aria-label={`Pilih voucher ${v.seq}`} className="size-4 accent-brand-700" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                    </td>
                    <td className="px-3 py-2 tabular-nums">{v.seq}</td>
                    <td className="px-3 py-2 font-mono">{v.codeMasked}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-800">{v.batchCode}</div>
                      <div className="text-xs text-slate-500">{v.profileName}</div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(v.price)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={VOUCHER_STATUS_TONE[v.status]}>{VOUCHER_STATUS_LABELS[v.status]}</Badge>
                      {v.retireRequestedAt && v.status !== "disabled" && <Badge tone="amber" className="ml-1">Menunggu ditarik</Badge>}
                      {v.syncError && <p className="mt-0.5 max-w-xs truncate text-xs text-red-600" title={v.syncError}>{v.syncError}</p>}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{v.soldAt ? formatDateTime(v.soldAt) : "–"}</td>
                    <td className="px-3 py-2 text-slate-600">{usageLabel(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2 text-sm text-slate-600">
            <span>{formatNumber(list.data?.total ?? 0)} voucher</span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Sebelumnya
              </Button>
              <span>
                {page} / {pages}
              </span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Berikutnya
              </Button>
            </div>
          </div>
        </Card>
      )}

      {selling && <SellDialog selectedIds={[...selected]} defaultBatchId={batchId} onClose={(done) => { setSelling(false); if (done) setSelected(new Set()); }} />}
    </div>
  );
}

type SellMode = "terpilih" | "kode" | "rentang";

function SellDialog({ selectedIds, defaultBatchId, onClose }: { selectedIds: string[]; defaultBatchId: string; onClose: (done: boolean) => void }) {
  const options = useQuery(hotspotOptionsQuery);
  const batches = useQuery(voucherBatchesQuery);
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

  return (
    <Dialog
      open
      wide
      onClose={() => onClose(false)}
      title="Jual voucher"
      description="Uang masuk dicatat ke buku kas (kategori Voucher hotspot)."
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
          items={[
            ...(selectedIds.length ? [{ key: "terpilih" as const, label: `Terpilih (${selectedIds.length})` }] : []),
            { key: "kode", label: "Scan / ketik kode" },
            { key: "rentang", label: "Rentang nomor" },
          ]}
        />
        {mode === "kode" && (
          <Field label="Kode voucher" hint="Satu atau beberapa kode, dipisah spasi/baris baru.">
            {(id) => <Textarea id={id} rows={3} value={codes} onChange={(e) => setCodes(e.target.value)} placeholder="ABCD2345" autoFocus />}
          </Field>
        )}
        {mode === "rentang" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Batch" className="sm:col-span-3">
              {(id) => (
                <Select id={id} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                  <option value="">Pilih batch…</option>
                  {(batches.data ?? []).filter((b: VoucherBatch) => b.status === "active").map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} · {b.profileName} ({b.count})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Dari nomor">{(id) => <Input id={id} type="number" min={1} value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
            <Field label="Sampai nomor">{(id) => <Input id={id} type="number" min={1} value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Masuk ke akun kas">
            {(id) => (
              <Select id={id} value={account} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Reseller (opsional)" hint={meta.data && meta.data.settings.resellerCommissionPercent > 0 ? `Komisi ${meta.data.settings.resellerCommissionPercent}%` : "Komisi reseller belum diaktifkan (0%)"}>
            {(id) => (
              <Select id={id} value={reseller} onChange={(e) => setReseller(e.target.value)}>
                <option value="">Tanpa reseller</option>
                {(options.data?.resellers ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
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

function BatchTab({ canManage, canPrint }: { canManage: boolean; canPrint: boolean }) {
  const batches = useQuery(voucherBatchesQuery);
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {canManage && (
        <div className="flex justify-end">
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Buat batch voucher
          </Button>
        </div>
      )}
      {batches.isPending ? (
        <LoadingBlock />
      ) : batches.isError ? (
        <ErrorBlock error={batches.error} onRetry={() => void batches.refetch()} />
      ) : batches.data.length === 0 ? (
        <EmptyState icon={<Ticket className="size-8" />} title="Belum ada batch">
          Buat profil dan harga lebih dulu (tab Profil & harga), lalu buat batch voucher.
        </EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {batches.data.map((b) => (
            <Card key={b.id}>
              <CardHeader>
                <div>
                  <CardTitle>{b.code}</CardTitle>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {b.profileName} · {b.count} voucher · {formatDateTime(b.createdAt)}
                  </p>
                </div>
                <Badge tone={b.status === "active" ? "green" : "slate"}>{b.status === "active" ? "Aktif" : "Dibatalkan"}</Badge>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {VOUCHER_STATUSES.filter((s) => (b.statusCounts[s] ?? 0) > 0).map((s) => (
                    <Badge key={s} tone={VOUCHER_STATUS_TONE[s]}>
                      {VOUCHER_STATUS_LABELS[s]}: {b.statusCounts[s]}
                    </Badge>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setDetailId(b.id)}>
                    <FileText className="size-3.5" /> Detail & riwayat
                  </Button>
                  {canPrint && b.status === "active" && (
                    <>
                      <a href={`/voucher-hotspot/cetak?batchId=${b.id}`} target="_blank" rel="noreferrer" className={buttonClass("outline", "sm")}>
                        <Printer className="size-3.5" /> Cetak
                      </a>
                      <a href={`/api/hotspot/export.csv?batchId=${b.id}`} className={buttonClass("outline", "sm")}>
                        <Download className="size-3.5" /> CSV
                      </a>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {creating && <BatchDialog onClose={() => setCreating(false)} />}
      {detailId && <BatchDetailDialog id={detailId} canManage={canManage} onClose={() => setDetailId(null)} />}
    </div>
  );
}

function BatchDialog({ onClose }: { onClose: () => void }) {
  const profiles = useQuery(hotspotProfilesQuery);
  const [profileId, setProfileId] = useState("");
  const [count, setCount] = useState("20");
  const [prefix, setPrefix] = useState("");
  const [length, setLength] = useState("8");
  const [notes, setNotes] = useState("");
  const active = (profiles.data ?? []).filter((p) => p.active);
  const profile = profileId || active[0]?.id || "";
  const create = useApiMutation({
    fn: () => api("/hotspot/batches", { method: "POST", body: { profileId: profile, count: Number(count), prefix, codeLength: Number(length), notes } }),
    invalidate: [["hotspot"]],
    success: "Batch dibuat; voucher dikirim ke router oleh worker",
    onSuccess: onClose,
  });
  const valid = Boolean(profile) && Number(count) >= 1 && Number(count) <= 500 && Number(length) >= 4 && Number(length) <= 12 && /^[A-Za-z0-9]{0,6}$/.test(prefix);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Buat batch voucher"
      description="Kode dibuat acak tanpa karakter yang mudah tertukar (0/O, 1/I/L)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={create.isPending} disabled={!valid} onClick={() => create.mutate(undefined)}>
            Buat
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Profil & harga" className="sm:col-span-2">
          {(id) => (
            <Select id={id} value={profile} onChange={(e) => setProfileId(e.target.value)}>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {formatRupiah(p.price)} · {p.uptimeLabel}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Jumlah (maks. 500)">{(id) => <Input id={id} type="number" min={1} max={500} value={count} onChange={(e) => setCount(e.target.value)} />}</Field>
        <Field label="Panjang kode">{(id) => <Input id={id} type="number" min={4} max={12} value={length} onChange={(e) => setLength(e.target.value)} />}</Field>
        <Field label="Awalan (opsional)" hint="Huruf besar/angka, maks. 6">{(id) => <Input id={id} value={prefix} maxLength={6} onChange={(e) => setPrefix(e.target.value.toUpperCase())} />}</Field>
        <Field label="Catatan (opsional)">{(id) => <Input id={id} value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
      {active.length === 0 && <p className="mt-3 text-sm text-amber-700">Belum ada profil aktif. Buat di tab Profil & harga.</p>}
    </Dialog>
  );
}

function RunRow({ run }: { run: HotspotRun }) {
  const detail = typeof run.result?.detail === "string" ? run.result.detail : (run.error ?? "");
  return (
    <li className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-800">{run.actionLabel}</span>
        <Badge tone={RUN_STATUS_TONE[run.status]}>{{ queued: "Menunggu", running: "Berjalan", ok: "Berhasil", partial: "Sebagian", failed: "Gagal", skipped: "Dilewati", dry_run: "Simulasi (dry-run)" }[run.status]}</Badge>
        <span className="text-xs text-slate-500">{formatDateTime(run.createdAt)} · {run.actorLabel}</span>
      </div>
      {detail && <p className="mt-1 text-slate-600">{detail}</p>}
      {run.commands.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-slate-500">Perintah ({run.commands.length})</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs">{run.commands.join("\n")}</pre>
        </details>
      )}
    </li>
  );
}

function BatchDetailDialog({ id, canManage, onClose }: { id: string; canManage: boolean; onClose: () => void }) {
  const batch = useQuery(voucherBatchQuery(id));
  const { confirm } = useConfirm();
  const resync = useApiMutation({
    fn: () => api(`/hotspot/batches/${id}/sync`, { method: "POST" }),
    invalidate: [["hotspot"]],
    success: "Permintaan dikirim ke antrean router",
  });
  const cancel = useApiMutation({
    fn: () => api<{ retiring: number }>(`/hotspot/batches/${id}/cancel`, { method: "POST" }),
    invalidate: [["hotspot"]],
    success: (r) => `Batch dibatalkan; ${r.retiring} voucher belum terjual ditarik dari router`,
  });
  const b = batch.data;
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
            <Button variant="outline" loading={resync.isPending} onClick={() => resync.mutate(undefined)}>
              <RefreshCw className="size-4" /> Kirim ulang yang belum di router
            </Button>
            {b.status === "active" && (
              <Button variant="danger" loading={cancel.isPending} onClick={async () => {
                const ok = await confirm({
                  title: "Batalkan batch ini?",
                  message: "Voucher yang belum terjual ditarik dari router; yang sudah terjual tetap berlaku.",
                  confirmLabel: "Batalkan batch",
                  destructive: true,
                });
                if (ok) cancel.mutate(undefined);
              }}>
                <Undo2 className="size-4" /> Batalkan batch
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {batch.isPending ? (
        <LoadingBlock />
      ) : batch.isError ? (
        <ErrorBlock error={batch.error} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {VOUCHER_STATUSES.filter((s) => (b!.statusCounts[s] ?? 0) > 0).map((s) => (
              <Badge key={s} tone={VOUCHER_STATUS_TONE[s]}>
                {VOUCHER_STATUS_LABELS[s]}: {b!.statusCounts[s]}
              </Badge>
            ))}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">Riwayat pengiriman ke router</h3>
            {b!.runs.length === 0 ? <p className="text-sm text-slate-500">Belum ada.</p> : <ul className="space-y-2">{b!.runs.map((r) => <RunRow key={r.id} run={r} />)}</ul>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------------

function ProfileTab() {
  const profiles = useQuery(hotspotProfilesQuery);
  const runs = useQuery(hotspotRunsQuery);
  const [editing, setEditing] = useState<HotspotProfile | "new" | null>(null);
  const options = useQuery(hotspotOptionsQuery);
  const refresh = useApiMutation({
    fn: (routerId: string) => api("/hotspot/usage/refresh", { method: "POST", body: { routerId } }),
    invalidate: [["hotspot"]],
    success: "Pembacaan pemakaian diminta",
  });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {(options.data?.routers ?? []).map((r) => (
            <Button key={r.id} size="sm" variant="outline" loading={refresh.isPending} onClick={() => refresh.mutate(r.id)}>
              <RefreshCw className="size-3.5" /> Baca pemakaian {r.name}
            </Button>
          ))}
        </div>
        <Button onClick={() => setEditing("new")}>
          <Plus className="size-4" /> Tambah profil
        </Button>
      </div>
      {profiles.isPending ? (
        <LoadingBlock />
      ) : profiles.isError ? (
        <ErrorBlock error={profiles.error} onRetry={() => void profiles.refetch()} />
      ) : profiles.data.length === 0 ? (
        <EmptyState title="Belum ada profil">
          Profil menghubungkan harga jual dengan user-profile hotspot di router. User-profile (kecepatan, shared users) dibuat dulu di router; lihat docs/hotspot-voucher.md.
        </EmptyState>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Nama</th>
                  <th className="px-3 py-2">Router / profil router</th>
                  <th className="px-3 py-2">Batas</th>
                  <th className="px-3 py-2 text-right">Harga</th>
                  <th className="px-3 py-2">Berlaku</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {profiles.data.map((p) => (
                  <tr key={p.id} className={p.active ? "" : "text-slate-400"}>
                    <td className="px-3 py-2 font-medium">{p.name}{!p.active && <Badge className="ml-2">Nonaktif</Badge>}</td>
                    <td className="px-3 py-2">
                      {p.routerName} · <span className="font-mono">{p.mikrotikProfile}</span>
                      <div className="text-xs text-slate-500">{p.sharedUsers} perangkat{p.rateLimit ? ` · ${p.rateLimit}` : ""}</div>
                    </td>
                    <td className="px-3 py-2">{p.uptimeLabel} · {p.quotaLabel}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(p.price)}</td>
                    <td className="px-3 py-2">{p.validityDays ? `${p.validityDays} hari` : "–"}</td>
                    <td className="px-3 py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                        Ubah
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-800">Aksi router terakhir</h3>
        {runs.data && runs.data.length > 0 ? <ul className="space-y-2">{runs.data.slice(0, 8).map((r) => <RunRow key={r.id} run={r} />)}</ul> : <p className="text-sm text-slate-500">Belum ada.</p>}
      </div>
      {editing && <ProfileDialog profile={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ProfileDialog({ profile, onClose }: { profile: HotspotProfile | null; onClose: () => void }) {
  const options = useQuery(hotspotOptionsQuery);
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
      description="Perubahan batas/harga hanya berlaku untuk batch baru; voucher yang sudah dibuat tidak berubah."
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
            <Select id={id} value={routerId} disabled={Boolean(profile)} onChange={(e) => set("routerId", e.target.value)}>
              {(options.data?.routers ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="User-profile di router" hint="Sudah dibuat di router (ERP tidak membuat/mengubah profil)">
          {(id) => <Input id={id} value={f.mikrotikProfile} onChange={(e) => set("mikrotikProfile", e.target.value)} />}
        </Field>
        <Field label="Server hotspot (opsional)" hint="Kosong = pengaturan hotspot / “all”">
          {(id) => <Input id={id} value={f.serverName} onChange={(e) => set("serverName", e.target.value)} />}
        </Field>
        <Field label="Batas waktu pakai" hint="Format RouterOS: 30m, 3h, 1d. Kosong = tanpa batas">
          {(id) => <Input id={id} value={f.uptimeLimit} onChange={(e) => set("uptimeLimit", e.target.value)} placeholder="3h" />}
        </Field>
        <Field label="Kuota (MB)" hint="Kosong = tanpa kuota">
          {(id) => <Input id={id} type="number" min={0} value={f.quotaMb} onChange={(e) => set("quotaMb", e.target.value)} />}
        </Field>
        <Field label="Perangkat bersamaan (info)">{(id) => <Input id={id} type="number" min={1} max={100} value={f.sharedUsers} onChange={(e) => set("sharedUsers", e.target.value)} />}</Field>
        <Field label="Batas kecepatan (info)" hint="Diatur di profil router, mis. 2M/2M">
          {(id) => <Input id={id} value={f.rateLimit} onChange={(e) => set("rateLimit", e.target.value)} />}
        </Field>
        <Field label="Harga (Rp)">{(id) => <Input id={id} inputMode="numeric" value={f.price} onChange={(e) => set("price", e.target.value)} />}</Field>
        <Field label="Masa berlaku (hari)" hint="Sejak pertama dipakai; kosong = tanpa batas">
          {(id) => <Input id={id} type="number" min={1} value={f.validityDays} onChange={(e) => set("validityDays", e.target.value)} />}
        </Field>
        <Field label="Catatan" className="sm:col-span-2">{(id) => <Textarea id={id} rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />}</Field>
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
    onSuccess: () => { setVoiding(null); setReason(""); },
  });
  const r = report.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="grid gap-3 sm:grid-cols-4">
          <Field label="Dari">{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="Sampai">{(id) => <Input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
        </CardContent>
      </Card>
      {report.isPending ? (
        <LoadingBlock />
      ) : report.isError ? (
        <ErrorBlock error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Pendapatan" value={formatRupiah(r!.totals.revenue)} />
            <Stat label="Voucher terjual" value={formatNumber(r!.totals.vouchers)} />
            <Stat label="Transaksi" value={formatNumber(r!.totals.sales)} />
            <Stat label="Komisi reseller" value={formatRupiah(r!.totals.commission)} />
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <Breakdown title="Per hari" rows={r!.byDay.map((d) => [formatDate(d.day), d.vouchers, d.revenue])} />
            <Breakdown title="Per penjual" rows={r!.bySeller.map((d) => [d.seller, d.vouchers, d.revenue])} />
            <Breakdown title="Per profil" rows={r!.byProfile.map((d) => [d.profile, d.vouchers, d.revenue])} />
          </div>
        </>
      )}
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Transaksi</CardTitle>
        </CardHeader>
        {sales.isPending ? (
          <LoadingBlock />
        ) : !sales.data || sales.data.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-slate-500">Belum ada penjualan pada rentang ini.</div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {sales.data.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <div className="min-w-[12rem] flex-1">
                  <div className="font-medium text-slate-800">
                    {s.voucherCount} voucher · {formatRupiah(s.total)}
                    {s.voidedAt && <Badge tone="red" className="ml-2">Dibatalkan</Badge>}
                  </div>
                  <div className="text-xs text-slate-500">
                    {formatDateTime(s.soldAt)} · {s.soldByLabel}
                    {s.resellerName ? ` · reseller ${s.resellerName}` : ""}
                    {s.voidReason ? ` · ${s.voidReason}` : ""}
                  </div>
                </div>
                {canManage && !s.voidedAt && (
                  <Button size="sm" variant="outline" onClick={() => setVoiding(s.id)}>
                    Batalkan
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog
        open={voiding !== null}
        onClose={() => setVoiding(null)}
        title="Batalkan penjualan"
        description="Hanya bisa bila semua voucher belum dipakai. Baris kas dikoreksi dan voucher kembali bisa dijual."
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
        <Field label="Alasan">{(id) => <Input id={id} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}</Field>
      </Dialog>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent>
        <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
        <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{value}</p>
      </CardContent>
    </Card>
  );
}

function Breakdown({ title, rows }: { title: string; rows: (string | number)[][] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {rows.length === 0 ? (
          <p className="text-slate-500">Tidak ada data.</p>
        ) : (
          rows.map(([label, n, amount], i) => (
            <div key={i} className="flex justify-between gap-2">
              <span className="truncate text-slate-700">{label}</span>
              <span className="shrink-0 tabular-nums text-slate-600">
                {n} · {formatRupiah(Number(amount))}
              </span>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

