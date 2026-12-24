/**
 * Detail work order: ringkasan, data awal, hasil kerja teknisi (form + checklist kelengkapan),
 * galeri foto, pesan ke grup WhatsApp (dengan salin/wa.me), riwayat status, dan aksi yang hanya muncul
 * untuk transisi yang sah & boleh dilakukan pengguna.
 * Tata letak "Detail" (rencana 6): judul 32px, StatusTag, chip nomor WO, jalur serat layanan (bila ada),
 * satu tombol langkah berikutnya ("Mulai kerjakan" atau ke panel validasi), aksi lain di menu "Aksi lain",
 * isi 2/3 dan rail fakta tonal 1/3. Rail tidak dibuat lengket karena memuat checklist kelengkapan yang
 * bisa lebih tinggi dari layar (bagian bawahnya tidak akan terjangkau).
 */
import { canUseWorkOrders, GANGGUAN_SOURCE_LABELS, OUTBOX_STATUS_LABELS, WO_PRIORITIES, WO_PRIORITY_LABELS, WO_STATUS_LABELS, WO_TYPE_LABELS, type GangguanSource, type WoPriority } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, ExternalLink, Play, ShieldCheck, UserPlus } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Timeline } from "../../components/board/timeline";
import { Page } from "../../components/layout/app-shell";
import { WhatsAppBubble } from "../../components/whatsapp-text";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  FiberPath,
  Field,
  focusWhenLost,
  ForbiddenState,
  Input,
  LoadingState,
  PageHeader,
  pageHeading,
  Panel,
  Select,
  StatusGlyph,
  StatusTag,
  Textarea,
  type Fact,
  type MenuEntry,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { WO_KEYS, woDetailQuery, useApiMutation } from "../../lib/queries";
import { OUTBOX_STATUS } from "../../lib/status";
import type { OutboxMessage, WoDetail, WoDispatch, WoValidationResult } from "../../lib/types";
import { formatDate, formatDateTime, formatPhone } from "../../lib/utils";
import { TechnicianPicker } from "./new";
import { displayValue, useWoPermissions, woFiberHops, WoPriorityBadge, WoStatusBadge, woStatusMeta } from "./shared";
import { SubmissionForm, SubmissionView } from "./submission-form";
import { ValidationPanel, ValidationResultDialog } from "./validation-panel";

/** Tautan teks kecil: 44px di layar sentuh tanpa mengubah kepadatan desktop. */
const TEXT_LINK = "inline-flex items-center gap-1.5 font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";

/** Id bagian yang dituju tombol langkah berikutnya. */
const VALIDATION_ANCHOR = "validasi";

/** Peringatan dispatch ke grup (grup belum diatur, template nonaktif, kirim otomatis mati). */
function toastDispatch(d: WoDispatch | null | undefined) {
  if (!d) return;
  if (d.ok) toast.success("Pesan WO diantrekan ke grup teknisi");
  else toast.warning(d.skipped ? "Tidak dikirim ke grup: kirim otomatis dimatikan di Pengaturan" : `Belum terkirim ke grup teknisi: ${d.error}`);
}

// ---------------------------------------------------------------------------
// Dialog aksi
// ---------------------------------------------------------------------------

function AssignDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const [ids, setIds] = useState(wo.assignees.map((a) => a.staffId));
  const save = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/assignees`, { method: "PUT", body: { technicianIds: ids, leadTechnicianId: ids[0] ?? null } }),
    invalidate: WO_KEYS,
    success: "Teknisi disimpan",
    onSuccess: (r) => {
      toastDispatch(r.dispatch);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      // "Tugaskan teknisi" sebagai tombol utama hilang setelah teknisi tersimpan
      returnFocus={pageHeading}
      title={wo.status === "draft" ? "Tugaskan teknisi" : "Ubah teknisi"}
      description={wo.status === "draft" ? "Setelah ditugaskan, WO dikirim ke grup WhatsApp teknisi." : "Teknisi yang dipilih pertama menjadi ketua tim."}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={ids.length === 0 && wo.status !== "draft"} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan teknisi
          </Button>
        </>
      }
    >
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-ink">Teknisi</legend>
        <TechnicianPicker value={ids} onChange={setIds} />
      </fieldset>
    </Dialog>
  );
}

function EditDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const [title, setTitle] = useState(wo.title);
  const [priority, setPriority] = useState<WoPriority>(wo.priority);
  const [date, setDate] = useState(wo.scheduledDate ?? "");
  const [notes, setNotes] = useState(wo.notes ?? "");
  const save = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}`, { method: "PATCH", body: { title, priority, scheduledDate: date || null, notes } }),
    invalidate: WO_KEYS,
    success: "Work order diubah",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      returnFocus={pageHeading}
      title="Ubah work order"
      description="Data awal (area, RK, pelanggan) tidak bisa diubah; batalkan WO lalu buat baru bila salah."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!title.trim()} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan perubahan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Judul">{(id) => <Input id={id} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tanggal jadwal">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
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
        </div>
        <Field label="Catatan">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

