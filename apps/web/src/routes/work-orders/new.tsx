/** Halaman buat WO per jenis. Jenis yang boleh dibuat mengikuti role (NOC: gangguan saja). */
import { WO_PRIORITIES, WO_PRIORITY_LABELS, WO_TYPE_LABELS, type WoPriority, type WoType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Page } from "../../components/layout/app-shell";
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, Field, Input, LoadingBlock, PageHeader, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { WO_KEYS, ticketOptionsQuery, woOptionsQuery, useApiMutation } from "../../lib/queries";
import type { WoDetail } from "../../lib/types";
import { cn } from "../../lib/utils";
import { buildPayload, draftProblem, emptyDraft, PayloadFields, WO_TYPE_HINTS, type WoDraft } from "./payload-forms";
import { useWoPermissions } from "./shared";

/**
 * Pilih satu atau lebih teknisi (checkbox). Kosong = WO tetap draf.
 * `fromTickets`: daftar teknisi diambil dari /tickets/options (dialog "Buat WO gangguan" di halaman tiket),
 * karena kasir boleh membuat WO dari tiket tetapi tidak punya akses ke /work-orders/options.
 */
export function TechnicianPicker({ value, onChange, fromTickets = false }: { value: string[]; onChange: (ids: string[]) => void; fromTickets?: boolean }) {
  const woOptions = useQuery({ ...woOptionsQuery, enabled: !fromTickets });
  const ticketOptions = useQuery({ ...ticketOptionsQuery, enabled: fromTickets });
  const options = fromTickets ? ticketOptions : woOptions;
  if (options.isPending) return <LoadingBlock label="Memuat teknisi…" />;
  const list = options.data?.technicians ?? [];
  if (list.length === 0) return <p className="text-sm text-slate-500">Belum ada pegawai ber-role Teknisi. Tambahkan di menu Pegawai & Akses.</p>;
  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {list.map((t) => {
        const on = value.includes(t.id);
        return (
          <label
            key={t.id}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm",
              on ? "border-brand-600 bg-brand-50 text-brand-900" : "border-slate-200 bg-white hover:border-slate-300",
            )}
          >
            <input type="checkbox" className="size-4 accent-brand-700" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== t.id) : [...value, t.id])} />
            {t.name}
            {on && value[0] === t.id && <span className="ml-auto text-[11px] text-brand-700">ketua</span>}
          </label>
        );
      })}
    </div>
  );
}

export function NewWorkOrderPage({ initialType }: { initialType?: WoType }) {
  const { perms } = useWoPermissions();
  const navigate = useNavigate();
  const [type, setType] = useState<WoType | null>(initialType ?? null);
  const [draft, setDraft] = useState<WoDraft>(emptyDraft);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<WoPriority>("normal");
  const [scheduledDate, setScheduledDate] = useState("");
  const [notes, setNotes] = useState("");
  const [technicianIds, setTechnicianIds] = useState<string[]>([]);

  const create = useApiMutation({
    fn: () =>
      api<WoDetail>("/work-orders", {
        method: "POST",
        body: {
          type,
          title: title.trim() || null,
          priority,
          scheduledDate: scheduledDate || null,
          notes: notes.trim() || null,
          payload: buildPayload(type!, draft),
          technicianIds,
          leadTechnicianId: technicianIds[0] ?? null,
        },
      }),
    invalidate: WO_KEYS,
    success: (wo) => `Work order ${wo.code} dibuat`,
    onSuccess: (wo) => {
      if (wo.dispatch && !wo.dispatch.ok) toast.warning(wo.dispatch.skipped ? "WO tidak dikirim ke grup (kirim otomatis dimatikan)" : `Belum terkirim ke grup teknisi: ${wo.dispatch.error}`);
      void navigate({ to: "/work-orders/$woId", params: { woId: wo.id } });
    },
  });

  if (!perms) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (perms.createTypes.length === 0) {
    return (
      <Page>
        <EmptyState title="Tidak punya akses">Hanya Admin, NOC (gangguan), Super Admin, dan Owner yang bisa membuat work order.</EmptyState>
      </Page>
    );
  }

  const problem = type ? draftProblem(type, draft) : "Pilih jenis work order";

  return (
    <Page className="max-w-3xl">
      <Link to="/work-orders" search={{}} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-700">
        <ArrowLeft className="size-4" /> Semua work order
      </Link>
      <PageHeader title="Buat work order" description="Pilih jenis pekerjaan, isi data awal, lalu tugaskan teknisi. WO yang sudah punya teknisi langsung dikirim ke grup WhatsApp teknisi." />

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Jenis pekerjaan</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2">
          {perms.createTypes.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setType(t);
                setDraft(emptyDraft());
              }}
              aria-pressed={type === t}
              className={cn(
                "rounded-lg border px-3 py-2.5 text-left transition-colors",
                type === t ? "border-brand-600 bg-brand-50" : "border-slate-200 bg-white hover:border-brand-300",
              )}
            >
              <p className="text-sm font-medium text-slate-900">{WO_TYPE_LABELS[t]}</p>
              <p className="mt-0.5 text-xs text-slate-500">{WO_TYPE_HINTS[t]}</p>
            </button>
          ))}
        </CardContent>
      </Card>

      {type && (
        <>
          <Card className="mb-6">
            <CardHeader>
              <CardTitle>Data {WO_TYPE_LABELS[type]}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <PayloadFields type={type} draft={draft} setDraft={setDraft} />
            </CardContent>
          </Card>

          <Card className="mb-6">
            <CardHeader>
              <CardTitle>Jadwal & penugasan</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Judul (opsional)" hint="Kosong = dibuat otomatis" className="sm:col-span-2">
                {(id) => <Input id={id} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />}
              </Field>
              <Field label="Tanggal jadwal">{(id) => <Input id={id} type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} />}</Field>
              <Field label="Prioritas">
                {(id) => (
                  <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as WoPriority)}>
                    {WO_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {WO_PRIORITY_LABELS[p]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Catatan" className="sm:col-span-2">
                {(id) => <Textarea id={id} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}
              </Field>
              <div className="space-y-1.5 sm:col-span-2">
                <p className="text-sm font-medium text-slate-700">Teknisi (opsional)</p>
                <TechnicianPicker value={technicianIds} onChange={setTechnicianIds} />
                <p className="text-xs text-slate-500">Teknisi yang dipilih pertama menjadi ketua tim. Tanpa teknisi, WO tersimpan sebagai draf.</p>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {problem && <span className="text-sm text-amber-700">{problem}</span>}
            <Button disabled={Boolean(problem)} loading={create.isPending} onClick={() => create.mutate(undefined)}>
              <Send className="size-4" /> {technicianIds.length ? "Buat & tugaskan" : "Simpan sebagai draf"}
            </Button>
          </div>
        </>
      )}
    </Page>
  );
}
