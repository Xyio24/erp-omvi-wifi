/** Form data kabel (nama, tipe, core, panjang, catatan) untuk kabel baru hasil gambar atau kabel yang ada. */
import type { Position, SnapNode } from "@omvi/core";
import { useState } from "react";
import { Button, Dialog, Field, Input, Textarea } from "../ui";
import { api } from "../../lib/api";
import { CABLE_KEYS, useApiMutation } from "../../lib/queries";
import type { CableFeature, CableProperties } from "../../lib/types";
import { formatMeters } from "../../lib/utils";
import { nodeText } from "./nodes";

const CABLE_TYPES = ["ADSS", "Figure 8", "Drop core", "Duct / tanam"];

/** Ujung kabel untuk API: { type, id } atau null. */
export const nodeRef = (n: Pick<SnapNode, "type" | "id"> | null) => (n ? { type: n.type, id: n.id } : null);

export type CableFormTarget =
  | { kind: "create"; coordinates: Position[]; from: SnapNode | null; to: SnapNode | null; lengthM: number }
  | { kind: "edit"; cable: CableProperties };

const str = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));

export function CableFormDialog({ target, onClose, onSaved }: { target: CableFormTarget; onClose: () => void; onSaved: (f: CableFeature) => void }) {
  const initial = target.kind === "edit" ? target.cable : null;
  const [form, setForm] = useState({
    name: str(initial?.name),
    cableType: str(initial?.cableType),
    coreCount: str(initial?.coreCount),
    lengthM: initial && !initial.lengthAuto ? str(initial.lengthM) : "",
    notes: str(initial?.notes),
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const num = (s: string, label: string) => {
    if (s.trim() === "") return null;
    const n = Number(s.trim().replace(",", "."));
    if (!Number.isFinite(n)) throw new Error(`${label} harus berupa angka`);
    return n;
  };
  const autoLength = target.kind === "create" ? target.lengthM : target.cable.pathLengthM;

  const save = useApiMutation({
    fn: () => {
      const body = {
        name: form.name,
        cableType: form.cableType,
        coreCount: num(form.coreCount, "Jumlah core"),
        lengthM: num(form.lengthM, "Panjang aktual"),
        notes: form.notes,
      };
      return target.kind === "create"
        ? api<CableFeature>("/cables", {
            method: "POST",
            body: { ...body, path: { type: "LineString", coordinates: target.coordinates }, from: nodeRef(target.from), to: nodeRef(target.to) },
          })
        : api<CableFeature>(`/cables/${target.cable.id}`, { method: "PATCH", body });
    },
    invalidate: CABLE_KEYS,
    success: target.kind === "create" ? "Jalur kabel disimpan" : "Data kabel disimpan",
    onSuccess: onSaved,
  });

  const from = target.kind === "create" ? nodeText(target.from) : target.cable.fromType ? nodeText({ type: target.cable.fromType, label: target.cable.fromLabel ?? "(dihapus)" }) : "–";
  const to = target.kind === "create" ? nodeText(target.to) : target.cable.toType ? nodeText({ type: target.cable.toType, label: target.cable.toLabel ?? "(dihapus)" }) : "–";

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={target.kind === "create" ? "Simpan jalur kabel baru" : "Ubah data kabel"}
      description={target.kind === "create" ? "Jalur sudah digambar. Lengkapi data kabelnya." : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {target.kind === "create" ? "Kembali ke peta" : "Batal"}
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700 sm:col-span-2">
          <p>
            <span className="text-slate-500">Dari:</span> <span className="font-medium">{from}</span>
            <span className="mx-2 text-ink-muted" aria-hidden>
              →
            </span>
            <span className="text-slate-500">Ke:</span> <span className="font-medium">{to}</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Panjang jalur di peta ≈ {formatMeters(autoLength)}. Ujung yang berjarak ≤ 15 m dari OLT/RK/ODP otomatis tersambung.
          </p>
        </div>
        <Field label="Nama / keterangan singkat">
          {(id) => <Input id={id} value={form.name} onChange={set("name")} placeholder="Feeder RK 1 → ODP 3" maxLength={120} />}
        </Field>
        <Field label="Tipe kabel">
          {(id) => (
            <>
              <Input id={id} value={form.cableType} onChange={set("cableType")} list={`${id}-types`} placeholder="ADSS / Drop core" maxLength={60} />
              <datalist id={`${id}-types`}>
                {CABLE_TYPES.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="Jumlah core">
          {(id) => <Input id={id} inputMode="numeric" value={form.coreCount} onChange={set("coreCount")} placeholder="12" />}
        </Field>
        <Field label="Panjang aktual (m)" hint="Kosongkan agar dihitung otomatis dari jalur di peta">
          {(id) => <Input id={id} inputMode="decimal" value={form.lengthM} onChange={set("lengthM")} placeholder={`otomatis ≈ ${Math.round(autoLength)}`} />}
        </Field>
        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={set("notes")} placeholder="Lewat tiang PLN, slack 20 m di tiang 5" />}
        </Field>
      </div>
    </Dialog>
  );
}
