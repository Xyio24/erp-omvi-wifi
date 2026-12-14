/**
 * Pengaturan "payment_instructions": rekening bank & e-wallet yang tampil di halaman publik
 * /isolir dan /cek-tagihan. Boleh diubah owner, super admin, dan admin (diaudit).
 */
import { DEFAULT_PAYMENT_INSTRUCTIONS, PAYMENT_INSTRUCTIONS_LIMITS, type PaymentInstructions } from "@omvi/core";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { Button, Card, CardContent, CardHeader, CardTitle, Field, Input, Textarea } from "../ui";

type Entry = { label: string; number: string; holder: string };

const toEntries = (list: { bank?: string; name?: string; number: string; holder: string }[]): Entry[] =>
  list.map((a) => ({ label: a.bank ?? a.name ?? "", number: a.number, holder: a.holder }));

function EntryList({
  title,
  labelName,
  placeholder,
  entries,
  canEdit,
  onChange,
}: {
  title: string;
  labelName: string;
  placeholder: string;
  entries: Entry[];
  canEdit: boolean;
  onChange: (next: Entry[]) => void;
}) {
  const update = (i: number, patch: Partial<Entry>) => onChange(entries.map((e, j) => (i === j ? { ...e, ...patch } : e)));
  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-700">{title}</p>
        {canEdit && entries.length < PAYMENT_INSTRUCTIONS_LIMITS.maxAccounts && (
          <Button size="sm" variant="outline" onClick={() => onChange([...entries, { label: "", number: "", holder: "" }])}>
            <Plus className="size-3.5" /> Tambah
          </Button>
        )}
      </div>
      {entries.length === 0 && <p className="text-xs text-slate-500">Belum ada.</p>}
      {entries.map((e, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
          <Field label={labelName}>{(id) => <Input id={id} disabled={!canEdit} placeholder={placeholder} value={e.label} onChange={(ev) => update(i, { label: ev.target.value })} />}</Field>
          <Field label="Nomor">{(id) => <Input id={id} disabled={!canEdit} inputMode="numeric" value={e.number} onChange={(ev) => update(i, { number: ev.target.value })} />}</Field>
          <Field label="Atas nama">{(id) => <Input id={id} disabled={!canEdit} value={e.holder} onChange={(ev) => update(i, { holder: ev.target.value })} />}</Field>
          {canEdit && (
            <div className="flex items-end">
              <Button size="icon" variant="ghost" aria-label="Hapus" onClick={() => onChange(entries.filter((_, j) => j !== i))}>
                <Trash2 className="size-4 text-red-600" />
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function PaymentInstructionsCard({ value, canEdit }: { value: Partial<PaymentInstructions> | undefined; canEdit: boolean }) {
  const current: PaymentInstructions = { ...DEFAULT_PAYMENT_INSTRUCTIONS, ...value };
  const [banks, setBanks] = useState(() => toEntries(current.bankAccounts));
  const [wallets, setWallets] = useState(() => toEntries(current.ewallets));
  const [note, setNote] = useState(current.note);

  const body: PaymentInstructions = {
    bankAccounts: banks.map((b) => ({ bank: b.label, number: b.number, holder: b.holder })),
    ewallets: wallets.map((w) => ({ name: w.label, number: w.number, holder: w.holder })),
    note,
  };
  const dirty = JSON.stringify(body) !== JSON.stringify(current);
  const save = useApiMutation({
    fn: () => api("/settings/payment_instructions", { method: "PUT", body }),
    invalidate: [["settings"]],
    success: "Cara pembayaran disimpan",
  });

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Cara pembayaran (halaman publik)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Tampil di halaman isolir (/isolir) dan Cek tagihan (/cek-tagihan) yang dapat dibuka tanpa login. Hanya isi rekening yang memang boleh diketahui publik.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <EntryList title="Rekening bank" labelName="Bank" placeholder="mis. BCA" entries={banks} canEdit={canEdit} onChange={setBanks} />
        <EntryList title="E-wallet" labelName="E-wallet" placeholder="mis. DANA" entries={wallets} canEdit={canEdit} onChange={setWallets} />
        <Field label="Catatan pembayaran" className="sm:col-span-2" hint="Mis. cantumkan ID pelanggan di berita transfer, lalu kirim bukti ke admin. Maksimal 500 karakter.">
          {(id) => <Textarea id={id} rows={3} maxLength={500} disabled={!canEdit} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
