/**
 * Menu Template Pesan: semua teks WhatsApp (konfirmasi bayar, reminder, isolir, WO, alarm NOC)
 * bisa diubah di sini tanpa menyentuh kode. Variabel {{...}} diisi otomatis saat pesan dikirim.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown, MessageSquareText, Plus, RotateCcw, Save } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Page } from "../components/layout/app-shell";
import { WhatsAppBubble } from "../components/whatsapp-text";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  LoadingState,
  PageHeader,
  Select,
  Spinner,
  StatusGlyph,
  StatusTag,
  Textarea,
} from "../components/ui";
import { api } from "../lib/api";
import { meQuery, templatesQuery, templateVariablesQuery, useApiMutation } from "../lib/queries";
import type { MessageTemplate, TemplateAudience, TemplatePreview, TemplateSendMode } from "../lib/types";
import { cn } from "../lib/utils";

const AUDIENCE_LABEL: Record<TemplateAudience, string> = {
  customer: "Ke pelanggan",
  technician_group: "Ke grup teknisi",
  noc_group: "Ke grup NOC",
};
const MODE_LABEL: Record<TemplateSendMode, string> = {
  auto: "Otomatis (WAHA)",
  manual: "Manual (salin / wa.me)",
  both: "Otomatis + manual",
};
const KEYS = [["message-templates"]];

function Editor({ template, canEdit }: { template: MessageTemplate; canEdit: boolean }) {
  const [draft, setDraft] = useState({
    name: template.name,
    description: template.description ?? "",
    sendMode: template.sendMode,
    active: template.active,
    body: template.body,
  });
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const variables = useQuery(templateVariablesQuery);
  const deferredBody = useDeferredValue(draft.body);

  const preview = useQuery({
    queryKey: ["message-templates", "preview", deferredBody],
    queryFn: ({ signal }) => api<TemplatePreview>("/message-templates/preview", { method: "POST", body: { body: deferredBody }, signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const dirty =
    draft.name !== template.name ||
    draft.description !== (template.description ?? "") ||
    draft.sendMode !== template.sendMode ||
    draft.active !== template.active ||
    draft.body !== template.body;

  const save = useApiMutation({
    fn: () => api<MessageTemplate>(`/message-templates/${template.key}`, { method: "PUT", body: draft }),
    invalidate: KEYS,
    success: "Template disimpan",
  });
  const reset = useApiMutation({
    fn: () => api<MessageTemplate>(`/message-templates/${template.key}/reset`, { method: "POST" }),
    invalidate: KEYS,
    success: "Template dikembalikan ke teks bawaan",
    onSuccess: (t) => setDraft((d) => ({ ...d, body: t.body })),
  });

  function insertVariable(key: string) {
    const el = bodyRef.current;
    const token = `{{${key}}}`;
    if (!el) return setDraft((d) => ({ ...d, body: d.body + token }));
    const start = el.selectionStart ?? draft.body.length;
    const end = el.selectionEnd ?? start;
    const body = draft.body.slice(0, start) + token + draft.body.slice(end);
    setDraft((d) => ({ ...d, body }));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const suggested = new Set(template.suggestedVariables);
  const sortedVars = useMemo(() => {
    const s = new Set(template.suggestedVariables);
    return [...(variables.data ?? [])].sort((a, b) => Number(s.has(b.key)) - Number(s.has(a.key)));
  }, [variables.data, template.suggestedVariables]);
  const unknown = preview.data?.unknown ?? [];

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold text-ink">{template.name}</h2>
          <span className="font-mono text-sm text-ink-muted">{template.key}</span>
        </div>
        {/* Label (tujuan, asal) memakai Badge netral; hanya keadaan nyata yang memakai StatusTag (R-09) */}
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="slate">{AUDIENCE_LABEL[template.audience]}</Badge>
          <Badge tone="slate">{template.isBuiltIn ? "Bawaan" : "Kustom"}</Badge>
          {template.isModified && <StatusTag meta={{ label: "Diubah dari bawaan", family: "warning" }} />}
          <StatusTag meta={template.active ? { label: "Aktif", family: "success" } : { label: "Nonaktif", family: "neutral" }} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nama">{(id) => <Input id={id} value={draft.name} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}</Field>
          <Field label="Cara kirim">
            {(id) => (
              <Select id={id} value={draft.sendMode} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, sendMode: e.target.value as TemplateSendMode })}>
                {Object.entries(MODE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Keterangan" className="sm:col-span-2">
            {(id) => <Input id={id} value={draft.description} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}
          </Field>
        </div>

        <Field label="Isi pesan" hint="Format WhatsApp: *tebal*, _miring_, ~coret~. Klik variabel di bawah untuk menyisipkan di posisi kursor.">
          {(id) => (
            <Textarea
              id={id}
              ref={bodyRef}
              rows={16}
              className="font-mono text-sm"
              value={draft.body}
              disabled={!canEdit}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              aria-invalid={unknown.length > 0}
            />
          )}
        </Field>

        {unknown.length > 0 && (
          <p className="flex items-start gap-2 rounded-control bg-danger-tint px-3 py-2 text-sm text-danger-strong">
            <StatusGlyph shape="square" className="mt-1" />
            Variabel tidak dikenal: {unknown.map((u) => `{{${u}}}`).join(", ")}. Periksa ejaan. Template tidak bisa disimpan sebelum diperbaiki.
          </p>
        )}

        {/* Variabel yang disarankan dipisah dengan judul teks, bukan hanya warna */}
        <div className="space-y-3">
          {variables.isError ? (
            <ErrorState title="Daftar variabel gagal dimuat" error={variables.error} onRetry={() => void variables.refetch()} />
          ) : variables.isPending ? (
            <LoadingState label="Memuat variabel…" className="py-3" />
          ) : (
            [
              { title: "Variabel yang disarankan untuk template ini", items: sortedVars.filter((v) => suggested.has(v.key)) },
              { title: suggested.size > 0 ? "Variabel lain" : "Variabel", items: sortedVars.filter((v) => !suggested.has(v.key)) },
            ]
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <div key={g.title}>
                  <p className="mb-1.5 text-sm font-medium text-ink">{g.title}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {g.items.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => insertVariable(v.key)}
                        title={`${v.label}, contoh: ${v.example}`}
                        aria-label={`Sisipkan {{${v.key}}}: ${v.label}`}
                        className="inline-flex min-h-8 items-center rounded-chip bg-surface-sunken px-2 font-mono text-xs text-ink transition-colors not-disabled:hover:bg-outline not-disabled:active:bg-surface-pressed disabled:opacity-50 pointer-coarse:min-h-11"
                      >
                        {`{{${v.key}}}`}
                      </button>
                    ))}
                  </div>
                </div>
              ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-outline pt-4">
          <Checkbox label="Template aktif" checked={draft.active} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
          <div className="flex gap-2">
            {template.isBuiltIn && template.isModified && (
              <Button variant="outline" disabled={!canEdit} loading={reset.isPending} onClick={() => reset.mutate(undefined)}>
                <RotateCcw className="size-4" /> Kembalikan bawaan
              </Button>
            )}
            <Button disabled={!canEdit || !dirty || unknown.length > 0} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-4" /> Simpan
            </Button>
          </div>
        </div>
      </div>

      {/* Pratinjau menempel di bawah bilah atas (top-20) supaya tetap terlihat saat mengetik isi pesan yang panjang */}
      <section aria-labelledby="pratinjau-template" className="xl:sticky xl:top-20 xl:self-start">
        <h3 id="pratinjau-template" className="mb-2 flex items-center gap-2 text-sm font-medium text-ink">
          Pratinjau (data contoh) {preview.isFetching && preview.data && <Spinner className="size-3.5" label="Memperbarui pratinjau" />}
        </h3>
        {preview.isError && !preview.data ? (
          <ErrorState title="Pratinjau gagal dimuat" error={preview.error} onRetry={() => void preview.refetch()} />
        ) : preview.data ? (
          <>
            <WhatsAppBubble text={preview.data.text} />
            {preview.isError && (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-danger">
                <StatusGlyph shape="square" className="mt-[3px]" /> Pratinjau terbaru gagal dimuat; yang tampil versi sebelumnya.
                <button type="button" onClick={() => void preview.refetch()} className="font-semibold text-primary-ink underline underline-offset-2 pointer-coarse:min-h-11">
                  Coba lagi
                </button>
              </p>
            )}
            {preview.data.missing.length > 0 && (
              <p className="mt-2 text-xs text-ink-muted">Tanpa nilai contoh (disorot): {preview.data.missing.map((m) => `{{${m}}}`).join(", ")}</p>
            )}
          </>
        ) : (
          <LoadingState label="Menyiapkan pratinjau…" className="py-6" />
        )}
      </section>
    </div>
  );
}

function NewTemplateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (key: string) => void }) {
  const [form, setForm] = useState({ key: "", name: "", audience: "customer" as TemplateAudience, sendMode: "manual" as TemplateSendMode });
  const create = useApiMutation({
    fn: () => api<MessageTemplate>("/message-templates", { method: "POST", body: { ...form, body: "Halo {{nama}},\n\n" } }),
    invalidate: KEYS,
    success: "Template dibuat",
    onSuccess: (t) => {
      onCreated(t.key);
      onClose();
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Template baru"
      description="Mis. pengumuman gangguan massal atau promo."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={create.isPending} disabled={!form.key || !form.name} onClick={() => create.mutate(undefined)}>
            Buat
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Kunci" hint="Huruf besar, angka, garis bawah. Contoh: GANGGUAN_MASSAL">
          {(id) => (
            <Input
              id={id}
              className="font-mono"
              value={form.key}
              onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_") })}
            />
          )}
        </Field>
        <Field label="Nama">{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tujuan">
            {(id) => (
              <Select id={id} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value as TemplateAudience })}>
                {Object.entries(AUDIENCE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Cara kirim">
            {(id) => (
              <Select id={id} value={form.sendMode} onChange={(e) => setForm({ ...form, sendMode: e.target.value as TemplateSendMode })}>
                {Object.entries(MODE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

export function TemplatesPage() {
  const list = useQuery(templatesQuery);
  const me = useQuery(meQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const canEdit = Boolean(me.data?.roles.some((r) => r === "owner" || r === "super_admin" || r === "admin"));

  useEffect(() => {
    if (!selected && list.data?.[0]) setSelected(list.data[0].key);
  }, [list.data, selected]);

  const current = list.data?.find((t) => t.key === selected);
  const grouped = (Object.keys(AUDIENCE_LABEL) as TemplateAudience[]).map((aud) => ({
    aud,
    items: (list.data ?? []).filter((t) => t.audience === aud),
  }));

  return (
    <Page>
      <PageHeader
        title="Template Pesan"
        description="Teks WhatsApp yang dipakai sistem. Ubah di sini; perubahan langsung berlaku untuk pesan berikutnya."
        actions={
          canEdit && (
            <Button variant="outline" onClick={() => setCreating(true)}>
              <Plus className="size-4" /> Template baru
            </Button>
          )
        }
      />
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<MessageSquareText className="size-8" />} title="Belum ada template">
          Jalankan seed database untuk memuat template bawaan.
        </EmptyState>
      ) : (
        // Titik fokus: editor template yang dipilih. Di HP daftar template dilipat supaya editor langsung terlihat.
        <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            <Button variant="outline" className="w-full justify-between lg:hidden" aria-expanded={listOpen} aria-controls="daftar-template" onClick={() => setListOpen((o) => !o)}>
              <span className="min-w-0 truncate">{listOpen ? "Tutup daftar template" : `Pilih template lain (${list.data.length})`}</span>
              <ChevronDown className={cn("size-4 shrink-0", listOpen && "rotate-180")} aria-hidden />
            </Button>
            <nav id="daftar-template" aria-label="Daftar template" className={cn("h-fit rounded-control border border-outline bg-surface p-2", !listOpen && "max-lg:hidden")}>
              {grouped.map(
                (g) =>
                  g.items.length > 0 && (
                    <div key={g.aud} className="mb-2 last:mb-0">
                      <p className="px-2 pt-2 pb-1 text-xs font-semibold text-ink-muted">{AUDIENCE_LABEL[g.aud]}</p>
                      <ul>
                        {g.items.map((t) => {
                          const isCurrent = t.key === selected;
                          return (
                            <li key={t.key}>
                              <button
                                type="button"
                                aria-current={isCurrent ? "true" : undefined}
                                onClick={() => {
                                  setSelected(t.key);
                                  setListOpen(false);
                                }}
                                className={cn(
                                  "flex min-h-10 w-full items-center justify-between gap-2 rounded-chip px-2 py-1.5 text-left text-sm text-ink transition-colors pointer-coarse:min-h-11",
                                  isCurrent ? "bg-primary-subtle font-semibold" : "hover:bg-surface-raised",
                                )}
                              >
                                {/* Nonaktif: dicoret plus kata, bukan abu-abu saja (7.6) */}
                                <span className={cn("min-w-0 truncate", !t.active && "line-through")}>{t.name}</span>
                                <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium">
                                  {!t.active && <span className={isCurrent ? "text-ink-soft" : "text-ink-muted"}>nonaktif</span>}
                                  {t.isModified && (
                                    <span className="inline-flex items-center gap-1 text-warning-ink" title="Diubah dari bawaan">
                                      <StatusGlyph shape="triangle" />
                                      <span className="sr-only">diubah dari bawaan</span>
                                    </span>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ),
              )}
            </nav>
          </div>
          <Card className="min-w-0 p-5">{current ? <Editor key={`${current.key}:${current.updatedAt}`} template={current} canEdit={canEdit} /> : null}</Card>
        </div>
      )}
      {creating && <NewTemplateDialog open onClose={() => setCreating(false)} onCreated={setSelected} />}
    </Page>
  );
}
