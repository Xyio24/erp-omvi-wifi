/**
 * Pengaturan "payment_instructions": rekening bank & e-wallet yang tampil di halaman publik
 * /isolir dan /cek-tagihan. Boleh diubah owner, super admin, dan admin (diaudit).
 * Setiap rekening satu baris di daftar bergaris (bukan kotak di dalam kartu).
 */
import { DEFAULT_PAYMENT_INSTRUCTIONS, PAYMENT_INSTRUCTIONS_LIMITS, type PaymentInstructions } from "@omvi/core";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";
import { Button, Field, Input, Textarea } from "../ui";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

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
    <fieldset className="space-y-3 sm:col-span-2">
      <legend className="mb-2 text-sm font-semibold text-ink">{title}</legend>
      {entries.length === 0 ? (
        <p className="text-sm text-ink-muted">Belum ada {labelName.toLowerCase()}.</p>
      ) : (
        <ul className="divide-y divide-outline border-y border-outline">
          {entries.map((e, i) => (
            <li key={i} className="grid gap-3 py-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <Field label={labelName}>{(id) => <Input id={id} disabled={!canEdit} placeholder={placeholder} value={e.label} onChange={(ev) => update(i, { label: ev.target.value })} />}</Field>
              <Field label="Nomor">{(id) => <Input id={id} disabled={!canEdit} inputMode="numeric" value={e.number} onChange={(ev) => update(i, { number: ev.target.value })} />}</Field>
              <Field label="Atas nama">{(id) => <Input id={id} disabled={!canEdit} value={e.holder} onChange={(ev) => update(i, { holder: ev.target.value })} />}</Field>
              {canEdit && (
                <div className="flex items-end">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-11"
                    aria-label={`Hapus ${labelName.toLowerCase()} ${e.label || `baris ${i + 1}`}`}
                    onClick={() => onChange(entries.filter((_, j) => j !== i))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && entries.length < PAYMENT_INSTRUCTIONS_LIMITS.maxAccounts && (
        <Button size="sm" variant="outline" onClick={() => onChange([...entries, { label: "", number: "", holder: "" }])}>
          <Plus className="size-4" aria-hidden /> Tambah {labelName.toLowerCase()}
        </Button>
      )}
    </fieldset>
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
  // Nilai tersimpan datang dari jsonb dengan urutan kunci lain: bandingkan isinya, bukan teks JSON-nya
  const dirty = !sameJson(body, current);
  const save = useApiMutation({
    fn: () => api<PaymentInstructions>("/settings/payment_instructions", { method: "PUT", body }),
    invalidate: [["settings"], ["go-live"]],
    success: "Cara pembayaran disimpan",
    // Server memangkas spasi di tepi isian; isian lokal disamakan dengan yang benar-benar tersimpan
    onSuccess: (saved) => {
      const stored: PaymentInstructions = { ...DEFAULT_PAYMENT_INSTRUCTIONS, ...saved };
      setBanks(toEntries(stored.bankAccounts));
      setWallets(toEntries(stored.ewallets));
      setNote(stored.note);
    },
  });
  const reset = () => {
    setBanks(toEntries(current.bankAccounts));
    setWallets(toEntries(current.ewallets));
    setNote(current.note);
  };

  return (
    <SettingsBlock
      id={blockDomId("payment_instructions")}
      title="Cara pembayaran (halaman publik)"
      description="Tampil di halaman isolir (/isolir) dan Cek tagihan (/cek-tagihan) yang dapat dibuka tanpa login. Hanya isi rekening yang memang boleh diketahui publik."
      saveBar={canEdit && <SaveBar blockKey="payment_instructions" dirty={dirty} saving={save.isPending} onSave={() => save.mutate(undefined)} onReset={reset} />}
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <EntryList title="Rekening bank" labelName="Bank" placeholder="mis. BCA" entries={banks} canEdit={canEdit} onChange={setBanks} />
        <EntryList title="E-wallet" labelName="E-wallet" placeholder="mis. DANA" entries={wallets} canEdit={canEdit} onChange={setWallets} />
        <Field label="Catatan pembayaran" className="sm:col-span-2" hint="Mis. cantumkan ID pelanggan di berita transfer, lalu kirim bukti ke admin. Maksimal 500 karakter.">
          {(id, describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={3} maxLength={500} disabled={!canEdit} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </div>
      {!canEdit && <BlockNote className="mt-4">Hanya Admin, Owner, dan Super Admin yang dapat mengubah cara pembayaran.</BlockNote>}
    </SettingsBlock>
  );
}
