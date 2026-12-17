/**
 * Halaman buat WO per jenis. Jenis yang boleh dibuat mengikuti role (NOC: gangguan saja).
 * Tata letak "Form" (rencana 6): satu kolom 720px, bagian dipisah ruang kosong dan h2 (bukan kartu bertumpuk),
 * tombol kirim di StickyActionBar kaca yang selalu terlihat.
 */
import { WO_PRIORITIES, WO_PRIORITY_LABELS, WO_TYPE_LABELS, type WoPriority, type WoType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Page } from "../../components/layout/app-shell";
import { Button, EmptyState, ErrorState, Field, ForbiddenState, Input, LoadingState, PageHeader, Select, StatusGlyph, StickyActionBar, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { WO_KEYS, ticketOptionsQuery, woOptionsQuery, useApiMutation } from "../../lib/queries";
import type { WoDetail } from "../../lib/types";
import { buildPayload, draftProblem, emptyDraft, PayloadFields, WO_TYPE_HINTS, type WoDraft } from "./payload-forms";
import { useWoPermissions } from "./shared";

/** Baris pilihan (checkbox/radio) berbingkai: 44px, terpilih = tint biru + tepi aksen, bukan warna saja (tanda centang). */
const CHOICE_CARD =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-outline bg-surface px-3 py-2 text-sm text-ink hover:border-outline-strong has-checked:border-primary has-checked:bg-primary-subtle";

/**
 * Pilih satu atau lebih teknisi (checkbox). Kosong = WO tetap draf.
 * `fromTickets`: daftar teknisi diambil dari /tickets/options (dialog "Buat WO gangguan" di halaman tiket),
 * karena kasir boleh membuat WO dari tiket tetapi tidak punya akses ke /work-orders/options.
 */
export function TechnicianPicker({ value, onChange, fromTickets = false }: { value: string[]; onChange: (ids: string[]) => void; fromTickets?: boolean }) {
  const woOptions = useQuery({ ...woOptionsQuery, enabled: !fromTickets });
  const ticketOptions = useQuery({ ...ticketOptionsQuery, enabled: fromTickets });
  const options = fromTickets ? ticketOptions : woOptions;
  if (options.isPending) return <LoadingState label="Memuat teknisi…" className="py-4" />;
  if (options.isError) return <ErrorState title="Daftar teknisi gagal dimuat" error={options.error} onRetry={() => void options.refetch()} />;
  const list = options.data.technicians;
  if (list.length === 0) return <p className="text-sm text-ink-muted">Belum ada pegawai ber-role Teknisi. Tambahkan di menu Pegawai & Akses.</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {list.map((t) => {
        const on = value.includes(t.id);
        return (
          <label key={t.id} className={CHOICE_CARD}>
            <input type="checkbox" className="size-5 shrink-0 rounded-chip accent-primary-strong" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== t.id) : [...value, t.id])} />
            <span className="min-w-0 flex-1">{t.name}</span>
            {on && value[0] === t.id && <span className="text-xs font-medium text-primary-ink">ketua</span>}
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

  const header = (
    <PageHeader
      title="Buat work order"
      breadcrumb={[
        <Link key="wo" to="/work-orders" search={{}}>
          Work order
        </Link>,
      ]}
      description="Pilih jenis pekerjaan, isi data awal, lalu tugaskan teknisi. WO yang sudah punya teknisi langsung dikirim ke grup WhatsApp teknisi."
    />
  );

  if (!perms) {
    return (
      <Page className="max-w-read">
        {header}
        <LoadingState label="Memuat akses…" />
      </Page>
    );
  }
  if (perms.createTypes.length === 0) {
    return (
      <Page className="max-w-read">
        {header}
        <ForbiddenState message="Hanya Admin, NOC (gangguan), Super Admin, dan Owner yang bisa membuat work order." />
      </Page>
    );
  }

  const problem = type ? draftProblem(type, draft) : "Pilih jenis work order";

  return (
    <Page className="max-w-read pb-0">
      {header}
      {/* Bukan <form>: Enter di kotak cari pelanggan tidak boleh langsung membuat WO (dikirim ke grup teknisi).
          scroll-padding di <main>: isian yang difokus tidak pernah berhenti di bawah bilah kirim yang lengket
          (di HP bilah dua baris, ringkasan di atas tombol, sekitar 110px) */}
      <div className="space-y-10 [main:has(&)]:scroll-pb-32">
        <fieldset className="space-y-3">
          <legend className="mb-3 text-base font-semibold text-ink">Jenis pekerjaan</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {perms.createTypes.map((t) => (
              <label key={t} className={cn(CHOICE_CARD, "items-start py-3")}>
                <input
                  type="radio"
                  name="wo-type"
                  value={t}
                  className="mt-0.5 size-5 shrink-0 accent-primary-strong"
                  checked={type === t}
                  onChange={() => {
                    setType(t);
                    setDraft(emptyDraft());
                  }}
                />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">{WO_TYPE_LABELS[t]}</span>
                  {/* ink-soft: teks kedua tetap 4,5:1 juga saat kartu terpilih (tint biru) */}
                  <span className="mt-0.5 block text-xs text-ink-soft">{WO_TYPE_HINTS[t]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {type ? (
          <>
            <section aria-labelledby="wo-data" className="space-y-4">
              <h2 id="wo-data" className="text-base font-semibold text-ink">
                Data {WO_TYPE_LABELS[type].toLowerCase()}
              </h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <PayloadFields type={type} draft={draft} setDraft={setDraft} />
              </div>
            </section>

            <section aria-labelledby="wo-schedule" className="space-y-4">
              <h2 id="wo-schedule" className="text-base font-semibold text-ink">
                Jadwal dan penugasan
              </h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Judul (opsional)" hint="Kosong = dibuat otomatis" className="sm:col-span-2">
                  {(id, describedBy) => <Input id={id} aria-describedby={describedBy} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />}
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
                <fieldset aria-describedby="wo-tech-hint" className="space-y-1.5 sm:col-span-2">
                  <legend className="text-sm font-medium text-ink">Teknisi (opsional)</legend>
                  <TechnicianPicker value={technicianIds} onChange={setTechnicianIds} />
                  <p id="wo-tech-hint" className="text-xs text-ink-muted">
                    Teknisi yang dipilih pertama menjadi ketua tim. Tanpa teknisi, WO tersimpan sebagai draf.
                  </p>
                </fieldset>
              </div>
            </section>
          </>
        ) : (
          <EmptyState title="Pilih jenis pekerjaan dulu">Isian data awal menyesuaikan jenis yang dipilih.</EmptyState>
        )}

        <StickyActionBar
          className="-mx-4 sm:-mx-6"
          summary={
            // Teks di atas kaca hanya ink; glyph berwarna duduk di chip padat putih (aturan kaca 2.8)
            <span role="status" className={cn("inline-flex items-center gap-1.5 rounded-chip bg-surface px-2 py-1 text-ink", !problem && "sr-only")}>
              {problem && <StatusGlyph shape="triangle" className="text-warning" />} {problem ?? "Siap dibuat"}
            </span>
          }
        >
          <Button disabled={Boolean(problem)} loading={create.isPending} onClick={() => create.mutate(undefined)}>
            <Send className="size-4" aria-hidden /> {technicianIds.length ? "Buat & tugaskan" : "Simpan sebagai draf"}
          </Button>
        </StickyActionBar>
      </div>
    </Page>
  );
}
