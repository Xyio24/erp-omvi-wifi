/** Kartu Pengaturan › Helpdesk: target penyelesaian tiket (jam, 24/7) per prioritas. */
import { DEFAULT_HELPDESK_SETTINGS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type TicketPriority } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Field, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

type SlaHours = Record<TicketPriority, number>;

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
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Helpdesk (SLA tiket)</CardTitle>
          <p className="mt-1 text-sm text-ink-muted">
            Target penyelesaian tiket sejak dibuat, dihitung 24 jam sehari (zona Asia/Jakarta). Urutannya harus makin longgar: mendesak ≤ tinggi ≤ normal ≤ rendah.
            Perubahan hanya berlaku untuk tiket baru atau yang prioritasnya diubah.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        {[...TICKET_PRIORITIES].reverse().map((p) => (
          <Field key={p} label={`${TICKET_PRIORITY_LABELS[p]} (jam)`}>
            {(id) => (
              <Input id={id} type="number" min={1} max={720} disabled={!canEdit} value={draft[p]} onChange={(e) => setDraft((d) => ({ ...d, [p]: Number(e.target.value) }))} />
            )}
          </Field>
        ))}
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-4" aria-hidden /> Simpan SLA
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
