/** Blok Pengaturan › Inventaris: batas total RAB yang boleh disetujui admin (keputusan owner #64). */
import { DEFAULT_INVENTORY_SETTINGS, formatRupiah, MAX_APPROVAL_LIMIT } from "@omvi/core";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { Field, Input } from "../ui";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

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
    <SettingsBlock
      id={blockDomId("inventory")}
      title="Persetujuan RAB"
      description="RAB dengan total sampai batas ini boleh disetujui Admin. Di atas batas, hanya Owner/Super Admin yang boleh menyetujui. Isi 0 bila semua persetujuan RAB harus lewat Owner/Super Admin (bawaan). Total dihitung server dari baris RAB."
      saveBar={
        canEdit && (
          <SaveBar
            blockKey="inventory"
            dirty={dirty}
            saving={save.isPending}
            problem={valid ? null : `Isi angka bulat 0 sampai ${formatRupiah(MAX_APPROVAL_LIMIT)}.`}
            onSave={() => save.mutate(undefined)}
            onReset={() => setDraft(initial)}
          />
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Batas persetujuan Admin (rupiah)"
          hint={draft !== null && valid ? (draft === 0 ? "Admin tidak boleh menyetujui RAB." : `Admin boleh menyetujui RAB sampai ${formatRupiah(draft)}.`) : "Isi angka 0 atau lebih."}
        >
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              type="number"
              min={0}
              step={1000}
              disabled={!canEdit}
              value={draft === null ? "" : String(draft)}
              onChange={(e) => setDraft(e.target.value === "" ? null : Number(e.target.value))}
            />
          )}
        </Field>
      </div>
      {!canEdit && <BlockNote className="mt-4">Hanya Owner / Super Admin yang dapat mengubah batas ini.</BlockNote>}
    </SettingsBlock>
  );
}
