/**
 * Tautkan baris Buku Kas lama ke kasbon tanpa menulis baris kas baru (keputusan owner #68):
 * "Jadikan kasbon" (uang keluar) dan "Tautkan pengembalian" (uang masuk). Uangnya sudah ada di
 * buku kas, jadi saldo tidak berubah; server hanya menautkan baris itu ke kasbon.
 */
import { formatDateId } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Dialog, Field, Input, QuerySelect, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { advancesQuery, FINANCE_KEYS, Money, StaffSelect } from "./shared";
import type { LedgerRow } from "./types";

type LinkRow = Pick<LedgerRow, "id" | "amount" | "txDate" | "description" | "staffId" | "staffName">;

const RUPIAH = new Intl.NumberFormat("id-ID");

/** Baris kas yang sedang ditautkan; di permukaan cekung, jadi teks memakai ink (bukan ink-muted). */
function RowSummary({ row }: { row: LinkRow }) {
  return (
    <div className="rounded-control bg-surface-sunken px-3 py-2 text-sm text-ink">
      <p className="text-xs font-medium text-ink-soft">Baris buku kas</p>
      <p className="mt-0.5">
        {formatDateId(row.txDate)} · <Money amount={row.amount} className="font-semibold" /> · {row.description}
      </p>
    </div>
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
        <Field label="Pegawai penerima kasbon">{(id) => <StaffSelect id={id} value={staffId} onChange={setStaffId} />}</Field>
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
  const candidates = open.data ? open.data.rows.filter((a) => a.outstanding >= row.amount) : undefined;
  const hidden = (open.data?.rows.length ?? 0) - (candidates?.length ?? 0);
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
        <Field label="Pegawai yang mengembalikan">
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
              candidates && candidates.length > 0 && hidden > 0 ? `${hidden} kasbon lain disembunyikan karena sisanya lebih kecil dari nominal ini.` : undefined
            }
          >
            {(id, describedBy) => (
              <QuerySelect
                id={id}
                aria-describedby={describedBy}
                query={{ data: candidates, error: open.error, isPending: open.isPending, isError: open.isError, refetch: open.refetch }}
                placeholder="Pilih kasbon"
                emptyLabel="Tidak ada kasbon terbuka dengan sisa cukup"
                optionValue={(a) => a.id}
                optionLabel={(a) => `${formatDateId(a.advanceDate)} · ${a.description.slice(0, 40)} · sisa Rp ${RUPIAH.format(a.outstanding)}`}
                value={advanceId}
                onChange={(e) => setAdvanceId(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Catatan (opsional)">{(id) => <Input id={id} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
