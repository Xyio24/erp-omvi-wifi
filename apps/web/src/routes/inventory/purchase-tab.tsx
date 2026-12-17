/** Tab RAB / Pembelian: daftar RAB, buat/ubah (draft), alur status, penerimaan barang (boleh bertahap). */
import { formatRupiah, PURCHASE_REQUEST_STATUSES, PURCHASE_REQUEST_STATUS_LABELS, canReceivePurchase, isPurchaseRequestEditable, todayLocal, type PurchaseRequestStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileText, PackageCheck, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, Checkbox, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import {
  INVENTORY_KEYS,
  itemsQuery,
  purchaseRequestQuery,
  purchaseRequestsQuery,
  suppliersQuery,
  type PurchaseLine,
  type PurchaseRequestDetail,
} from "../../lib/inventory";
import { useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { formatDate } from "../../lib/utils";
import { formatQty, HistoryList, parseNumberInput, PurchaseStatusBadge } from "./shared";

type DialogState = { kind: "edit"; id: string | null } | { kind: "detail"; id: string } | null;

export function PurchaseTab() {
  const [status, setStatus] = useState<PurchaseRequestStatus | "">("");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q.trim(), 300);
  const list = useQuery(purchaseRequestsQuery({ status: status || undefined, q: debouncedQ || undefined }));
  const [dialog, setDialog] = useState<DialogState>(null);

  return (
    <>
      <Card className="mb-4 flex flex-wrap items-center gap-2 p-3">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari kode / judul RAB…" className="pl-8" aria-label="Cari RAB" />
        </div>
        <Select className="w-full sm:w-44" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as PurchaseRequestStatus | "")}>
          <option value="">Semua status</option>
          {PURCHASE_REQUEST_STATUSES.map((s) => (
            <option key={s} value={s}>
              {PURCHASE_REQUEST_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        <div className="flex-1" />
        <Button onClick={() => setDialog({ kind: "edit", id: null })}>
          <Plus className="size-4" /> Buat RAB
        </Button>
      </Card>

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<FileText className="size-8" />} title="Belum ada RAB">
          Buat rencana anggaran belanja untuk perangkat atau material yang akan dibeli.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Kode</th>
                <th className="px-4 py-2.5">Judul</th>
                <th className="px-4 py-2.5">Supplier</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Baris</th>
                <th className="px-4 py-2.5 text-right">Diterima</th>
                <th className="px-4 py-2.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDialog({ kind: "detail", id: r.id })}>
                  <td className="px-4 py-2.5 font-mono text-xs text-brand-700">{r.code}</td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {r.title}
                    <p className="text-xs font-normal text-slate-500">{formatDate(r.createdAt)}</p>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{r.supplierName ?? "–"}</td>
                  <td className="px-4 py-2.5">
                    <PurchaseStatusBadge status={r.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.lineCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {formatQty(r.qtyReceived)} / {formatQty(r.qtyOrdered)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">{formatRupiah(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {dialog?.kind === "edit" && <EditDialog id={dialog.id} onClose={() => setDialog(null)} onSaved={(id) => setDialog({ kind: "detail", id })} />}
      {dialog?.kind === "detail" && <DetailDialog id={dialog.id} onClose={() => setDialog(null)} onEdit={() => setDialog({ kind: "edit", id: dialog.id })} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Buat / ubah RAB (draft)
// ---------------------------------------------------------------------------

interface LineForm {
  key: number;
  itemId: string;
  itemName: string;
  qty: string;
  unit: string;
  unitPrice: string;
  link: string;
  notes: string;
}

let lineKey = 0;
const emptyLine = (): LineForm => ({ key: ++lineKey, itemId: "", itemName: "", qty: "1", unit: "", unitPrice: "0", link: "", notes: "" });

function EditDialog({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const existing = useQuery({ ...purchaseRequestQuery(id ?? ""), enabled: Boolean(id) });
  if (id && existing.isPending) {
    return (
      <Dialog open onClose={onClose} title="Ubah RAB">
        <LoadingBlock />
      </Dialog>
    );
  }
  if (id && existing.isError) {
    return (
      <Dialog open onClose={onClose} title="Ubah RAB">
        <ErrorBlock error={existing.error} onRetry={() => void existing.refetch()} />
      </Dialog>
    );
  }
  return <EditForm pr={existing.data ?? null} onClose={onClose} onSaved={onSaved} />;
}

function EditForm({ pr, onClose, onSaved }: { pr: PurchaseRequestDetail | null; onClose: () => void; onSaved: (id: string) => void }) {
  const itemList = useQuery(itemsQuery({ active: "1" }));
  const supplierList = useQuery(suppliersQuery);
  const [title, setTitle] = useState(pr?.title ?? "");
  const [supplierId, setSupplierId] = useState(pr?.supplierId ?? "");
  const [notes, setNotes] = useState(pr?.notes ?? "");
  const [lines, setLines] = useState<LineForm[]>(
    pr
      ? pr.lines.map((l) => ({
          key: ++lineKey,
          itemId: l.itemId ?? "",
          itemName: l.itemId ? "" : l.itemName,
          qty: String(l.qty),
          unit: l.unit ?? "",
          unitPrice: String(l.unitPrice),
          link: l.link ?? "",
          notes: l.notes ?? "",
        }))
      : [emptyLine()],
  );
  const patchLine = (key: number, p: Partial<LineForm>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const parsed = lines.map((l) => ({ qty: parseNumberInput(l.qty), price: parseNumberInput(l.unitPrice) }));
  const valid =
    title.trim() !== "" &&
    lines.length > 0 &&
    lines.every((l, i) => (l.itemId || l.itemName.trim()) && parsed[i]!.qty > 0 && Number.isInteger(parsed[i]!.price) && parsed[i]!.price >= 0);
  const total = lines.reduce((sum, _l, i) => sum + (Number.isFinite(parsed[i]!.qty) && Number.isFinite(parsed[i]!.price) ? parsed[i]!.qty * parsed[i]!.price : 0), 0);

  const save = useApiMutation({
    fn: () => {
      const body = {
        title,
        supplierId: supplierId || null,
        notes,
        lines: lines.map((l, i) => ({
          itemId: l.itemId || null,
          itemName: l.itemId ? undefined : l.itemName,
          qty: parsed[i]!.qty,
          unit: l.unit || undefined,
          unitPrice: parsed[i]!.price,
          link: l.link,
          notes: l.notes,
        })),
      };
      return pr
        ? api<{ id: string }>(`/inventory/purchase-requests/${pr.id}`, { method: "PATCH", body })
        : api<{ id: string }>("/inventory/purchase-requests", { method: "POST", body });
    },
    invalidate: INVENTORY_KEYS,
    success: pr ? "RAB disimpan" : "RAB dibuat",
    onSuccess: (r) => onSaved(r?.id ?? pr!.id),
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={pr ? `Ubah ${pr.code}` : "Buat RAB"}
      footer={
        <>
          <p className="mr-auto text-sm text-slate-600">
            Total: <b className="tabular-nums">{formatRupiah(total)}</b>
          </p>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Judul RAB">{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Belanja ONT & kabel drop Januari" />}</Field>
        <Field label="Supplier (opsional)">
          {(id) => (
            <Select id={id} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">– Belum ditentukan –</option>
              {(supplierList.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
      </div>

      <h3 className="mb-2 mt-5 text-sm font-semibold text-slate-800">Baris belanja</h3>
      <div className="space-y-3">
        {lines.map((l, i) => (
          <div key={l.key} className="rounded-md border border-slate-200 p-3">
            <div className="grid gap-3 sm:grid-cols-6">
              <Field label="Barang" className="sm:col-span-3">
                {(id) => (
                  <Select
                    id={id}
                    value={l.itemId}
                    onChange={(e) => {
                      const item = (itemList.data ?? []).find((x) => x.id === e.target.value);
                      patchLine(l.key, { itemId: e.target.value, unit: item?.unit ?? l.unit });
                    }}
                  >
                    <option value="">– Tulis nama sendiri (tanpa stok) –</option>
                    {(itemList.data ?? []).map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.name}
                        {it.brand ? ` · ${it.brand}` : ""}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {!l.itemId && (
                <Field label="Nama barang" className="sm:col-span-3">
                  {(id) => <Input id={id} value={l.itemName} onChange={(e) => patchLine(l.key, { itemName: e.target.value })} />}
                </Field>
              )}
              <Field label="Jumlah" className="sm:col-span-1">
                {(id) => <Input id={id} inputMode="decimal" value={l.qty} onChange={(e) => patchLine(l.key, { qty: e.target.value })} />}
              </Field>
              <Field label="Satuan" className="sm:col-span-1">
                {(id) => <Input id={id} value={l.unit} onChange={(e) => patchLine(l.key, { unit: e.target.value })} placeholder="pcs" />}
              </Field>
              <Field label="Harga satuan (Rp)" className="sm:col-span-2">
                {(id) => <Input id={id} inputMode="numeric" value={l.unitPrice} onChange={(e) => patchLine(l.key, { unitPrice: e.target.value })} />}
              </Field>
              <Field label="Tautan produk" className="sm:col-span-3">
                {(id) => <Input id={id} type="url" value={l.link} onChange={(e) => patchLine(l.key, { link: e.target.value })} placeholder="https://" />}
              </Field>
              <Field label="Catatan" className="sm:col-span-3">
                {(id) => <Input id={id} value={l.notes} onChange={(e) => patchLine(l.key, { notes: e.target.value })} />}
              </Field>
            </div>
            <div className="mt-2 flex items-center justify-between text-sm">
              <span className="tabular-nums text-slate-600">
                Subtotal: {formatRupiah(Number.isFinite(parsed[i]!.qty * parsed[i]!.price) ? parsed[i]!.qty * parsed[i]!.price : 0)}
              </span>
              {lines.length > 1 && (
                <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                  <Trash2 className="size-4" /> Hapus baris
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
      <Button className="mt-3" variant="outline" onClick={() => setLines((ls) => [...ls, emptyLine()])}>
        <Plus className="size-4" /> Tambah baris
      </Button>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Detail, alur status & penerimaan
// ---------------------------------------------------------------------------

const TRANSITION_LABELS: Partial<Record<PurchaseRequestStatus, string>> = {
  draft: "Kembalikan ke draft",
  submitted: "Ajukan",
  approved: "Setujui",
  ordered: "Tandai sudah dipesan",
  cancelled: "Batalkan RAB",
};

function DetailDialog({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: () => void }) {
  const detail = useQuery(purchaseRequestQuery(id));
  const [receiving, setReceiving] = useState(false);

  const changeStatus = useApiMutation({
    fn: (input: { status: PurchaseRequestStatus; reason?: string }) => api(`/inventory/purchase-requests/${id}/status`, { method: "POST", body: input }),
    invalidate: INVENTORY_KEYS,
    success: "Status RAB diperbarui",
  });
  const { confirm, prompt } = useConfirm();
  const remove = useApiMutation({
    fn: () => api(`/inventory/purchase-requests/${id}`, { method: "DELETE" }),
    invalidate: INVENTORY_KEYS,
    success: "RAB dihapus",
    onSuccess: onClose,
  });

  const pr = detail.data;
  const act = async (status: PurchaseRequestStatus) => {
    if (status === "cancelled") {
      const reason = await prompt({ title: "Batalkan RAB", label: "Alasan pembatalan RAB", required: true, confirmLabel: "Batalkan RAB" });
      if (reason) changeStatus.mutate({ status, reason });
      return;
    }
    changeStatus.mutate({ status });
  };

  return (
    <>
    <Dialog
      open
      wide
      onClose={onClose}
      title={pr ? `${pr.code} · ${pr.title}` : "Detail RAB"}
      footer={
        pr && (
          <>
            {pr.status === "draft" && (
              <Button
                variant="ghost"
                className="mr-auto text-red-600"
                loading={remove.isPending}
                onClick={async () => {
                  if (await confirm({ title: `Hapus ${pr.code}?`, confirmLabel: "Hapus pengajuan", destructive: true })) remove.mutate(undefined);
                }}
              >
                <Trash2 className="size-4" /> Hapus
              </Button>
            )}
            {isPurchaseRequestEditable(pr.status) && (
              <Button variant="outline" onClick={onEdit}>
                <Pencil className="size-4" /> Ubah
              </Button>
            )}
            {canReceivePurchase(pr.status) && (
              <Button variant="outline" onClick={() => setReceiving(true)}>
                <PackageCheck className="size-4" /> Terima barang
              </Button>
            )}
            {pr.allowedTransitions
              .filter((s) => s !== "received" && (s !== "approved" || pr.approval.canApprove))
              .map((s) => (
                <Button key={s} variant={s === "cancelled" ? "ghost" : "primary"} className={s === "cancelled" ? "text-red-600" : undefined} loading={changeStatus.isPending} onClick={() => act(s)}>
                  {TRANSITION_LABELS[s] ?? PURCHASE_REQUEST_STATUS_LABELS[s]}
                </Button>
              ))}
          </>
        )
      }
    >
      {detail.isPending ? (
        <LoadingBlock />
      ) : detail.isError ? (
        <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <div className="space-y-5">
          {detail.data.status === "submitted" && !detail.data.approval.canApprove && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Menunggu persetujuan. {detail.data.approval.denyReason ?? "Hanya owner/super admin yang boleh menyetujui RAB ini."}
            </p>
          )}
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-slate-500">Status</dt>
              <dd>
                <PurchaseStatusBadge status={detail.data.status} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Supplier</dt>
              <dd>{detail.data.supplierName ?? "–"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Diajukan oleh</dt>
              <dd>{detail.data.requestedByName ?? "–"}</dd>
            </div>
            {detail.data.approvedAt && (
              <div>
                <dt className="text-xs text-slate-500">Disetujui</dt>
                <dd>
                  {detail.data.approvedByName ?? "–"} · {formatDate(detail.data.approvedAt)}
                </dd>
              </div>
            )}
            {detail.data.receivedAt && (
              <div>
                <dt className="text-xs text-slate-500">Diterima</dt>
                <dd>{formatDate(detail.data.receivedAt)}</dd>
              </div>
            )}
            {detail.data.cancelReason && (
              <div className="sm:col-span-3">
                <dt className="text-xs text-slate-500">Alasan batal</dt>
                <dd>{detail.data.cancelReason}</dd>
              </div>
            )}
            {detail.data.notes && (
              <div className="sm:col-span-3">
                <dt className="text-xs text-slate-500">Catatan</dt>
                <dd className="whitespace-pre-wrap">{detail.data.notes}</dd>
              </div>
            )}
          </dl>

          <div className="overflow-x-auto rounded-md border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Barang</th>
                  <th className="px-3 py-2 text-right">Jumlah</th>
                  <th className="px-3 py-2 text-right">Diterima</th>
                  <th className="px-3 py-2 text-right">Harga</th>
                  <th className="px-3 py-2 text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {detail.data.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="px-3 py-2 text-slate-400">{l.lineNo}</td>
                    <td className="px-3 py-2">
                      <p className="font-medium text-slate-900">{l.itemName}</p>
                      <p className="text-xs text-slate-500">
                        {l.itemId ? "Masuk ke stok" : "Tanpa stok (teks bebas)"}
                        {l.notes ? ` · ${l.notes}` : ""}
                      </p>
                      {l.link && (
                        <a href={l.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline">
                          Tautan produk <ExternalLink className="size-3" />
                        </a>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatQty(l.qty)} {l.unit ?? ""}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatQty(l.receivedQty)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(l.unitPrice)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(l.subtotal)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 font-semibold">
                  <td colSpan={5} className="px-3 py-2 text-right">
                    Total
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(detail.data.total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">Riwayat</h3>
            <HistoryList entries={detail.data.history} />
          </div>
        </div>
      )}
    </Dialog>
    {receiving && pr && <ReceiveDialog pr={pr} onClose={() => setReceiving(false)} />}
    </>
  );
}

function ReceiveDialog({ pr, onClose }: { pr: PurchaseRequestDetail; onClose: () => void }) {
  const open = (l: PurchaseLine) => Math.max(0, l.qty - l.receivedQty);
  const [qtys, setQtys] = useState<Record<string, string>>(() => Object.fromEntries(pr.lines.map((l) => [l.id, String(open(l))])));
  const [movedOn, setMovedOn] = useState(todayLocal());
  const [notes, setNotes] = useState("");
  const [close, setClose] = useState(false);

  const lines = pr.lines.map((l) => ({ lineId: l.id, qty: parseNumberInput(qtys[l.id] ?? "0") }));
  const anyQty = lines.some((l) => l.qty > 0);
  const invalid = lines.some((l, i) => !Number.isFinite(l.qty) || l.qty < 0 || l.qty > open(pr.lines[i]!) + 1e-9);

  const save = useApiMutation({
    fn: () => api(`/inventory/purchase-requests/${pr.id}/receive`, { method: "POST", body: { lines: lines.filter((l) => l.qty > 0), movedOn, notes, close } }),
    invalidate: INVENTORY_KEYS,
    success: "Penerimaan barang dicatat",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Terima barang · ${pr.code}`}
      description="Baris yang terhubung ke master barang otomatis menambah stok. Boleh diterima bertahap."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={invalid || (!anyQty && !close)} onClick={() => save.mutate(undefined)}>
            Simpan penerimaan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          {pr.lines.map((l) => (
            <div key={l.id} className="flex items-center gap-3 rounded-md border border-slate-200 p-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">{l.itemName}</p>
                <p className="text-xs text-slate-500">
                  Dipesan {formatQty(l.qty)} · sudah diterima {formatQty(l.receivedQty)} · sisa {formatQty(open(l))} {l.unit ?? ""}
                </p>
              </div>
              <Input
                className="w-24 text-right"
                inputMode="decimal"
                aria-label={`Jumlah diterima ${l.itemName}`}
                disabled={open(l) === 0}
                value={qtys[l.id] ?? ""}
                onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })}
              />
            </div>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tanggal terima">{(id) => <Input id={id} type="date" value={movedOn} max={todayLocal()} onChange={(e) => setMovedOn(e.target.value)} />}</Field>
          <Field label="Catatan">{(id) => <Input id={id} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        </div>
        <Checkbox label="Tutup RAB ini (sisa barang tidak akan datang)" checked={close} onChange={(e) => setClose(e.target.checked)} />
      </div>
    </Dialog>
  );
}
