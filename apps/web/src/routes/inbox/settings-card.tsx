/**
 * Blok Pengaturan › WhatsApp › Kotak Masuk WhatsApp: balasan otomatis (bawaan mati), jam kerja, kata kunci, batas per
 * pengirim, retensi. Memakai SettingsBlock dan bilah simpan per blok seperti blok Pengaturan lain.
 */
import { DEFAULT_INBOX_SETTINGS, INBOX_INTENT_LABELS, INBOX_INTENTS, INBOX_LIMITS, type InboxIntent, type InboxSettings } from "@omvi/core";
import { useState } from "react";
import { blockDomId } from "../../components/settings/anchors";
import { BlockNote, SaveBar, SettingsBlock } from "../../components/settings/settings-layout";
import { Checkbox, Field, Input, StatusTag } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";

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

const wordsOf = (s: InboxSettings) => Object.fromEntries(INBOX_INTENTS.map((i) => [i, s.keywords[i].join(", ")])) as Record<InboxIntent, string>;

export function InboxSettingsCard({ value, canEdit }: { value: Partial<InboxSettings> | undefined; canEdit: boolean }) {
  const initial = merge(value);
  const [draft, setDraft] = useState<InboxSettings>(initial);
  const [words, setWords] = useState<Record<InboxIntent, string>>(() => wordsOf(initial));
  const body: InboxSettings = { ...draft, keywords: Object.fromEntries(INBOX_INTENTS.map((i) => [i, toList(words[i])])) as Record<InboxIntent, string[]> };
  const dirty = !sameJson(body, initial);
  const save = useApiMutation({
    fn: () => api("/settings/inbox", { method: "PUT", body }),
    invalidate: [["settings"], ["inbox"]],
    success: "Kotak masuk disimpan",
  });
  const set = <K extends keyof InboxSettings>(k: K, v: InboxSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const hours = draft.officeHours;
  const setHours = (patch: Partial<InboxSettings["officeHours"]>) => set("officeHours", { ...hours, ...patch });
  const reset = () => {
    setDraft(initial);
    setWords(wordsOf(initial));
  };

  return (
    <SettingsBlock
      id={blockDomId("inbox")}
      title="Kotak Masuk WhatsApp"
      description={
        <>
          Pesan pelanggan selalu disimpan di menu Kotak Masuk. Balasan otomatis (bawaan mati) hanya menjawab kata kunci di awal pesan; data tagihan hanya dikirim ke nomor yang cocok
          dengan satu pelanggan. Selama kirim otomatis WhatsApp belum menyala, balasan otomatis hanya disiapkan sebagai antrean manual dan tidak terkirim sendiri. Teks balasan diubah di
          Template Pesan (INBOX_MENU, INBOX_TAGIHAN, INBOX_TIDAK_DIKENAL, INBOX_DILUAR_JAM).
        </>
      }
      status={<StatusTag meta={initial.autoReply ? { label: "Balasan otomatis aktif", family: "success" } : { label: "Balasan otomatis mati", family: "neutral" }} />}
      saveBar={canEdit && <SaveBar blockKey="inbox" dirty={dirty} saving={save.isPending} onSave={() => save.mutate(undefined)} onReset={reset} />}
    >
      <div className="space-y-6">
        <Checkbox checked={draft.autoReply} disabled={!canEdit} onChange={(e) => set("autoReply", e.target.checked)} label="Aktifkan balasan otomatis berdasarkan kata kunci" />

        <div className="grid gap-4 sm:grid-cols-3">
          {INBOX_INTENTS.map((i) => (
            <Field key={i} label={`Kata kunci: ${INBOX_INTENT_LABELS[i]}`} hint="Pisahkan dengan koma; satu kata, cocok dengan kata pertama pesan.">
              {(id, describedBy) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  disabled={!canEdit}
                  value={words[i]}
                  maxLength={INBOX_LIMITS.maxKeywordsPerIntent * (INBOX_LIMITS.maxKeywordLength + 2)}
                  onChange={(e) => setWords((w) => ({ ...w, [i]: e.target.value }))}
                />
              )}
            </Field>
          ))}
        </div>

        <div className="space-y-3">
          <Checkbox
            checked={hours.enabled}
            disabled={!canEdit}
            onChange={(e) => setHours({ enabled: e.target.checked })}
            label="Batasi jam layanan admin (di luar jam ini pesan biasa dibalas dengan pemberitahuan jam kerja)"
          />
          {hours.enabled && (
            <div className="grid gap-4 sm:grid-cols-3">
              <fieldset className="min-w-0">
                <legend className="mb-1.5 text-sm font-medium text-ink">Hari layanan</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {DAYS.map(([n, label]) => (
                    <Checkbox
                      key={n}
                      label={label}
                      disabled={!canEdit}
                      checked={hours.days.includes(n)}
                      onChange={(e) => setHours({ days: e.target.checked ? [...hours.days, n].sort() : hours.days.filter((d) => d !== n) })}
                    />
                  ))}
                </div>
              </fieldset>
              <Field label="Mulai (WIB)">{(id) => <Input id={id} type="time" disabled={!canEdit} value={hours.start} onChange={(e) => setHours({ start: e.target.value })} />}</Field>
              <Field label="Selesai (WIB)">{(id) => <Input id={id} type="time" disabled={!canEdit} value={hours.end} onChange={(e) => setHours({ end: e.target.value })} />}</Field>
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Batas balasan otomatis per pengirim (per jam)" hint="Mencegah spam dan perulangan antar bot.">
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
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
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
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
        {!canEdit && <BlockNote>Hanya Owner / Super Admin yang dapat mengubah pengaturan kotak masuk.</BlockNote>}
      </div>
    </SettingsBlock>
  );
}
