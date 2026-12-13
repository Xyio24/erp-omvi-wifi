/**
 * Menu Template Pesan: semua teks WhatsApp (konfirmasi bayar, reminder, isolir, WO, alarm NOC)
 * bisa diubah di sini tanpa menyentuh kode. Variabel {{...}} diisi otomatis saat pesan dikirim.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { MessageSquareText, Plus, RotateCcw, Save, TriangleAlert } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Spinner,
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

/** Render format WhatsApp (*tebal*, _miring_, ~coret~, ```mono```) tanpa innerHTML. */
function WhatsAppText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /```([\s\S]+?)```|\*([^*\n]+)\*|_([^_\n]+)_|~([^~\n]+)~|(\{\{\s*[a-zA-Z0-9_]+\s*\}\})/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const k = i++;
    if (m[1] !== undefined) parts.push(<code key={k} className="font-mono">{m[1]}</code>);
    else if (m[2] !== undefined) parts.push(<strong key={k}>{m[2]}</strong>);
    else if (m[3] !== undefined) parts.push(<em key={k}>{m[3]}</em>);
    else if (m[4] !== undefined) parts.push(<s key={k}>{m[4]}</s>);
    else parts.push(<mark key={k} className="rounded bg-amber-200 px-0.5 text-amber-900">{m[5]}</mark>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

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
          <span className="font-mono text-sm font-semibold text-brand-800">{template.key}</span>
          <Badge tone="slate">{AUDIENCE_LABEL[template.audience]}</Badge>
          {template.isBuiltIn ? <Badge tone="brand">bawaan</Badge> : <Badge tone="purple">kustom</Badge>}
          {template.isModified && <Badge tone="amber">diubah dari bawaan</Badge>}
          {!template.active && <Badge tone="red">nonaktif</Badge>}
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
              className="font-mono text-[13px]"
              value={draft.body}
              disabled={!canEdit}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              aria-invalid={unknown.length > 0}
            />
          )}
        </Field>

        {unknown.length > 0 && (
          <p className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            Variabel tidak dikenal: {unknown.map((u) => `{{${u}}}`).join(", ")} — periksa ejaan. Template tidak bisa disimpan sebelum diperbaiki.
          </p>
        )}

        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Variabel</p>
          <div className="flex flex-wrap gap-1.5">
            {sortedVars.map((v) => (
              <button
                key={v.key}
                type="button"
                disabled={!canEdit}
                onClick={() => insertVariable(v.key)}
                title={`${v.label} — contoh: ${v.example}`}
                className={cn(
                  "rounded-md border px-2 py-1 font-mono text-xs transition-colors disabled:opacity-50",
                  suggested.has(v.key)
                    ? "border-brand-200 bg-brand-50 text-brand-800 hover:bg-brand-100"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
                )}
              >
                {`{{${v.key}}}`}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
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

      <div className="xl:sticky xl:top-4 xl:self-start">
        <p className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
          Pratinjau (data contoh) {preview.isFetching && <Spinner className="size-3.5" />}
        </p>
        <div className="rounded-xl bg-[#e5ddd5] p-3">
          <div className="whitespace-pre-wrap break-words rounded-lg rounded-tl-none bg-white px-3 py-2 text-[13px] leading-relaxed text-slate-900 shadow-sm">
            {preview.data ? <WhatsAppText text={preview.data.text} /> : <span className="text-slate-400">Memuat…</span>}
          </div>
        </div>
        {preview.data && preview.data.missing.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            Tanpa nilai contoh (disorot kuning): {preview.data.missing.map((m) => `{{${m}}}`).join(", ")}
          </p>
        )}
      </div>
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
        <div className="grid grid-cols-2 gap-4">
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
        description="Teks WhatsApp yang dipakai sistem. Ubah di sini — perubahan langsung berlaku untuk pesan berikutnya."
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
        <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
          <Card className="h-fit p-2">
            {grouped.map(
              (g) =>
                g.items.length > 0 && (
                  <div key={g.aud} className="mb-2 last:mb-0">
                    <p className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{AUDIENCE_LABEL[g.aud]}</p>
                    {g.items.map((t) => (
                      <button
                        key={t.key}
                        onClick={() => setSelected(t.key)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                          t.key === selected ? "bg-brand-50 font-medium text-brand-900" : "text-slate-700 hover:bg-slate-50",
                        )}
                      >
                        <span className={cn("truncate", !t.active && "text-slate-400 line-through")}>{t.name}</span>
                        {t.isModified && <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="Diubah dari bawaan" />}
                      </button>
                    ))}
                  </div>
                ),
            )}
          </Card>
          <Card className="p-5">{current ? <Editor key={`${current.key}:${current.updatedAt}`} template={current} canEdit={canEdit} /> : null}</Card>
        </div>
      )}
      {creating && <NewTemplateDialog open onClose={() => setCreating(false)} onCreated={setSelected} />}
    </Page>
  );
}
