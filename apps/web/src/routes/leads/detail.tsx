/**
 * Detail lead: ubah data, cek coverage, ubah status (jadwalkan/tolak/batalkan), riwayat.
 * Konversi lead -> pelanggan + WO PSB lewat dialog (admin); WO terhubung tampil di rail fakta.
 * Tata letak "Detail" (rencana 6): blok identitas (nama 32px, StatusTag, satu tombol langkah berikutnya),
 * aksi lain di menu "Aksi lain", isi 2/3 dan rail fakta tonal 1/3 yang lengket di layar lebar.
 */
import { LEAD_STATUS_LABELS, WO_STATUS_LABELS, type LeadScope, type LeadStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ClipboardPlus } from "lucide-react";
import { useState } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Timeline } from "../../components/board/timeline";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  ForbiddenState,
  LoadingState,
  PageHeader,
  Panel,
  StatusGlyph,
  StatusTag,
  Textarea,
  type MenuEntry,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { leadHistoryQuery, leadQuery, useApiMutation } from "../../lib/queries";
import { WO_STATUS } from "../../lib/status";
import type { Lead, LeadDetail, LeadHistoryEntry, LeadSaved } from "../../lib/types";
import { ConvertLeadDialog } from "../work-orders/convert-dialog";
import { CoveragePanel } from "./coverage-panel";
import { canSubmitLead, LeadContactFields, LeadDetailFields, leadFormFrom, leadPayload } from "./lead-fields";
import { closingLabel, formatDateTime, LeadStatusBadge, leadSourceLabel, useLeadScope } from "./shared";

/** Tautan teks kecil: 44px di layar sentuh tanpa mengubah kepadatan desktop. */
const TEXT_LINK = "inline-flex items-center font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";

const STATUS_ACTIONS: Partial<Record<LeadStatus, { label: string; confirm: string; title: string; description: string; noteLabel: string; danger?: boolean }>> = {
  scheduled: {
    label: "Jadwalkan",
    confirm: "Jadwalkan pemasangan",
    title: "Jadwalkan pemasangan",
    description: "Lead diteruskan untuk dijadwalkan PSB. Setelah ini sales tidak bisa mengubah lead lagi.",
    noteLabel: "Catatan jadwal (opsional)",
  },
  rejected: {
    label: "Tolak lead",
    confirm: "Tolak lead",
    title: "Tolak lead",
    description: "Mis. di luar jangkauan ODP atau data tidak valid. Status final, tidak bisa dibuka lagi.",
    noteLabel: "Alasan penolakan",
    danger: true,
  },
  cancelled: {
    label: "Batalkan lead",
    confirm: "Batalkan lead",
    title: "Batalkan lead",
    description: "Calon pelanggan tidak jadi pasang. Status final, tidak bisa dibuka lagi.",
    noteLabel: "Alasan pembatalan",
    danger: true,
  },
};

const FIELD_LABELS: Record<string, string> = {
  name: "nama",
  phone: "no. WhatsApp",
  address: "alamat",
  location: "titik rumah",
  locationRaw: "koordinat",
  packageId: "paket",
  packageInterest: "minat paket",
  requestedInstallDate: "rencana pasang",
  cashbackInfo: "cashback",
  notes: "catatan",
  source: "sumber",
  closingByStaffId: "sales",
  closingByLabel: "label closing",
};

function historyText(h: LeadHistoryEntry): { title: string; note?: string | null } {
  switch (h.kind) {
    case "create":
      return { title: "Lead dibuat" };
    case "update": {
      // locationRaw & location selalu berubah bersamaan; tampilkan sekali
      const fields = h.fields.filter((f) => !(f === "locationRaw" && h.fields.includes("location")));
      return { title: fields.length ? `Mengubah ${fields.map((f) => FIELD_LABELS[f] ?? f).join(", ")}` : "Menyimpan tanpa perubahan" };
    }
    case "status":
      return {
        title: `Status ${h.fromStatus ? LEAD_STATUS_LABELS[h.fromStatus] : "?"} → ${h.toStatus ? LEAD_STATUS_LABELS[h.toStatus] : "?"}`,
        note: h.note,
      };
    default:
      return { title: h.action };
  }
}

