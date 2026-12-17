/**
 * Tautkan baris Buku Kas lama ke kasbon tanpa menulis baris kas baru (keputusan owner #68):
 * "Jadikan kasbon" (uang keluar) dan "Tautkan pengembalian" (uang masuk). Uangnya sudah ada di
 * buku kas, jadi saldo tidak berubah; server hanya menautkan baris itu ke kasbon.
 */
import { formatDateId } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { advancesQuery, FINANCE_KEYS, Money, StaffSelect } from "./shared";
import type { LedgerRow } from "./types";

type LinkRow = Pick<LedgerRow, "id" | "amount" | "txDate" | "description" | "staffId" | "staffName">;

function RowSummary({ row }: { row: LinkRow }) {
  return (
    <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
      {formatDateId(row.txDate)} · <Money amount={row.amount} className="font-medium" /> · {row.description}
    </p>
  );
}

/** Uang keluar yang sudah tercatat di buku kas dijadikan kasbon seorang pegawai. */
export function MakeAdvanceDialog({ row, onClose, onDone }: { row: LinkRow; onClose: () => void; onDone: () => void }) {
  const [staffId, setStaffId] = useState(row.staffId ?? "");
  const [description, setDescription] = useState(row.description.slice(0, 500));
  const save = useApiMutation({
    fn: () =>
      api("/finance/advances", {
        method: "POST",
        body: { staffId, amount: row.amount, advanceDate: row.txDate, description, transactionId: row.id },
      }),
    invalidate: FINANCE_KEYS,
    success: "Dijadikan kasbon. Tidak ada baris kas baru, saldo tidak berubah.",
    onSuccess: onDone,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Jadikan kasbon"
      description="Baris kas ini ditautkan sebagai kasbon pegawai. Tidak dibuat baris kas baru, jadi saldo tidak dihitung dua kali."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!staffId || !description.trim()} onClick={() => save.mutate(undefined)}>
            Jadikan kasbon
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <RowSummary row={row} />
        <Field label="Pegawai">{(id) => <StaffSelect id={id} value={staffId} onChange={setStaffId} />}</Field>
        <Field label="Keterangan kasbon">{(id) => <Textarea id={id} rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

/** Uang masuk yang sudah tercatat ditautkan sebagai pengembalian salah satu kasbon terbuka. */
export function LinkRepaymentDialog({ row, onClose, onDone }: { row: LinkRow; onClose: () => void; onDone: () => void }) {
  const [staffId, setStaffId] = useState(row.staffId ?? "");
  const [advanceId, setAdvanceId] = useState("");
  const [notes, setNotes] = useState("");
  const open = useQuery({ ...advancesQuery({ staffId, status: "open", pageSize: 100 }), enabled: Boolean(staffId) });
  // Pengembalian tidak boleh melebihi sisa kasbon; server memeriksa ulang
  const candidates = (open.data?.rows ?? []).filter((a) => a.outstanding >= row.amount);
  const hidden = (open.data?.rows.length ?? 0) - candidates.length;
  const save = useApiMutation({
    fn: () =>
      api(`/finance/advances/${advanceId}/repayments`, {
        method: "POST",
        body: { amount: row.amount, repaymentDate: row.txDate, notes, transactionId: row.id },
      }),
    invalidate: FINANCE_KEYS,
    success: "Pengembalian ditautkan. Tidak ada baris kas baru, saldo tidak berubah.",
    onSuccess: onDone,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Tautkan pengembalian kasbon"
      description="Baris uang masuk ini ditautkan sebagai pengembalian kasbon. Tidak dibuat baris kas baru, jadi saldo tidak dihitung dua kali."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!advanceId} onClick={() => save.mutate(undefined)}>
            Tautkan pengembalian
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <RowSummary row={row} />
        <Field label="Pegawai">
          {(id) => (
            <StaffSelect
              id={id}
              value={staffId}
              onChange={(v) => {
                setStaffId(v);
                setAdvanceId("");
              }}
            />
          )}
        </Field>
        {staffId && (
          <Field
            label="Kasbon yang dikembalikan"
            hint={
              open.isPending
                ? "Memuat kasbon…"
                : candidates.length === 0
                  ? "Tidak ada kasbon terbuka dengan sisa cukup untuk nominal ini."
                  : hidden > 0
                    ? `${hidden} kasbon lain disembunyikan karena sisanya lebih kecil dari nominal ini.`
                    : undefined
            }
          >
            {(id) => (
              <Select id={id} value={advanceId} onChange={(e) => setAdvanceId(e.target.value)}>
                <option value="">Pilih kasbon…</option>
                {candidates.map((a) => (
                  <option key={a.id} value={a.id}>
                    {formatDateId(a.advanceDate)} · {a.description.slice(0, 40)} · sisa Rp{new Intl.NumberFormat("id-ID").format(a.outstanding)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Catatan (opsional)">{(id) => <Input id={id} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
