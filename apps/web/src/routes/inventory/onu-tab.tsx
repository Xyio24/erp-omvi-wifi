/**
 * Tab Aset ONT: cari per SN / kode aset, filter status & model, daftar (satuan & tempel massal),
 * detail dengan QC, ubah status, pasang ke layanan, dan "Lihat kredensial" (dengan konfirmasi, diaudit).
 */
import { GPON_SN_HINT, ONU_STATUS_LABELS, ONU_STATUSES, parseGponSn, type OnuStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardList, Eye, EyeOff, KeyRound, Plus, Router, Search, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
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
import { InfoRow } from "../customers/shared";
import { HistoryList, OnuStatusBadge, Pagination, StaffSelect, todayLocal, useInventoryPermissions } from "./shared";

const PAGE_SIZE = 25;
const ONU_KEYS = [...INVENTORY_KEYS, ...CUSTOMER_KEYS];

export function OnuTab() {
  const perms = useInventoryPermissions();
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q.trim(), 300);
  const [filters, setFilters] = useState<OnuFilters>({});
  const [page, setPage] = useState(1);
  const list = useQuery(onuDevicesQuery({ ...filters, q: debouncedQ || undefined, page, pageSize: PAGE_SIZE }));
  const models = useQuery(ontModelsQuery);
  const [dialog, setDialog] = useState<{ kind: "register" } | { kind: "bulk" } | { kind: "detail"; id: string } | null>(null);
  const close = () => setDialog(null);
  const set = (patch: Partial<OnuFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  return (
    <>
      {list.data && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant={!filters.status ? "primary" : "outline"} onClick={() => set({ status: undefined })}>
            Semua
          </Button>
          {ONU_STATUSES.map((s) => (
            <Button key={s} size="sm" variant={filters.status === s ? "primary" : "outline"} onClick={() => set({ status: s })}>
              {ONU_STATUS_LABELS[s]} <span className="tabular-nums opacity-70">{list.data.statusCounts[s]}</span>
            </Button>
          ))}
        </div>
      )}
      <Card className="mb-4 flex flex-wrap items-center gap-2 p-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Cari SN, kode aset, ID pelanggan…"
            className="pl-8"
            aria-label="Cari ONT"
          />
        </div>
        <Select className="w-full sm:w-56" aria-label="Model ONT" value={filters.modelId ?? ""} onChange={(e) => set({ modelId: e.target.value || undefined })}>
          <option value="">Semua model</option>
          {(models.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <div className="flex-1" />
        {perms.canManage && (
          <>
            <Button variant="outline" onClick={() => setDialog({ kind: "bulk" })}>
              <ClipboardList className="size-4" /> Tempel daftar SN
            </Button>
            <Button onClick={() => setDialog({ kind: "register" })}>
              <Plus className="size-4" /> Daftarkan ONT
            </Button>
          </>
        )}
      </Card>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<Router className="size-8" />} title={debouncedQ || filters.status || filters.modelId ? "Tidak ada ONT yang cocok" : "Belum ada aset ONT"}>
          {perms.canManage && !debouncedQ && "Tambahkan model ONT dulu, lalu daftarkan ONT per SN (kode aset dibuat otomatis)."}
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Kode aset</th>
                <th className="px-4 py-2.5">GPON SN</th>
                <th className="px-4 py-2.5">Model</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Pelanggan</th>
                <th className="px-4 py-2.5">QC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((d) => (
                <OnuRow key={d.id} device={d} onOpen={() => setDialog({ kind: "detail", id: d.id })} />
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />
        </Card>
      )}

      {dialog?.kind === "register" && <RegisterDialog onClose={close} onCreated={(id) => setDialog({ kind: "detail", id })} />}
      {dialog?.kind === "bulk" && <BulkDialog onClose={close} />}
      {dialog?.kind === "detail" && <OnuDetailDialog id={dialog.id} onClose={close} />}
    </>
  );
}

function OnuRow({ device: d, onOpen }: { device: OnuDevice; onOpen: () => void }) {
  return (
    <tr className="cursor-pointer hover:bg-slate-50" onClick={onOpen}>
      <td className="px-4 py-2.5 font-mono font-semibold text-brand-700">{d.assetCode}</td>
      <td className="px-4 py-2.5 font-mono">{d.gponSn}</td>
      <td className="px-4 py-2.5 text-slate-600">{d.modelName}</td>
      <td className="px-4 py-2.5">
        <OnuStatusBadge status={d.status} />
      </td>
      <td className="px-4 py-2.5">
        {d.customerId ? (
          <Link
            to="/customers/$customerId"
            params={{ customerId: d.customerId }}
            className="text-brand-700 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="font-mono text-xs">{d.customerCode}</span> {d.customerName}
          </Link>
        ) : (
          <span className="text-slate-400">–</span>
        )}
      </td>
      <td className="px-4 py-2.5 text-xs text-slate-600">{d.qcAt ? `${d.qcLabel ?? "QC"} · ${d.qcStaffName ?? "–"}` : <span className="text-slate-400">belum</span>}</td>
    </tr>
  );
}

function ModelSelect({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  const models = useQuery(ontModelsQuery);
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">– Pilih model ONT –</option>
      {(models.data ?? []).map((m) => (
        <option key={m.id} value={m.id}>
          {m.name} ({m.prefix}-…)
        </option>
      ))}
    </Select>
  );
}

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
          {(id) => <Input id={id} className="font-mono uppercase" value={form.gponSn} onChange={(e) => setForm({ ...form, gponSn: e.target.value })} placeholder="ZTEG00000001" />}
        </Field>
        <Field label="Username superadmin">
          {(id) => <Input id={id} autoComplete="off" value={form.superadminUser} onChange={(e) => setForm({ ...form, superadminUser: e.target.value })} />}
        </Field>
        <Field label="Password superadmin" hint="Disimpan terenkripsi">
          {(id) => (
            <Input id={id} type="password" autoComplete="new-password" value={form.superadminPassword} onChange={(e) => setForm({ ...form, superadminPassword: e.target.value })} />
          )}
        </Field>
        <Field label="Tanggal diterima">
          {(id) => <Input id={id} type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} />}
        </Field>
        <Field label="Catatan" className="sm:col-span-2">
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
    success: (r) => `${r.created.length} ONT terdaftar (${r.created[0]?.assetCode ?? ""} – ${r.created.at(-1)?.assetCode ?? ""})`,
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
      description="Tempel satu SN per baris. Kolom opsional: username & password superadmin (dipisah tab dari spreadsheet atau titik koma)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="outline" loading={checking} disabled={!form.modelId || !form.text.trim()} onClick={() => void check()}>
            Cek daftar
          </Button>
          <Button loading={save.isPending} disabled={!ready} onClick={() => save.mutate(undefined)}>
            Daftarkan {preview?.rows.length ? `${preview.rows.length} ONT` : ""}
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
              className="font-mono text-xs"
              value={form.text}
              onChange={(e) => update({ text: e.target.value })}
              placeholder={"ZTEG00000001\nZTEG00000002;superadmin;password"}
            />
          )}
        </Field>
        <Field label="Username superadmin bawaan" hint="Untuk baris tanpa kredensial">
          {(id) => <Input id={id} autoComplete="off" value={form.superadminUser} onChange={(e) => update({ superadminUser: e.target.value })} />}
        </Field>
        <Field label="Password superadmin bawaan">
          {(id) => <Input id={id} type="password" autoComplete="new-password" value={form.superadminPassword} onChange={(e) => update({ superadminPassword: e.target.value })} />}
        </Field>
      </div>
      {preview && (
        <div className="mt-4 space-y-2 text-sm">
          <p className="font-medium text-slate-800">
            {preview.rows.length} SN terbaca{preview.errors.length ? `, ${preview.errors.length} masalah` : " · siap didaftarkan"}
          </p>
          {preview.errors.length > 0 && (
            <ul className="space-y-1 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              {preview.errors.map((e, i) => (
                <li key={i}>{e.line ? `Baris ${e.line}: ${e.message}` : e.message}</li>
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
  const { confirm } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/onu-devices/${id}`, { method: "DELETE" }),
    invalidate: ONU_KEYS,
    success: "ONT dihapus",
    onSuccess: onClose,
  });

  const d = detail.data;
  return (
    <Dialog open wide onClose={onClose} title={d ? `${d.assetCode} · ${d.modelName}` : "Detail ONT"} description={d ? <span className="font-mono">{d.gponSn}</span> : undefined}>
      {detail.isPending ? (
        <LoadingBlock />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <OnuStatusBadge status={d!.status} />
            {d!.hasSuperadminCredentials ? <Badge tone="brand">Kredensial tersimpan</Badge> : <Badge tone="slate">Tanpa kredensial</Badge>}
            <div className="flex-1" />
            {perms.canManage && (
              <>
                <Button size="sm" variant="outline" onClick={() => setAction("status")} disabled={!d!.allowedTransitions.length}>
                  Ubah status
                </Button>
                <Button size="sm" variant="outline" onClick={() => setAction("qc")} disabled={d!.status === "lost"}>
                  <ShieldCheck className="size-4" /> QC
                </Button>
                <Button size="sm" variant="outline" onClick={() => setAction("edit")}>
                  Ubah data
                </Button>
              </>
            )}
            {perms.canRevealOnu && d!.hasSuperadminCredentials && (
              <Button size="sm" variant="outline" onClick={() => setAction("reveal")}>
                <KeyRound className="size-4" /> Lihat kredensial
              </Button>
            )}
          </div>

          <dl className="divide-y divide-slate-100">
            <InfoRow label="Kode aset" mono>
              {d!.assetCode}
            </InfoRow>
            <InfoRow label="GPON SN" mono>
              {d!.gponSn}
            </InfoRow>
            <InfoRow label="Model">{d!.modelName}</InfoRow>
            <InfoRow label="Diterima">{formatDate(d!.receivedAt)}</InfoRow>
            <InfoRow label="Dipasang">{formatDate(d!.issuedAt)}</InfoRow>
            <InfoRow label="Layanan">
              {d!.subscription ? (
                <Link to="/customers/$customerId" params={{ customerId: d!.subscription.customerId }} className="text-brand-700 hover:underline">
                  <span className="font-mono">{d!.subscription.customerCode}</span> {d!.subscription.customerName} · {d!.subscription.pppoeUsername}
                </Link>
              ) : (
                "–"
              )}
            </InfoRow>
            <InfoRow label="QC terakhir">
              {d!.qcAt ? `${formatDateTime(d!.qcAt)} · ${d!.qcStaffName ?? "–"}${d!.qcLabel ? ` · ${d!.qcLabel}` : ""}${d!.qcNote ? ` · ${d!.qcNote}` : ""}` : "Belum QC"}
            </InfoRow>
            <InfoRow label="Catatan">{d!.notes}</InfoRow>
          </dl>

          <Card>
            <CardHeader>
              <CardTitle>Riwayat</CardTitle>
            </CardHeader>
            <CardContent>
              <HistoryList entries={d!.history} />
            </CardContent>
          </Card>

          {perms.canManage && d!.status === "stock" && !d!.issuedAt && (
            <Button
              variant="ghost"
              className="text-red-600"
              loading={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: `Hapus ${d!.assetCode}?`, message: "Hanya untuk salah input.", confirmLabel: "Hapus perangkat", destructive: true })) remove.mutate(undefined);
              }}
            >
              <Trash2 className="size-4" /> Hapus (salah input)
            </Button>
          )}
        </div>
      )}
      {d && action === "qc" && <QcDialog device={d} onClose={() => setAction(null)} />}
      {d && action === "status" && <StatusDialog device={d} onClose={() => setAction(null)} />}
      {d && action === "edit" && <EditOnuDialog device={d} onClose={() => setAction(null)} />}
      {d && action === "reveal" && <RevealDialog device={d} onClose={() => setAction(null)} />}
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
          {(id) => <Input id={id} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />}
        </Field>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function StatusDialog({ device, onClose }: { device: OnuDeviceDetail; onClose: () => void }) {
  const [status, setStatus] = useState<OnuStatus | "">(device.allowedTransitions[0] ?? "");
  const [note, setNote] = useState("");
  const [qcStaffId, setQcStaffId] = useState("");
  const [subQ, setSubQ] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  const debouncedSubQ = useDebounced(subQ.trim(), 300);
  const options = useQuery({ ...subscriptionOptionsQuery(debouncedSubQ), enabled: status === "installed" });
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
            {(id) => (
              <div className="space-y-1">
                <Input id={id} value={subQ} onChange={(e) => setSubQ(e.target.value)} placeholder="Cari ID / nama pelanggan / PPPoE" />
                <ul className="max-h-48 overflow-y-auto rounded-md border border-slate-200 text-sm">
                  {(options.data ?? []).length === 0 ? (
                    <li className="px-3 py-2 text-slate-400">{options.isPending ? "Memuat…" : "Tidak ada layanan cocok"}</li>
                  ) : (
                    options.data!.map((o) => (
                      <li key={o.id}>
                        <button
                          type="button"
                          className={cn("w-full px-3 py-1.5 text-left hover:bg-slate-50", subscriptionId === o.id && "bg-brand-50")}
                          onClick={() => setSubscriptionId(o.id)}
                        >
                          <span className="font-mono text-xs text-brand-700">{o.customerCode}</span> {o.customerName}
                          <span className="block text-xs text-slate-500">
                            {o.pppoeUsername}
                            {o.packageName ? ` · ${o.packageName}` : ""}
                          </span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            )}
          </Field>
        )}
        {device.status === "installed" && status !== "installed" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">ONT akan dilepas dari layanan pelanggan. ONT tarikan perlu QC sebelum kembali ke stok.</p>
        )}
        {needsQc && (
          <Field label="Pegawai QC" hint="ONT tarikan wajib QC sebelum kembali ke stok">
            {(id) => <StaffSelect id={id} value={qcStaffId} onChange={setQcStaffId} />}
          </Field>
        )}
        <Field label="Catatan">{(id) => <Textarea id={id} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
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
          {(id) => <Input id={id} className="font-mono uppercase" value={form.gponSn} onChange={(e) => setForm({ ...form, gponSn: e.target.value })} />}
        </Field>
        <Field label="Tanggal diterima">{(id) => <Input id={id} type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} />}</Field>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="size-4 accent-brand-700" checked={creds.change} onChange={(e) => setCreds({ ...creds, change: e.target.checked })} />
          Ganti kredensial superadmin {device.hasSuperadminCredentials ? "(kosongkan untuk menghapus)" : ""}
        </label>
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

  async function reveal() {
    setLoading(true);
    try {
      setCreds(await api(`/inventory/onu-devices/${device.id}/credentials/reveal`, { method: "POST" }));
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
              <Eye className="size-4" /> Ya, tampilkan
            </Button>
          </>
        )
      }
    >
      {creds ? (
        <dl className="divide-y divide-slate-100">
          <InfoRow label="Username" mono>
            {creds.superadminUser ?? "–"}
          </InfoRow>
          <InfoRow label="Password" mono>
            <span className="inline-flex items-center gap-2">
              {creds.superadminPassword ? (showPassword ? creds.superadminPassword : "••••••••") : "–"}
              {creds.superadminPassword && (
                <button type="button" className="text-slate-500 hover:text-slate-800" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Sembunyikan" : "Tampilkan"}>
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              )}
            </span>
          </InfoRow>
        </dl>
      ) : (
        <p className="text-sm text-slate-700">
          Kredensial superadmin ONT bersifat rahasia. Setiap pembukaan dicatat di riwayat (siapa &amp; kapan). Lanjutkan?
        </p>
      )}
    </Dialog>
  );
}