function NoteDialog({ wo, mode, onClose }: { wo: WoDetail; mode: "return" | "cancel"; onClose: () => void }) {
  const [text, setText] = useState("");
  const isReturn = mode === "return";
  const run = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/${mode}`, { method: "POST", body: isReturn ? { note: text } : { reason: text } }),
    invalidate: WO_KEYS,
    success: isReturn ? "Dikembalikan ke teknisi untuk revisi" : "Work order dibatalkan",
    onSuccess: (r) => {
      for (const e of r.effects ?? []) toast.info(e);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      // Setelah dikembalikan atau dibatalkan, menu Aksi lain bisa kosong dan hilang
      returnFocus={pageHeading}
      title={isReturn ? "Kembalikan untuk revisi" : "Batalkan work order"}
      description={
        isReturn
          ? "Teknisi bisa memperbaiki hasil kerja lalu mengirim ulang."
          : wo.type === "psb"
            ? "Layanan Menunggu pasang dihentikan (port ODP bebas lagi, ID pelanggan tidak dipakai ulang) dan lead kembali Dijadwalkan. Status final."
            : "Status final, tidak bisa dibuka lagi."
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button variant={isReturn ? "primary" : "danger"} disabled={!text.trim()} loading={run.isPending} onClick={() => run.mutate(undefined)}>
            {isReturn ? "Kembalikan ke teknisi" : "Batalkan WO"}
          </Button>
        </>
      }
    >
      <Field label={isReturn ? "Catatan revisi (wajib)" : "Alasan pembatalan (wajib)"}>
        {(id) => <Textarea id={id} rows={3} maxLength={isReturn ? 1000 : 500} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Bagian halaman
// ---------------------------------------------------------------------------

const PAYLOAD_LABELS: Record<string, string> = {
  plannedCode: "Kode rencana",
  areaPortCode: "Kode area-port",
  rkCode: "RK",
  rkNo: "Nomor RK",
  rkPort: "Port RK",
  plannedLocation: "Titik rencana",
  placement: "Penempatan",
  cableType: "Tipe kabel",
  distanceM: "Jarak (m)",
  proposedName: "Calon area",
  location: "Titik survei",
  description: "Keterangan",
  requestedDate: "Tanggal diminta",
  closingByLabel: "Closing",
  complaint: "Keluhan",
  source: "Sumber",
  sourceRef: "No. tiket / alarm",
  reason: "Alasan",
  oldOnuSn: "SN ONT lama",
  newLocation: "Lokasi baru",
  newAddress: "Alamat baru",
  newOdpCode: "ODP baru",
  newPortNo: "Port ODP baru",
};

/** Nilai pengenal (kode, SN, koordinat) memakai huruf mono. */
const MONO_PAYLOAD = new Set(["plannedCode", "areaPortCode", "rkCode", "plannedLocation", "location", "oldOnuSn", "newLocation", "newOdpCode", "sourceRef"]);

function PayloadView({ wo }: { wo: WoDetail }) {
  const facts: Fact[] = Object.entries(PAYLOAD_LABELS).flatMap(([key, label]) => {
    const raw = wo.payload[key];
    if (raw === undefined || raw === null || raw === "") return [];
    const value = key === "source" ? (GANGGUAN_SOURCE_LABELS[raw as GangguanSource] ?? displayValue(raw)) : displayValue(raw);
    return [{ label, value, mono: MONO_PAYLOAD.has(key) }];
  });
  if (facts.length === 0 && !wo.notes) return <p className="text-sm text-ink-muted">Tidak ada data awal tambahan.</p>;
  return (
    <div className="space-y-4">
      {facts.length > 0 && <FactList facts={facts} />}
      {wo.notes && (
        <div>
          <h3 className="text-sm font-semibold text-ink">Catatan</h3>
          <p className="mt-1 whitespace-pre-line text-sm text-ink [overflow-wrap:anywhere]">{wo.notes}</p>
        </div>
      )}
    </div>
  );
}

function summaryFacts(wo: WoDetail): Fact[] {
  const facts: Fact[] = [
    { label: "Jenis", value: WO_TYPE_LABELS[wo.type] },
    { label: "Teknisi", value: wo.assignees.length ? wo.assignees.map((a) => (a.isLead && wo.assignees.length > 1 ? `${a.name} (ketua)` : a.name)).join(", ") : "Belum ditugaskan" },
    { label: "Jadwal", value: wo.scheduledDate ? formatDate(wo.scheduledDate) : "Belum dijadwalkan" },
    { label: "Dibuat", value: `${formatDateTime(wo.createdAt)}${wo.createdByName ? ` · ${wo.createdByName}` : ""}` },
  ];
  if (wo.submittedAt) facts.push({ label: "Hasil dikirim", value: formatDateTime(wo.submittedAt) });
  if (wo.cancelReason) facts.push({ label: "Alasan batal", value: wo.cancelReason });
  if (wo.customer)
    facts.push({
      label: "Pelanggan",
      value: (
        <Link to="/customers/$customerId" params={{ customerId: wo.customer.id }} className={TEXT_LINK}>
          {wo.customer.code} · {wo.customer.name}
        </Link>
      ),
    });
  if (wo.customer?.phone) facts.push({ label: "No. WhatsApp", value: formatPhone(wo.customer.phone) });
  if (wo.customer?.address) facts.push({ label: "Alamat", value: wo.customer.address });
  if (wo.subscription) {
    facts.push({ label: "Paket", value: wo.subscription.packageName ?? "–" });
    facts.push({ label: "PPPoE", value: wo.subscription.pppoeUsername, mono: true });
  }
  if (wo.lead)
    facts.push({
      label: "Lead asal",
      value: (
        <Link to="/leads/$leadId" params={{ leadId: wo.lead.id }} className={TEXT_LINK}>
          {wo.lead.name}
        </Link>
      ),
    });
  if (wo.topology.areaId)
    facts.push({
      label: "Area",
      value: (
        <Link to="/topology/areas/$areaId" params={{ areaId: wo.topology.areaId }} className={TEXT_LINK}>
          {wo.topology.areaName}
        </Link>
      ),
    });
  return facts;
}

/** Checklist kelengkapan hasil: glyph + teks per butir, ringkasan "x dari y lengkap" sebagai tag status. */
function Checklist({ wo }: { wo: WoDetail }) {
  const total = wo.checklist.length;
  const done = wo.checklist.filter((c) => c.done).length;
  const sections = [...new Set(wo.checklist.map((c) => c.section))];
  return (
    <section aria-labelledby="wo-checklist" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="wo-checklist" className="text-base font-semibold text-ink">
          Kelengkapan hasil
        </h2>
        <StatusTag meta={{ family: done === total ? "success" : "warning", label: `${done} dari ${total} lengkap` }} />
      </div>
      {sections.map((sec) => (
        <div key={sec ?? "umum"}>
          {sec && <h3 className="mb-1 text-sm font-semibold text-ink">{sec}</h3>}
          <ul className="space-y-1">
            {wo.checklist
              .filter((c) => c.section === sec)
              .map((c) => (
                <li key={c.key} className="flex items-baseline gap-2 text-sm">
                  <StatusGlyph shape={c.done ? "dot" : "ring"} className={c.done ? "text-success" : "text-ink-muted"} />
                  <span className="text-ink">
                    <span className="sr-only">{c.done ? "Lengkap: " : "Belum: "}</span>
                    {c.label}
                  </span>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function WoTimeline({ wo }: { wo: WoDetail }) {
  const entries = [...wo.events].reverse().map((e) => ({
    key: e.id,
    tags: <StatusTag meta={woStatusMeta(e.toStatus)} />,
    title: e.fromStatus && e.fromStatus !== e.toStatus ? `dari ${WO_STATUS_LABELS[e.fromStatus]}` : e.fromStatus ? "" : "Dibuat",
    body: e.note ? `“${e.note}”` : undefined,
    meta: `${formatDateTime(e.at)} · ${e.actorName ?? "sistem"}`,
  }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Riwayat</CardTitle>
      </CardHeader>
      <CardContent>{entries.length ? <Timeline label="Riwayat work order" entries={entries} /> : <p className="text-sm text-ink-muted">Belum ada riwayat.</p>}</CardContent>
    </Card>
  );
}

function MessageItem({ m, canMark }: { m: OutboxMessage; canMark: boolean }) {
  const copyRef = useRef<HTMLButtonElement>(null);
  const mark = useApiMutation({
    fn: () => api(`/messages/${m.id}/mark-sent`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Ditandai sudah terkirim",
    // "Tandai terkirim" hilang setelah ini: fokus ke "Salin teks" pesan yang sama
    onSuccess: () => focusWhenLost(() => copyRef.current),
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(m.body);
      toast.success("Teks pesan disalin");
    } catch {
      toast.error("Gagal menyalin; pilih teks lalu salin manual");
    }
  }
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <StatusTag meta={{ ...(OUTBOX_STATUS[m.status] ?? { family: "neutral" }), label: OUTBOX_STATUS_LABELS[m.status] }} />
        <span>
          ke {m.toLabel ?? m.toChatId} · {formatDateTime(m.createdAt)}
        </span>
      </div>
      {m.holdReason && <p className="text-xs text-warning-ink">{m.holdReason}</p>}
      {m.lastError && <p className="text-xs text-danger">{m.lastError}</p>}
      <WhatsAppBubble text={m.body} />
      <div className="flex flex-wrap gap-2">
        <Button ref={copyRef} size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="size-4" aria-hidden /> Salin teks
        </Button>
        <a href={m.waMeLink ?? `https://wa.me/?text=${encodeURIComponent(m.body)}`} target="_blank" rel="noopener noreferrer" className={buttonClass("outline", "sm")}>
          {/* ExternalLink: membuka WhatsApp di tab/aplikasi lain (tautan keluar) */}
          <ExternalLink className="size-4" aria-hidden /> Buka WhatsApp
        </a>
        {canMark && m.status === "manual_pending" && (
          <Button size="sm" variant="secondary" loading={mark.isPending} onClick={() => mark.mutate(undefined)}>
            Tandai terkirim
          </Button>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------

function WoDetailView({ wo, onValidated }: { wo: WoDetail; onValidated: (r: WoValidationResult) => void }) {
  const [dialog, setDialog] = useState<"assign" | "edit" | "return" | "cancel" | null>(null);
  const { actions } = wo;
  // Admin dan NOC (keputusan owner #50) boleh mengunggah foto semua WO di semua status; hapus tetap khusus admin
  const { perms } = useWoPermissions();
  const canAddPhotos = Boolean(perms?.viewAll);

  const start = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/start`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Pekerjaan dimulai",
  });
  const resend = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/dispatch`, { method: "POST", body: {} }),
    invalidate: WO_KEYS,
    success: "Pesan dikirim ulang ke antrean grup teknisi",
  });

  const showForm = wo.status === "in_progress" && actions.saveSubmission;
  const hasSubmission = Boolean(wo.submission && Object.keys(wo.submission).length);
  const assignLabel = wo.assignees.length ? "Ubah teknisi" : "Tugaskan teknisi";

  // Satu langkah berikutnya sebagai tombol terisi; sisanya di menu "Aksi lain"
  const primaryKind = actions.start ? "start" : actions.validate ? "validate" : actions.assign && wo.assignees.length === 0 ? "assign" : null;
  const primary =
    primaryKind === "start" ? (
      <Button loading={start.isPending} onClick={() => start.mutate(undefined)}>
        {/* Play: mulai pekerjaan */}
        <Play className="size-4" aria-hidden /> Mulai kerjakan
      </Button>
    ) : primaryKind === "validate" ? (
      // Tautan ke panel validasi di halaman ini; tombol "Validasi" yang sebenarnya ada di panel itu
      <a href={`#${VALIDATION_ANCHOR}`} className={buttonClass("primary")}>
        <ShieldCheck className="size-4" aria-hidden /> Periksa untuk validasi
      </a>
    ) : primaryKind === "assign" ? (
      <Button onClick={() => setDialog("assign")}>
        {/* UserPlus: menambahkan orang (teknisi) ke pekerjaan */}
        <UserPlus className="size-4" aria-hidden /> {assignLabel}
      </Button>
    ) : null;

  const overflow: MenuEntry[] = [];
  if (actions.assign && primaryKind !== "assign") overflow.push({ label: assignLabel, onSelect: () => setDialog("assign") });
  if (actions.update) overflow.push({ label: "Ubah work order", onSelect: () => setDialog("edit") });
  if (actions.dispatch) overflow.push({ label: "Kirim ulang ke grup", disabled: resend.isPending, onSelect: () => resend.mutate(undefined) });
  if (actions.return) overflow.push({ label: "Kembalikan untuk revisi", onSelect: () => setDialog("return") });
  if (actions.cancel) overflow.push({ type: "separator" }, { label: "Batalkan work order", destructive: true, onSelect: () => setDialog("cancel") });

  const hops = woFiberHops(wo);

  return (
    <Page>
      <PageHeader
        size="display"
        breadcrumb={[
          <Link key="wo" to="/work-orders" search={{}}>
            Work order
          </Link>,
        ]}
        title={wo.title}
        pageTitle={`${wo.code} ${wo.title}`}
        meta={
          <>
            <span className="rounded-chip bg-surface-sunken px-2 py-0.5 font-mono text-sm text-ink">{wo.code}</span>
            <WoStatusBadge status={wo.status} size="md" />
            <WoPriorityBadge priority={wo.priority} always size="md" />
            {hops && <FiberPath hops={hops} className="basis-full" />}
          </>
        }
        actions={primary}
        overflowActions={overflow}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {actions.validate && <ValidationPanel id={VALIDATION_ANCHOR} wo={wo} onValidated={onValidated} />}

          {showForm && (
            <Card>
              <CardHeader>
                <CardTitle>Isi hasil kerja</CardTitle>
              </CardHeader>
              <CardContent>
                <SubmissionForm wo={wo} />
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Data work order</CardTitle>
            </CardHeader>
            <CardContent>
              <PayloadView wo={wo} />
            </CardContent>
          </Card>

          {!showForm && (
            <Card>
              <CardHeader>
                <CardTitle>Hasil kerja</CardTitle>
              </CardHeader>
              <CardContent>{hasSubmission ? <SubmissionView wo={wo} /> : <p className="text-sm text-ink-muted">Belum ada hasil kerja.</p>}</CardContent>
            </Card>
          )}

          {wo.canViewAttachments && (
            <Card>
              <CardHeader>
                <CardTitle>Foto & lampiran</CardTitle>
              </CardHeader>
              <CardContent>
                <AttachmentGallery ownerType="work_order" ownerId={wo.id} editable={actions.saveSubmission || actions.update || canAddPhotos} emptyText="Belum ada foto untuk work order ini." />
              </CardContent>
            </Card>
          )}

          {(wo.messages.length > 0 || actions.dispatch) && (
            <Card>
              <CardHeader>
                <CardTitle>Pesan ke grup teknisi</CardTitle>
              </CardHeader>
              <CardContent>
                {wo.messages.length === 0 ? (
                  <p className="text-sm text-ink-muted">Belum ada pesan. Pilih "Kirim ulang ke grup" di menu Aksi lain untuk membuat pesan; mode kirim manual/otomatis mengikuti template.</p>
                ) : (
                  <ul className="space-y-6">
                    {wo.messages.map((m) => (
                      <MessageItem key={m.id} m={m} canMark={actions.dispatch} />
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}

          <WoTimeline wo={wo} />
        </div>

        <aside aria-label="Ringkasan work order" className="min-w-0 space-y-6">
          <Panel className="space-y-2">
            <h2 className="text-base font-semibold text-ink">Ringkasan</h2>
            <FactList facts={summaryFacts(wo)} />
          </Panel>
          {/* Panel validasi sudah memuat checklist; tidak ditampilkan dua kali */}
          {!actions.validate && wo.checklist.length > 0 && (
            <Panel>
              <Checklist wo={wo} />
            </Panel>
          )}
        </aside>
      </div>

      {dialog === "assign" && <AssignDialog wo={wo} onClose={() => setDialog(null)} />}
      {dialog === "edit" && <EditDialog wo={wo} onClose={() => setDialog(null)} />}
      {(dialog === "return" || dialog === "cancel") && <NoteDialog wo={wo} mode={dialog} onClose={() => setDialog(null)} />}
    </Page>
  );
}

export function WorkOrderDetailPage({ woId }: { woId: string }) {
  // Role tanpa menu Work Order (kasir) melihat ForbiddenState tanpa permintaan 403
  const { perms } = useWoPermissions();
  const canUse = perms ? canUseWorkOrders(perms) : false;
  const wo = useQuery({ ...woDetailQuery(woId), enabled: canUse });
  // Hasil validasi dipegang di sini: panel validasi (dan tombol Validasi) hilang begitu WO tervalidasi
  const [validation, setValidation] = useState<WoValidationResult | null>(null);
  if (perms && !canUse) {
    return (
      <Page>
        <ForbiddenState page message="Menu Work Order hanya untuk admin, NOC, teknisi, sales (WO dari lead miliknya), super admin, dan owner." />
      </Page>
    );
  }
  if (!perms || wo.isPending) {
    return (
      <Page>
        <LoadingState label="Memuat work order…" />
      </Page>
    );
  }
  if (wo.isError) {
    return (
      <Page>
        {wo.error instanceof ApiError && (wo.error.status === 404 || wo.error.status === 403) ? (
          <EmptyState
            page
            title="Work order tidak ditemukan"
            action={
              <Link to="/work-orders" search={{}} className={TEXT_LINK}>
                Kembali ke daftar work order
              </Link>
            }
          >
            Work order mungkin tidak ada, atau tidak ditugaskan kepada Anda.
          </EmptyState>
        ) : (
          <>
            <PageHeader title="Detail work order" />
            <ErrorBlock error={wo.error} onRetry={() => void wo.refetch()} />
          </>
        )}
      </Page>
    );
  }
  // key hanya id: setelah simpan atau ganti status tampilan TIDAK dipasang ulang, jadi pembuka dialog dan tombol
  // yang baru dipakai tetap ada dan fokus kembali ke sana. Form hasil kerja mengisi ulang isiannya sendiri.
  return (
    <>
      <WoDetailView key={wo.data.id} wo={wo.data} onValidated={setValidation} />
      {validation && <ValidationResultDialog result={validation} onClose={() => setValidation(null)} returnFocus={pageHeading} />}
    </>
  );
}
