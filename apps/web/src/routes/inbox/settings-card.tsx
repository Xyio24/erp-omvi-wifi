/** Kartu Pengaturan › Kotak Masuk WhatsApp: balasan otomatis (bawaan mati), jam kerja, kata kunci, batas per pengirim, retensi. */
import { DEFAULT_INBOX_SETTINGS, INBOX_INTENT_LABELS, INBOX_INTENTS, INBOX_LIMITS, type InboxIntent, type InboxSettings } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Field, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

const DAYS = [
  [1, "Sen"],
  [2, "Sel"],
  [3, "Rab"],
  [4, "Kam"],
  [5, "Jum"],
  [6, "Sab"],
  [7, "Min"],
] as const;

function merge(value: Partial<InboxSettings> | undefined): InboxSettings {
  const d = DEFAULT_INBOX_SETTINGS;
  return {
    ...d,
    ...value,
    officeHours: { ...d.officeHours, ...value?.officeHours },
    keywords: { ...d.keywords, ...value?.keywords },
  };
}

const toList = (s: string) =>
  s
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function InboxSettingsCard({ value, canEdit }: { value: Partial<InboxSettings> | undefined; canEdit: boolean }) {
  const initial = merge(value);
  const [draft, setDraft] = useState<InboxSettings>(initial);
  const [words, setWords] = useState<Record<InboxIntent, string>>(() => Object.fromEntries(INBOX_INTENTS.map((i) => [i, initial.keywords[i].join(", ")])) as Record<InboxIntent, string>);
  const body: InboxSettings = { ...draft, keywords: Object.fromEntries(INBOX_INTENTS.map((i) => [i, toList(words[i])])) as Record<InboxIntent, string[]> };
  const dirty = JSON.stringify(body) !== JSON.stringify(initial);
  const save = useApiMutation({
    fn: () => api("/settings/inbox", { method: "PUT", body }),
    invalidate: [["settings"], ["inbox"]],
    success: "Kotak masuk disimpan",
  });
  const set = <K extends keyof InboxSettings>(k: K, v: InboxSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const hours = draft.officeHours;
  const setHours = (patch: Partial<InboxSettings["officeHours"]>) => set("officeHours", { ...hours, ...patch });

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Kotak Masuk WhatsApp</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Pesan pelanggan selalu disimpan di menu Kotak Masuk. Balasan otomatis (bawaan MATI) hanya menjawab kata kunci di awal pesan; data tagihan hanya dikirim ke nomor yang cocok dengan
            satu pelanggan. Selama kirim otomatis WhatsApp belum menyala, balasan otomatis hanya disiapkan sebagai antrean manual dan tidak terkirim sendiri. Teks balasan diubah di Template Pesan
            (INBOX_MENU, INBOX_TAGIHAN, INBOX_TIDAK_DIKENAL, INBOX_DILUAR_JAM).
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <Checkbox checked={draft.autoReply} disabled={!canEdit} onChange={(e) => set("autoReply", e.target.checked)} label="Aktifkan balasan otomatis berdasarkan kata kunci" />

        <div className="grid gap-4 sm:grid-cols-3">
          {INBOX_INTENTS.map((i) => (
            <Field key={i} label={`Kata kunci: ${INBOX_INTENT_LABELS[i]}`} hint="Pisahkan dengan koma; satu kata, cocok dengan kata pertama pesan.">
              {(id) => <Input id={id} disabled={!canEdit} value={words[i]} maxLength={INBOX_LIMITS.maxKeywordsPerIntent * (INBOX_LIMITS.maxKeywordLength + 2)} onChange={(e) => setWords((w) => ({ ...w, [i]: e.target.value }))} />}
            </Field>
          ))}
        </div>

        <div className="space-y-2">
          <Checkbox checked={hours.enabled} disabled={!canEdit} onChange={(e) => setHours({ enabled: e.target.checked })} label="Batasi jam layanan admin (di luar jam ini pesan biasa dibalas dengan pemberitahuan jam kerja)" />
          {hours.enabled && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Hari layanan">
                {() => (
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS.map(([n, label]) => (
                      <label key={n} className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs">
                        <input
                          type="checkbox"
                          disabled={!canEdit}
                          checked={hours.days.includes(n)}
                          onChange={(e) => setHours({ days: e.target.checked ? [...hours.days, n].sort() : hours.days.filter((d) => d !== n) })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
              </Field>
              <Field label="Mulai (WIB)">{(id) => <Input id={id} type="time" disabled={!canEdit} value={hours.start} onChange={(e) => setHours({ start: e.target.value })} />}</Field>
              <Field label="Selesai (WIB)">{(id) => <Input id={id} type="time" disabled={!canEdit} value={hours.end} onChange={(e) => setHours({ end: e.target.value })} />}</Field>
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Batas balasan otomatis per pengirim (per jam)" hint="Mencegah spam dan perulangan antar bot.">
            {(id) => (
              <Input
                id={id}
                type="number"
                disabled={!canEdit}
                min={INBOX_LIMITS.perSenderLimitPerHour[0]}
                max={INBOX_LIMITS.perSenderLimitPerHour[1]}
                value={draft.perSenderLimitPerHour}
                onChange={(e) => set("perSenderLimitPerHour", Number(e.target.value))}
              />
            )}
          </Field>
          <Field label="Simpan pesan selama (bulan)" hint="Pesan lebih lama dihapus otomatis tiap malam oleh worker.">
            {(id) => (
              <Input
                id={id}
                type="number"
                disabled={!canEdit}
                min={INBOX_LIMITS.retentionMonths[0]}
                max={INBOX_LIMITS.retentionMonths[1]}
                value={draft.retentionMonths}
                onChange={(e) => set("retentionMonths", Number(e.target.value))}
              />
            )}
          </Field>
        </div>

        {canEdit && (
          <div className="flex justify-end">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
