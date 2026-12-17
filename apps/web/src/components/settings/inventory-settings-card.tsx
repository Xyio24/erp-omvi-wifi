/** Kartu Pengaturan › Inventaris: batas total RAB yang boleh disetujui admin (keputusan owner #64). */
import { DEFAULT_INVENTORY_SETTINGS, formatRupiah, MAX_APPROVAL_LIMIT } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { Button, Card, CardContent, CardHeader, CardTitle, Field, Input } from "../ui";

export function InventorySettingsCard({ value, canEdit }: { value: { approvalLimit?: number } | undefined; canEdit: boolean }) {
  const initial = value?.approvalLimit ?? DEFAULT_INVENTORY_SETTINGS.approvalLimit;
  const [draft, setDraft] = useState<number | null>(initial);
  const dirty = draft !== initial;
  const valid = draft !== null && Number.isInteger(draft) && draft >= 0 && draft <= MAX_APPROVAL_LIMIT;
  const save = useApiMutation({
    fn: () => api("/settings/inventory", { method: "PUT", body: { approvalLimit: draft } }),
    invalidate: [["settings"], ["inventory"]],
    success: "Pengaturan inventaris disimpan",
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Inventaris (persetujuan RAB)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            RAB dengan total sampai batas ini boleh disetujui Admin. Di atas batas, hanya Owner/Super Admin yang boleh menyetujui. Isi 0 bila semua persetujuan RAB
            harus lewat Owner/Super Admin (bawaan). Total dihitung server dari baris RAB.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="Batas persetujuan Admin (rupiah)" hint={draft !== null && valid ? (draft === 0 ? "Admin tidak boleh menyetujui RAB." : `Admin boleh menyetujui RAB sampai ${formatRupiah(draft)}.`) : "Isi angka 0 atau lebih."}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              step={1000}
              disabled={!canEdit}
              value={draft === null ? "" : String(draft)}
              onChange={(e) => setDraft(e.target.value === "" ? null : Number(e.target.value))}
            />
          )}
        </Field>
        {canEdit && (
          <div className="flex items-end justify-end">
            <Button size="sm" disabled={!dirty || !valid} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
