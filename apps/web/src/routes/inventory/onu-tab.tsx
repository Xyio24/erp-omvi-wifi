/**
 * Tab Aset ONT: cari per SN / kode aset, filter status & model, daftar (satuan & tempel massal),
 * detail dengan QC, ubah status, pasang ke layanan, dan "Lihat kredensial" (dengan konfirmasi, diaudit).
 * Baris tabel adalah tautan sungguhan (?onu=<id>): bisa dibuka dengan papan ketik, di tab baru, dan ditutup
 * dengan tombol Kembali peramban.
 */
import { GPON_SN_HINT, ONU_STATUS_LABELS, ONU_STATUSES, parseGponSn, type OnuStatus } from "@omvi/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ClipboardList, Eye, EyeOff, KeyRound, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  FilterBar,
  FilteredEmptyState,
  FactList,
  Input,
  LoadingState,
  QuerySelect,
  Select,
  Spinner,
  STRETCHED_LINK,
  StatusGlyph,
  Textarea,
  type Column,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api, errorMessage } from "../../lib/api";
import {
  INVENTORY_KEYS,
  onuDeviceQuery,
  onuDevicesQuery,
  ontModelsQuery,
  subscriptionOptionsQuery,
  type BulkPreview,
  type OnuDevice,
  type OnuDeviceDetail,
  type OnuFilters,
} from "../../lib/inventory";
import { CUSTOMER_KEYS, useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { cn, formatDate, formatDateTime } from "../../lib/utils";
import { detailRowLinkSelector } from "./model";
import { CELL_LINK, DANGER_GHOST, HistoryList, OnuStatusBadge, StaffSelect, TablePagination, todayLocal, useInventoryPermissions } from "./shared";

const PAGE_SIZE = 25;
const ONU_KEYS = [...INVENTORY_KEYS, ...CUSTOMER_KEYS];

const COLUMNS: Column<OnuDevice>[] = [
  {
    key: "code",
    header: "Kode aset",
    mobile: "title",
    cell: (d) => (
      <Link
        to="/inventory"
        search={{ tab: "aset", onu: d.id }}
        className={cn("font-mono font-semibold text-primary-ink underline-offset-2 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center", STRETCHED_LINK)}
      >
        {d.assetCode}
      </Link>
    ),
  },
  { key: "sn", header: "GPON SN", mobile: "meta", cell: (d) => <span className="font-mono">{d.gponSn}</span> },
  { key: "model", header: "Model", mobile: "meta", cell: (d) => d.modelName },
  { key: "status", header: "Status", mobile: "title", cell: (d) => <OnuStatusBadge status={d.status} /> },
  {
    key: "customer",
    header: "Pelanggan",
    mobile: "meta",
    cell: (d) =>
      d.customerId ? (
        // relative z-10: tautan pelanggan berada di atas tautan baris yang direntangkan; inline-block supaya
        // kotaknya utuh saat teks terbungkus dua baris (tanpa celah tempat tautan baris ikut tertekan)
        <Link to="/customers/$customerId" params={{ customerId: d.customerId }} className={cn(CELL_LINK, "relative z-10 inline-block")}>
          <span className="font-mono text-xs">{d.customerCode}</span>&nbsp;{d.customerName}
        </Link>
      ) : (
        "–"
      ),
  },
  {
    key: "qc",
    header: "QC",
    mobile: "meta",
    cell: (d) => (d.qcAt ? <span className="text-xs">{`${d.qcLabel ?? "QC"} · ${d.qcStaffName ?? "–"}`}</span> : <span className="text-xs text-ink-muted">belum QC</span>),
  },
];

export function OnuTab({ openId }: { openId?: string }) {
  const perms = useInventoryPermissions();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q.trim(), 300);
  const [filters, setFilters] = useState<OnuFilters>({});
  const [page, setPage] = useState(1);
  const list = useQuery(onuDevicesQuery({ ...filters, q: debouncedQ || undefined, page, pageSize: PAGE_SIZE }));
  const models = useQuery(ontModelsQuery);
  // Kit Dialog mengembalikan fokus ke pembuka saat dialog ditutup atau dilepas
  const [dialog, setDialog] = useState<"register" | "bulk" | null>(null);
  const closeDialog = () => setDialog(null);
  const set = (patch: Partial<OnuFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const open = (id: string) => void navigate({ to: "/inventory", search: { tab: "aset", onu: id } });
  const closeDetail = () => void navigate({ to: "/inventory", search: { tab: "aset" }, replace: true });
  const activeCount = [debouncedQ, filters.status, filters.modelId].filter(Boolean).length;
  const clear = () => {
    setQ("");
    set({ status: undefined, modelId: undefined });
  };
  const counts = list.data?.statusCounts;

  return (
    <>
      {perms.canManage && (
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog("bulk")}>
            <ClipboardList className="size-4" aria-hidden /> Tempel daftar SN
          </Button>
          <Button onClick={() => setDialog("register")}>
            <Plus className="size-4" aria-hidden /> Daftarkan ONT
          </Button>
        </div>
      )}
      <FilterBar
        search={{
          label: "Cari ONT",
          value: q,
          onChange: (v) => {
            setQ(v);
            setPage(1);
          },
          placeholder: "Cari SN, kode aset, ID pelanggan…",
        }}
        chips={ONU_STATUSES.map((s) => ({
          key: s,
          label: counts ? `${ONU_STATUS_LABELS[s]} (${counts[s]})` : ONU_STATUS_LABELS[s],
          pressed: filters.status === s,
          onToggle: () => set({ status: filters.status === s ? undefined : s }),
        }))}
        filters={
          <Field label="Model ONT" className="w-full sm:w-56">
            {(id) => (
              <QuerySelect
                id={id}
                query={models}
                placeholder="Semua model"
                emptyLabel="Belum ada model ONT"
                optionValue={(m) => m.id}
                optionLabel={(m) => m.name}
                value={filters.modelId ?? ""}
                onChange={(e) => set({ modelId: e.target.value || undefined })}
              />
            )}
          </Field>
        }
        activeCount={activeCount}
        resultCount={list.data ? `${list.data.total} ONT` : undefined}
        onClear={clear}
      />

      <DataTable
        label="Daftar aset ONT"
        columns={COLUMNS}
        rows={list.data?.items}
        rowKey={(d) => d.id}
        loading={list.isPending}
        error={list.error ?? undefined}
        onRetry={() => void list.refetch()}
        interactiveRows
        isSelected={(d) => d.id === openId}
        empty={
          activeCount > 0 ? (
            <FilteredEmptyState onClearFilter={clear} />
          ) : (
            <EmptyState title="Belum ada aset ONT">
              {perms.canManage ? "Tambahkan model ONT dulu, lalu daftarkan ONT per SN (kode aset dibuat otomatis)." : "Admin belum mendaftarkan ONT."}
            </EmptyState>
          )
        }
        pagination={list.data && <TablePagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
      />

      {dialog === "register" && (
        <RegisterDialog
          onClose={closeDialog}
          onCreated={(id) => {
            closeDialog();
            open(id);
          }}
        />
      )}
      {dialog === "bulk" && <BulkDialog onClose={closeDialog} />}
      {openId && <OnuDetailDialog key={openId} id={openId} onClose={closeDetail} />}
    </>
  );
}

function ModelSelect({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  const models = useQuery(ontModelsQuery);
  return (
    <QuerySelect
      id={id}
      query={models}
      placeholder="Pilih model ONT"
      emptyLabel="Belum ada model ONT, tambahkan di tab Model ONT"
      optionValue={(m) => m.id}
      optionLabel={(m) => `${m.name} (${m.prefix}-…)`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Serial number GPON tetap huruf besar (dicocokkan dengan label perangkat dan OLT). */
const SN_INPUT = "font-mono uppercase";

function RegisterDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [form, setForm] = useState({ modelId: "", gponSn: "", superadminUser: "", superadminPassword: "", receivedAt: todayLocal(), notes: "" });
  const sn = form.gponSn.trim() ? parseGponSn(form.gponSn) : null;
  const save = useApiMutation({
    fn: () => api<OnuDeviceDetail>("/inventory/onu-devices", { method: "POST", body: { ...form, gponSn: sn } }),
    invalidate: ONU_KEYS,
    success: (d) => `ONT terdaftar dengan kode ${d.assetCode}`,
    onSuccess: (d) => onCreated(d.id),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Daftarkan ONT"
      description="Kode aset (PREFIX-NNN) dibuat otomatis dari model ONT."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.modelId || !sn} onClick={() => save.mutate(undefined)}>
            Daftarkan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model ONT" className="sm:col-span-2">
          {(id) => <ModelSelect id={id} value={form.modelId} onChange={(modelId) => setForm({ ...form, modelId })} />}
        </Field>
        <Field label="GPON SN" className="sm:col-span-2" error={form.gponSn.trim() && !sn ? GPON_SN_HINT : undefined} hint={sn && sn !== form.gponSn ? `Disimpan sebagai ${sn}` : undefined}>
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} className={SN_INPUT} value={form.gponSn} onChange={(e) => setForm({ ...form, gponSn: e.target.value })} placeholder="ZTEG00000001" />}
        </Field>
        <Field label="Username superadmin (opsional)">
          {(id) => <Input id={id} autoComplete="off" value={form.superadminUser} onChange={(e) => setForm({ ...form, superadminUser: e.target.value })} />}
        </Field>
        <Field label="Password superadmin (opsional)" hint="Disimpan terenkripsi">
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} type="password" autoComplete="new-password" value={form.superadminPassword} onChange={(e) => setForm({ ...form, superadminPassword: e.target.value })} />
          )}
        </Field>
        <Field label="Tanggal diterima">
          {(id) => <Input id={id} type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} />}
        </Field>
        <Field label="Catatan (opsional)" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}
        </Field>
      </div>
    </Dialog>
  );
}

function BulkDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ modelId: "", text: "", superadminUser: "", superadminPassword: "", receivedAt: todayLocal() });
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    try {
      setPreview(await api<BulkPreview>("/inventory/onu-devices/bulk", { method: "POST", body: { ...form, preview: true } }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setChecking(false);
    }
  }
  const save = useApiMutation({
    fn: () => api<{ created: { assetCode: string }[] }>("/inventory/onu-devices/bulk", { method: "POST", body: form }),
    invalidate: ONU_KEYS,
    success: (r) => `${r.created.length} ONT terdaftar (${r.created[0]?.assetCode ?? ""} sampai ${r.created.at(-1)?.assetCode ?? ""})`,
    onSuccess: onClose,
  });
  const update = (patch: Partial<typeof form>) => {
    setForm({ ...form, ...patch });
    setPreview(null);
  };
  const ready = preview && !preview.errors.length && preview.rows.length > 0;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Daftarkan ONT massal"
      description="Tempel satu SN per baris. Kolom opsional: username dan password superadmin (dipisah tab dari spreadsheet atau titik koma)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="outline" loading={checking} disabled={!form.modelId || !form.text.trim()} onClick={() => void check()}>
            Cek daftar
          </Button>
          <Button loading={save.isPending} disabled={!ready} onClick={() => save.mutate(undefined)}>
            {preview?.rows.length ? `Daftarkan ${preview.rows.length} ONT` : "Daftarkan"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model ONT">{(id) => <ModelSelect id={id} value={form.modelId} onChange={(modelId) => update({ modelId })} />}</Field>
        <Field label="Tanggal diterima">{(id) => <Input id={id} type="date" value={form.receivedAt} onChange={(e) => update({ receivedAt: e.target.value })} />}</Field>
        <Field label="Daftar SN" className="sm:col-span-2">
          {(id) => (
            <Textarea
              id={id}
              rows={8}
              className="font-mono text-sm"
              value={form.text}
              onChange={(e) => update({ text: e.target.value })}
              placeholder={"ZTEG00000001\nZTEG00000002;superadmin;password"}
            />
          )}
        </Field>
        <Field label="Username superadmin bawaan (opsional)" hint="Untuk baris tanpa kredensial">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} autoComplete="off" value={form.superadminUser} onChange={(e) => update({ superadminUser: e.target.value })} />}
        </Field>
        <Field label="Password superadmin bawaan (opsional)">
          {(id) => <Input id={id} type="password" autoComplete="new-password" value={form.superadminPassword} onChange={(e) => update({ superadminPassword: e.target.value })} />}
        </Field>
      </div>
      {preview && (
        <div className="mt-4 space-y-2 text-sm" role="status">
          <p className="font-medium text-ink">
            {preview.rows.length} SN terbaca{preview.errors.length ? `, ${preview.errors.length} masalah` : ", siap didaftarkan"}
          </p>
          {preview.errors.length > 0 && (
            <ul className="space-y-1 rounded-control bg-danger-tint px-4 py-3 text-sm text-ink">
              {preview.errors.map((e, i) => (
                <li key={i} className="flex items-start gap-2">
                  <StatusGlyph shape="square" className="mt-1.5 text-danger-strong" />
                  {e.line ? `Baris ${e.line}: ${e.message}` : e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}

type DetailAction = "qc" | "status" | "edit" | "reveal" | null;

function OnuDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const perms = useInventoryPermissions();
  const detail = useQuery(onuDeviceQuery(id));
  const [action, setAction] = useState<DetailAction>(null);
  const closeAction = () => setAction(null);
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/onu-devices/${id}`, { method: "DELETE" }),
    invalidate: ONU_KEYS,
    // Detail ini masih terpasang sampai dialog tertutup: menyegarkannya hanya menghasilkan 404
    skipRefetch: [onuDeviceQuery(id).queryKey],
    success: "ONT dihapus",
    onSuccess: onClose,
  });

  const d = detail.data;
  const canDelete = Boolean(d && perms.canManage && d.status === "stock" && !d.issuedAt);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      // Detail yang dibuka langsung dari URL tidak punya pembuka: fokus ke tautan baris ONT ini
      returnFocus={() => document.querySelector<HTMLElement>(detailRowLinkSelector("onu", id))}
      title={d ? `${d.assetCode} · ${d.modelName}` : "Detail ONT"}
      description={d ? <span className="font-mono">{d.gponSn}</span> : undefined}
      footer={
        canDelete ? (
          <Button
            variant="ghost"
            className={DANGER_GHOST}
            loading={remove.isPending}
            onClick={async () => {
              if (await confirm({ title: `Hapus ${d!.assetCode}?`, message: "Hanya untuk salah input.", confirmLabel: "Hapus perangkat", destructive: true })) remove.mutate(undefined);
            }}
          >
            <Trash2 className="size-4" aria-hidden /> Hapus (salah input)
          </Button>
        ) : undefined
      }
    >
      {detail.isPending ? (
        <LoadingState label="Memuat detail ONT…" rows={4} />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <OnuStatusBadge status={d!.status} />
            <div className="flex-1" />
            {perms.canManage && (
              <>
                <Button size="sm" variant="outline" onClick={() => setAction("status")} disabled={!d!.allowedTransitions.length}>
                  Ubah status
                </Button>
                <Button size="sm" variant="outline" onClick={() => setAction("qc")} disabled={d!.status === "lost"}>
                  <ShieldCheck className="size-4" aria-hidden /> QC
                </Button>
                <Button size="sm" variant="outline" onClick={() => setAction("edit")}>
                  Ubah data
                </Button>
              </>
            )}
            {perms.canRevealOnu && d!.hasSuperadminCredentials && (
              <Button size="sm" variant="outline" onClick={() => setAction("reveal")}>
                <KeyRound className="size-4" aria-hidden /> Lihat kredensial
              </Button>
            )}
          </div>

          <FactList
            facts={[
              { label: "Kode aset", value: d!.assetCode, mono: true },
              { label: "GPON SN", value: d!.gponSn, mono: true },
              { label: "Model", value: d!.modelName },
              { label: "Diterima", value: formatDate(d!.receivedAt) },
              { label: "Dipasang", value: formatDate(d!.issuedAt) },
              {
                label: "Layanan",
                value: d!.subscription ? (
                  <Link to="/customers/$customerId" params={{ customerId: d!.subscription.customerId }} className={CELL_LINK}>
                    <span className="font-mono">{d!.subscription.customerCode}</span>&nbsp;{d!.subscription.customerName} · {d!.subscription.pppoeUsername}
                  </Link>
                ) : null,
              },
              { label: "Kredensial superadmin", value: d!.hasSuperadminCredentials ? "Tersimpan terenkripsi" : "Tidak ada" },
              {
                label: "QC terakhir",
                value: d!.qcAt ? `${formatDateTime(d!.qcAt)} · ${d!.qcStaffName ?? "–"}${d!.qcLabel ? ` · ${d!.qcLabel}` : ""}${d!.qcNote ? ` · ${d!.qcNote}` : ""}` : "Belum QC",
              },
              { label: "Catatan", value: d!.notes },
            ]}
          />

          <section aria-labelledby="riwayat-onu" className="space-y-3">
            <h3 id="riwayat-onu" className="text-sm font-semibold text-ink">
              Riwayat
            </h3>
            <HistoryList entries={d!.history} />
          </section>
        </div>
      )}
      {d && action === "qc" && <QcDialog device={d} onClose={closeAction} />}
      {d && action === "status" && <StatusDialog device={d} onClose={closeAction} />}
      {d && action === "edit" && <EditOnuDialog device={d} onClose={closeAction} />}
      {d && action === "reveal" && <RevealDialog device={d} onClose={closeAction} />}
    </Dialog>
  );
}

function QcDialog({ device, onClose }: { device: OnuDeviceDetail; onClose: () => void }) {
  const [form, setForm] = useState({ staffId: "", label: "OK", note: "" });
  const save = useApiMutation({
    fn: () => api(`/inventory/onu-devices/${device.id}/qc`, { method: "POST", body: form }),
    invalidate: INVENTORY_KEYS,
    success: "Hasil QC disimpan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`QC ${device.assetCode}`}
      description={device.status === "returned" ? "Setelah QC, ONT tarikan bisa dikembalikan ke stok." : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.staffId} onClick={() => save.mutate(undefined)}>
            Simpan QC
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Pegawai QC">{(id) => <StaffSelect id={id} value={form.staffId} onChange={(staffId) => setForm({ ...form, staffId })} />}</Field>
        <Field label="Hasil" hint="Mis. OK, Reset pabrik, Ganti adaptor">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />}
        </Field>
        <Field label="Catatan (opsional)">{(id) => <Textarea id={id} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function SubscriptionOptions({ q, value, onSelect }: { q: string; value: string; onSelect: (id: string) => void }) {
  const options = useQuery(subscriptionOptionsQuery(q));
  if (options.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 px-1 py-2 text-sm text-ink-muted">
        <Spinner decorative className="size-4" /> Memuat layanan…
      </p>
    );
  }
  if (options.isError) return <ErrorBlock error={options.error} onRetry={() => void options.refetch()} />;
  if (!options.data.length) return <p className="px-1 py-2 text-sm text-ink-muted">Tidak ada layanan aktif yang cocok.</p>;
  return (
    <ul aria-label="Layanan yang bisa dipasang" className="max-h-56 divide-y divide-outline overflow-y-auto rounded-control border border-outline bg-surface text-sm">
      {options.data.map((o) => {
        const selected = value === o.id;
        return (
          <li key={o.id}>
            <button
              type="button"
              aria-pressed={selected}
              className={cn(
                "group block min-h-11 w-full px-3 py-2 text-left text-ink hover:bg-surface-raised active:bg-surface-sunken",
                selected && "bg-primary-subtle font-semibold hover:bg-primary-subtle",
              )}
              onClick={() => onSelect(o.id)}
            >
              <span className="font-mono text-xs">{o.customerCode}</span> {o.customerName}
              <span className={cn("block text-xs font-normal", selected ? "text-ink-soft" : "text-ink-muted group-active:text-ink-soft")}>
                {o.pppoeUsername}
                {o.packageName ? ` · ${o.packageName}` : ""}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function StatusDialog({ device, onClose }: { device: OnuDeviceDetail; onClose: () => void }) {
  const [status, setStatus] = useState<OnuStatus | "">(device.allowedTransitions[0] ?? "");
  const [note, setNote] = useState("");
  const [qcStaffId, setQcStaffId] = useState("");
  const [subQ, setSubQ] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  const debouncedSubQ = useDebounced(subQ.trim(), 300);
  const needsQc = device.status === "returned" && status === "stock" && !device.qcStaffId;

  const save = useApiMutation({
    fn: () =>
      api(`/inventory/onu-devices/${device.id}/status`, {
        method: "POST",
        body: {
          status,
          note,
          subscriptionId: status === "installed" ? subscriptionId : null,
          qc: needsQc && qcStaffId ? { staffId: qcStaffId, label: "OK" } : null,
        },
      }),
    invalidate: ONU_KEYS,
    success: "Status ONT diubah",
    onSuccess: onClose,
  });
  const valid = status && (status !== "installed" || subscriptionId) && (!needsQc || qcStaffId);

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Ubah status ${device.assetCode}`}
      description={`Sekarang: ${ONU_STATUS_LABELS[device.status]}`}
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
      <div className="grid gap-4">
        <Field label="Status baru">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as OnuStatus)}>
              {device.allowedTransitions.map((s) => (
                <option key={s} value={s}>
                  {ONU_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {status === "installed" && (
          <Field label="Pasang di layanan" hint="Hanya layanan aktif yang belum memakai ONT">
            {(id, describedBy) => (
              <div className="space-y-2">
                <Input id={id} aria-describedby={describedBy} value={subQ} onChange={(e) => setSubQ(e.target.value)} placeholder="Cari ID atau nama pelanggan, atau PPPoE" />
                <SubscriptionOptions q={debouncedSubQ} value={subscriptionId} onSelect={setSubscriptionId} />
              </div>
            )}
          </Field>
        )}
        {device.status === "installed" && status !== "installed" && (
          <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
            <StatusGlyph shape="triangle" className="mt-1 text-warning-ink" />
            ONT akan dilepas dari layanan pelanggan. ONT tarikan perlu QC sebelum kembali ke stok.
          </p>
        )}
        {needsQc && (
          <Field label="Pegawai QC" hint="ONT tarikan wajib QC sebelum kembali ke stok">
            {(id) => <StaffSelect id={id} value={qcStaffId} onChange={setQcStaffId} />}
          </Field>
        )}
        <Field label="Catatan (opsional)">{(id) => <Textarea id={id} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

function EditOnuDialog({ device, onClose }: { device: OnuDeviceDetail; onClose: () => void }) {
  const [form, setForm] = useState({ gponSn: device.gponSn, receivedAt: device.receivedAt ?? "", notes: device.notes ?? "" });
  const [creds, setCreds] = useState({ change: false, superadminUser: "", superadminPassword: "" });
  const sn = parseGponSn(form.gponSn);
  const save = useApiMutation({
    fn: () =>
      api(`/inventory/onu-devices/${device.id}`, {
        method: "PATCH",
        body: {
          ...(sn && sn !== device.gponSn ? { gponSn: sn } : {}),
          receivedAt: form.receivedAt || null,
          notes: form.notes,
          ...(creds.change ? { superadminUser: creds.superadminUser, superadminPassword: creds.superadminPassword } : {}),
        },
      }),
    invalidate: ONU_KEYS,
    success: "Data ONT disimpan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Ubah ${device.assetCode}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!sn} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="GPON SN" error={!sn ? GPON_SN_HINT : undefined}>
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} className={SN_INPUT} value={form.gponSn} onChange={(e) => setForm({ ...form, gponSn: e.target.value })} />}
        </Field>
        <Field label="Tanggal diterima">{(id) => <Input id={id} type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} />}</Field>
        <Field label="Catatan (opsional)">{(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
        <Checkbox
          label={`Ganti kredensial superadmin${device.hasSuperadminCredentials ? " (kosongkan untuk menghapus)" : ""}`}
          checked={creds.change}
          onChange={(e) => setCreds({ ...creds, change: e.target.checked })}
        />
        {creds.change && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Username">{(id) => <Input id={id} autoComplete="off" value={creds.superadminUser} onChange={(e) => setCreds({ ...creds, superadminUser: e.target.value })} />}</Field>
            <Field label="Password">
              {(id) => <Input id={id} type="password" autoComplete="new-password" value={creds.superadminPassword} onChange={(e) => setCreds({ ...creds, superadminPassword: e.target.value })} />}
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Konfirmasi dulu; kredensial hanya diambil saat dikonfirmasi dan tidak disimpan di cache query. */
function RevealDialog({ device, onClose }: { device: OnuDeviceDetail; onClose: () => void }) {
  const [creds, setCreds] = useState<{ superadminUser: string | null; superadminPassword: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const qc = useQueryClient();

  async function reveal() {
    setLoading(true);
    try {
      setCreds(await api(`/inventory/onu-devices/${device.id}/credentials/reveal`, { method: "POST" }));
      // Setiap pembukaan tercatat di Riwayat detail di belakang dialog ini: segarkan detailnya (kredensial tetap tidak di-cache)
      void qc.invalidateQueries({ queryKey: onuDeviceQuery(device.id).queryKey });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Kredensial superadmin ${device.assetCode}`}
      footer={
        creds ? (
          <Button onClick={onClose}>Tutup</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Batal
            </Button>
            <Button loading={loading} onClick={() => void reveal()}>
              <Eye className="size-4" aria-hidden /> Tampilkan kredensial
            </Button>
          </>
        )
      }
    >
      {creds ? (
        <FactList
          facts={[
            { label: "Username", value: creds.superadminUser, mono: true },
            {
              label: "Password",
              mono: true,
              value: creds.superadminPassword ? (
                <span className="inline-flex items-center gap-1">
                  {showPassword ? creds.superadminPassword : "••••••••"}
                  <Button size="icon" variant="ghost" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"} aria-pressed={showPassword}>
                    {showPassword ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                  </Button>
                </span>
              ) : null,
            },
          ]}
        />
      ) : (
        <p className="text-sm text-ink">Kredensial superadmin ONT bersifat rahasia. Setiap pembukaan dicatat di riwayat (siapa dan kapan). Lanjutkan?</p>
      )}
    </Dialog>
  );
}