function StatusDialog({ lead, to, onClose }: { lead: Lead; to: LeadStatus; onClose: () => void }) {
  const action = STATUS_ACTIONS[to]!;
  const [note, setNote] = useState("");
  const save = useApiMutation({
    fn: () => api<Lead>(`/leads/${lead.id}/status`, { method: "POST", body: { status: to, note } }),
    invalidate: [["leads"]],
    success: `Status lead: ${LEAD_STATUS_LABELS[to]}`,
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={action.title}
      description={action.description}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Kembali
          </Button>
          <Button variant={action.danger ? "danger" : "primary"} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            {action.confirm}
          </Button>
        </>
      }
    >
      <Field label={action.noteLabel}>{(id) => <Textarea id={id} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    </Dialog>
  );
}

function DeleteDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const navigate = useNavigate();
  const del = useApiMutation({
    fn: () => api(`/leads/${lead.id}`, { method: "DELETE" }),
    invalidate: [["leads"]],
    // Detail dan riwayat lead ini masih terpasang sampai pindah ke daftar: menyegarkannya hanya menghasilkan 404
    skipRefetch: [leadQuery(lead.id).queryKey],
    success: "Lead dihapus",
    onSuccess: () => {
      onClose();
      void navigate({ to: "/leads" });
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      dismissOnBackdrop
      title="Hapus lead?"
      description={`Lead "${lead.name}" beserta fotonya dihapus permanen (tetap tercatat di audit log). Untuk calon pelanggan yang tidak jadi, lebih baik pakai Batalkan lead.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(undefined)}>
            Hapus lead
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink">Lead yang sudah dijadwalkan atau terhubung ke work order tidak bisa dihapus.</p>
    </Dialog>
  );
}

function LeadHistory({ leadId }: { leadId: string }) {
  const history = useQuery(leadHistoryQuery(leadId));
  if (history.isPending) return <LoadingState label="Memuat riwayat…" className="py-4" />;
  if (history.isError) return <ErrorBlock error={history.error} onRetry={() => void history.refetch()} />;
  if (history.data.length === 0) return <p className="text-sm text-ink-muted">Belum ada riwayat.</p>;
  return (
    <Timeline
      label="Riwayat lead"
      entries={history.data.map((h) => {
        const { title, note } = historyText(h);
        return {
          key: h.id,
          title,
          body: note ? <span className="text-ink-soft">“{note}”</span> : undefined,
          meta: `${formatDateTime(h.at)} · ${h.actor ?? "sistem"}`,
        };
      })}
    />
  );
}

function LeadDetailView({ lead, scope }: { lead: LeadDetail; scope: LeadScope }) {
  const [form, setForm] = useState(() => leadFormFrom(lead));
  const [statusTo, setStatusTo] = useState<LeadStatus | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [converting, setConverting] = useState(false);
  const { access } = lead;
  const payload = leadPayload(form, scope, lead);
  const dirty = JSON.stringify(payload) !== JSON.stringify(leadPayload(leadFormFrom(lead), scope, lead));
  const final = lead.status === "converted" || lead.status === "rejected" || lead.status === "cancelled";

  const save = useApiMutation({
    fn: () => api<LeadSaved>(`/leads/${lead.id}`, { method: "PATCH", body: payload }),
    invalidate: [["leads"]],
    success: "Perubahan lead disimpan",
  });

  // Satu langkah berikutnya sebagai tombol terisi: konversi (admin); sisanya di "Aksi lain". Menjadwalkan hanya boleh
  // untuk lead baru dengan cakupan semua, dan lead itu selalu bisa dikonversi, jadi "Jadwalkan" tetap di menu.
  const primary = lead.canConvert ? (
    <Button onClick={() => setConverting(true)}>
      {/* ClipboardPlus: membuat work order baru dari lead */}
      <ClipboardPlus className="size-4" aria-hidden /> Konversi ke WO PSB
    </Button>
  ) : null;
  const overflow: MenuEntry[] = [];
  if (access.transitions.includes("scheduled")) overflow.push({ label: "Jadwalkan", onSelect: () => setStatusTo("scheduled") });
  for (const to of ["rejected", "cancelled"] as const) {
    if (access.transitions.includes(to)) overflow.push({ label: STATUS_ACTIONS[to]!.label, destructive: true, onSelect: () => setStatusTo(to) });
  }
  if (access.delete) overflow.push({ label: "Hapus lead", destructive: true, onSelect: () => setDeleting(true) });

  return (
    <Page>
      <PageHeader
        size="display"
        breadcrumb={[
          <Link key="leads" to="/leads">
            Lead & Sales
          </Link>,
        ]}
        title={lead.name}
        meta={
          <>
            <LeadStatusBadge status={lead.status} size="md" />
            <span className="text-sm text-ink-muted">Masuk {formatDateTime(lead.submittedAt)}</span>
          </>
        }
        actions={primary}
        overflowActions={overflow}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Data lead</CardTitle>
              {!access.edit && <StatusTag meta={{ label: "Hanya baca", family: "neutral", glyph: "lock" }} />}
            </CardHeader>
            <CardContent className="space-y-4">
              {!access.edit && (
                <p className="flex items-start gap-2 rounded-control bg-surface-raised px-3 py-2 text-sm text-ink">
                  <StatusGlyph shape="lock" className="mt-1 text-mark-neutral" />
                  {final
                    ? `Lead berstatus ${LEAD_STATUS_LABELS[lead.status]} sudah final, data tidak bisa diubah.`
                    : "Lead ini sudah diproses admin, jadi tidak bisa diubah lagi dari akun sales. Hubungi admin/CS bila ada perubahan."}
                </p>
              )}
              <LeadContactFields form={form} setForm={setForm} disabled={!access.edit} columns={2} />
              <LeadDetailFields form={form} setForm={setForm} scope={scope} disabled={!access.edit} columns={2} />
              {access.edit && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-outline pt-4">
                  {dirty && (
                    <Button variant="outline" onClick={() => setForm(leadFormFrom(lead))}>
                      Batalkan perubahan
                    </Button>
                  )}
                  <Button disabled={!dirty || !canSubmitLead(form)} loading={save.isPending} onClick={() => save.mutate(undefined)}>
                    Simpan perubahan
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Cek coverage</CardTitle>
            </CardHeader>
            <CardContent>
              <CoveragePanel point={form.location.point} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Foto rumah & KTP</CardTitle>
            </CardHeader>
            <CardContent>
              <AttachmentGallery ownerType="lead" ownerId={lead.id} editable emptyText="Belum ada foto rumah / KTP calon pelanggan." />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Riwayat</CardTitle>
            </CardHeader>
            <CardContent>
              <LeadHistory leadId={lead.id} />
            </CardContent>
          </Card>
        </div>

        <Panel as="aside" aria-labelledby="lead-facts" className="space-y-5 lg:sticky lg:top-20 lg:self-start">
          <div>
            <h2 id="lead-facts" className="text-base font-semibold text-ink">
              Ringkasan
            </h2>
            <FactList
              className="mt-2"
              facts={[
                { label: "Sales / closing", value: closingLabel(lead) },
                { label: "Sumber", value: leadSourceLabel(lead.source) },
                { label: "Diubah", value: formatDateTime(lead.updatedAt) },
                ...(lead.convertedCustomerId && lead.status === "converted"
                  ? [
                      {
                        label: "Pelanggan",
                        value: (
                          <Link to="/customers/$customerId" params={{ customerId: lead.convertedCustomerId }} className={TEXT_LINK}>
                            Buka profil pelanggan
                          </Link>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
          {lead.workOrders.length > 0 && (
            <div>
              <h2 className="text-base font-semibold text-ink">Work order</h2>
              <ul className="mt-2 divide-y divide-outline">
                {lead.workOrders.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link to="/work-orders/$woId" params={{ woId: w.id }} className={`${TEXT_LINK} font-mono text-sm`}>
                      {w.code}
                    </Link>
                    <StatusTag meta={{ ...WO_STATUS[w.status]!, label: WO_STATUS_LABELS[w.status] }} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      {statusTo && <StatusDialog lead={lead} to={statusTo} onClose={() => setStatusTo(null)} />}
      {deleting && <DeleteDialog lead={lead} onClose={() => setDeleting(false)} />}
      {converting && <ConvertLeadDialog lead={lead} onClose={() => setConverting(false)} />}
    </Page>
  );
}

export function LeadDetailPage({ leadId }: { leadId: string }) {
  const { scope } = useLeadScope();
  // Role tanpa menu Lead (kasir, NOC, teknisi) melihat ForbiddenState tanpa permintaan 403
  const lead = useQuery({ ...leadQuery(leadId), enabled: Boolean(scope) });

  if (scope === null) {
    return (
      <Page>
        <ForbiddenState page message="Menu Lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner." />
      </Page>
    );
  }
  if (scope === undefined || lead.isPending) {
    return (
      <Page>
        <LoadingState label="Memuat lead…" />
      </Page>
    );
  }
  if (lead.isError) {
    const notFound = lead.error instanceof ApiError && lead.error.status === 404;
    return (
      <Page>
        {notFound ? (
          <EmptyState
            page
            title="Lead tidak ditemukan"
            action={
              <Link to="/leads" className={TEXT_LINK}>
                Kembali ke daftar lead
              </Link>
            }
          >
            Lead mungkin sudah dihapus, atau bukan lead milik Anda.
          </EmptyState>
        ) : (
          <>
            {/* Judul tetap ada saat galat server: satu h1 dan judul tab yang menyebut jenis halaman (gerbang v2a V2A-ERR-H1) */}
            <PageHeader title="Detail lead" />
            <ErrorBlock error={lead.error} onRetry={() => void lead.refetch()} />
          </>
        )}
      </Page>
    );
  }
  // key: form diisi ulang dari data terbaru setelah disimpan / status berubah
  return <LeadDetailView key={lead.data.updatedAt} lead={lead.data} scope={scope} />;
}
