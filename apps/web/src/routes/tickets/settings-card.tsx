/** Blok Pengaturan › Helpdesk: target penyelesaian tiket (jam, 24/7) per prioritas. Memakai SettingsBlock dan bilah simpan per blok. */
import { DEFAULT_HELPDESK_SETTINGS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type TicketPriority } from "@omvi/core";
import { useState } from "react";
import { blockDomId } from "../../components/settings/anchors";
import { SaveBar, SettingsBlock } from "../../components/settings/settings-layout";
import { Field, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

type SlaHours = Record<TicketPriority, number>;

/** Urutan harus makin longgar: mendesak ≤ tinggi ≤ normal ≤ rendah, semua 1–720 jam. */
function slaProblem(d: SlaHours): string | null {
  if (TICKET_PRIORITIES.some((p) => !Number.isInteger(d[p]) || d[p] < 1 || d[p] > 720)) return "Isi jam bulat 1 sampai 720";
  if (!(d.urgent <= d.high && d.high <= d.normal && d.normal <= d.low)) return "Urutan harus mendesak ≤ tinggi ≤ normal ≤ rendah";
  return null;
}

export function HelpdeskSettingsCard({ value, canEdit }: { value: { slaHours?: Partial<SlaHours> } | undefined; canEdit: boolean }) {
  const initial: SlaHours = { ...DEFAULT_HELPDESK_SETTINGS.slaHours, ...value?.slaHours };
  const [draft, setDraft] = useState<SlaHours>(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useApiMutation({
    fn: () => api("/settings/helpdesk", { method: "PUT", body: { slaHours: draft } }),
    invalidate: [["settings"], ["tickets"]],
    success: "Helpdesk disimpan",
  });
  return (
    <SettingsBlock
      id={blockDomId("helpdesk")}
      title="Helpdesk (SLA tiket)"
      description={
        <>
          Target penyelesaian tiket sejak dibuat, dihitung 24 jam sehari (zona Asia/Jakarta). Urutannya harus makin longgar: mendesak ≤ tinggi ≤ normal ≤ rendah.
          Perubahan hanya berlaku untuk tiket baru atau yang prioritasnya diubah.
        </>
      }
      saveBar={
        canEdit && (
          <SaveBar
            blockKey="helpdesk"
            dirty={dirty}
            saving={save.isPending}
            problem={slaProblem(draft)}
            saveLabel="Simpan SLA"
            onSave={() => save.mutate(undefined)}
            onReset={() => setDraft(initial)}
          />
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {[...TICKET_PRIORITIES].reverse().map((p) => (
          <Field key={p} label={`${TICKET_PRIORITY_LABELS[p]} (jam)`}>
            {(id) => (
              <Input
                id={id}
                type="number"
                min={1}
                max={720}
                disabled={!canEdit}
                value={draft[p]}
                onChange={(e) => setDraft((d) => ({ ...d, [p]: Number(e.target.value) }))}
                className="scroll-mb-24"
              />
            )}
          </Field>
        ))}
      </div>
    </SettingsBlock>
  );
}
