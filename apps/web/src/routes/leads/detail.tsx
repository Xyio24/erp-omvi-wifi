/**
 * Detail lead: ubah data, cek coverage, ubah status (jadwalkan/tolak/batalkan), riwayat.
 * Konversi lead -> pelanggan + WO PSB lewat dialog (admin); WO terhubung tampil di kartu samping.
 */
import { LEAD_STATUS_LABELS, type LeadScope, type LeadStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Ban, CalendarCheck, ClipboardPlus, CircleX, Handshake, History, Lock, Save, Trash2, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  LoadingBlock,
  Spinner,
  Textarea,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { leadHistoryQuery, leadQuery, useApiMutation } from "../../lib/queries";
import type { Lead, LeadDetail, LeadHistoryEntry, LeadSaved } from "../../lib/types";
import { ConvertLeadDialog } from "../work-orders/convert-dialog";
import { WoStatusBadge } from "../work-orders/shared";
import { CoveragePanel } from "./coverage-panel";
import { canSubmitLead, LeadContactFields, LeadDetailFields, leadFormFrom, leadPayload } from "./lead-fields";
import { closingLabel, formatDateTime, LeadSourceBadge, LeadStatusBadge, useLeadScope } from "./shared";

const STATUS_ACTIONS: Partial<Record<LeadStatus, { label: string; icon: LucideIcon; title: string; description: string; noteLabel: string; danger?: boolean }>> = {
  scheduled: {
    label: "Jadwalkan",
    icon: CalendarCheck,
    title: "Jadwalkan pemasangan",
    description: "Lead diteruskan untuk dijadwalkan PSB. Setelah ini sales tidak bisa mengubah lead lagi.",
    noteLabel: "Catatan jadwal (opsional)",
  },
  rejected: {
    label: "Tolak",
    icon: CircleX,
    title: "Tolak lead",
    description: "Mis. di luar jangkauan ODP atau data tidak valid. Status final, tidak bisa dibuka lagi.",
    noteLabel: "Alasan penolakan",
    danger: true,
  },
  cancelled: {
    label: "Batalkan",
    icon: Ban,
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
            {action.label}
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
      title="Hapus lead?"
      description={`Lead "${lead.name}" beserta fotonya dihapus permanen (tetap tercatat di audit log). Untuk calon pelanggan yang tidak jadi, lebih baik pakai Batalkan.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(undefined)}>
            Hapus
          </Button>
        </>
      }
    >
      <p className="text-sm text-slate-600">Lead yang sudah dijadwalkan atau terhubung ke work order tidak bisa dihapus.</p>
    </Dialog>
  );
}

function LeadHistory({ leadId }: { leadId: string }) {
  const history = useQuery(leadHistoryQuery(leadId));
  if (history.isPending) return <Spinner />;
  if (history.isError) return <p className="text-sm text-red-600">Gagal memuat riwayat.</p>;
  if (history.data.length === 0) return <p className="text-sm text-slate-500">Belum ada riwayat.</p>;
  return (
    <ol className="space-y-3">
      {history.data.map((h) => {
        const { title, note } = historyText(h);
        return (
          <li key={h.id} className="border-l-2 border-slate-200 pl-3 text-sm">
            <p className="text-slate-800">{title}</p>
            {note && <p className="mt-0.5 whitespace-pre-line text-xs text-slate-600">“{note}”</p>}
            <p className="mt-0.5 text-xs text-slate-400">
              {formatDateTime(h.at)} · {h.actor ?? "sistem"}
            </p>
          </li>
        );
      })}
    </ol>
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

  return (
    <Page>
      <Link to="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-700">
        <ArrowLeft className="size-4" /> Semua lead
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{lead.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <LeadStatusBadge status={lead.status} />
            <LeadSourceBadge source={lead.source} />
            <span>Masuk {formatDateTime(lead.submittedAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {access.transitions.map((to) => {
            const a = STATUS_ACTIONS[to];
            if (!a) return null;
            return (
              <Button key={to} variant={a.danger ? "outline" : "primary"} onClick={() => setStatusTo(to)}>
                <a.icon className="size-4" /> {a.label}
              </Button>
            );
          })}
          {lead.canConvert && (
            <Button onClick={() => setConverting(true)}>
              <ClipboardPlus className="size-4" /> Konversi ke WO PSB
            </Button>
          )}
          {access.delete && (
            <Button variant="ghost" onClick={() => setDeleting(true)} title="Hapus lead" aria-label="Hapus lead">
              <Trash2 className="size-4 text-red-600" />
            </Button>
          )}
        </div>
      </div>


      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Data lead</CardTitle>
              {!access.edit && (
                <Badge tone="slate">
                  <Lock className="size-3" /> Hanya baca
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {!access.edit && (
                <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  {final
                    ? `Lead berstatus ${LEAD_STATUS_LABELS[lead.status]} sudah final, data tidak bisa diubah.`
                    : "Lead ini sudah diproses admin, jadi tidak bisa diubah lagi dari akun sales. Hubungi admin/CS bila ada perubahan."}
                </p>
              )}
              <LeadContactFields form={form} setForm={setForm} disabled={!access.edit} columns={2} />
              <LeadDetailFields form={form} setForm={setForm} scope={scope} disabled={!access.edit} columns={2} />
              {access.edit && (
                <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                  {dirty && (
                    <Button variant="outline" onClick={() => setForm(leadFormFrom(lead))}>
                      Batalkan perubahan
                    </Button>
                  )}
                  <Button disabled={!dirty || !canSubmitLead(form)} loading={save.isPending} onClick={() => save.mutate(undefined)}>
                    <Save className="size-4" /> Simpan
                  </Button>
                </div>
              )}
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
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Cek coverage</CardTitle>
            </CardHeader>
            <CardContent>
              <CoveragePanel point={form.location.point} />
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Sales / closing</span>
                <span className="text-right font-medium text-slate-800">{closingLabel(lead)}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Diubah</span>
                <span className="text-right text-slate-700">{formatDateTime(lead.updatedAt)}</span>
              </div>
              {lead.convertedCustomerId && lead.status === "converted" && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Pelanggan</span>
                  <Badge tone="green">Sudah jadi pelanggan</Badge>
                </div>
              )}
            </CardContent>
          </Card>

          {lead.workOrders.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Work order</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {lead.workOrders.map((w) => (
                  <Link key={w.id} to="/work-orders/$woId" params={{ woId: w.id }} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm hover:border-brand-300">
                    <span className="font-mono text-xs font-semibold">{w.code}</span>
                    <WoStatusBadge status={w.status} />
                  </Link>
                ))}
                {lead.convertedCustomerId && (
                  <Link to="/customers/$customerId" params={{ customerId: lead.convertedCustomerId }} className="block text-sm text-brand-700 hover:underline">
                    Buka profil pelanggan
                  </Link>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-2">
                <History className="size-4" /> Riwayat
              </CardTitle>
            </CardHeader>
            <CardContent>
              <LeadHistory leadId={lead.id} />
            </CardContent>
          </Card>
        </div>
      </div>

      {statusTo && <StatusDialog lead={lead} to={statusTo} onClose={() => setStatusTo(null)} />}
      {deleting && <DeleteDialog lead={lead} onClose={() => setDeleting(false)} />}
      {converting && <ConvertLeadDialog lead={lead} onClose={() => setConverting(false)} />}
    </Page>
  );
}

export function LeadDetailPage({ leadId }: { leadId: string }) {
  const lead = useQuery(leadQuery(leadId));
  const { scope } = useLeadScope();

  if (lead.isPending || scope === undefined) {
    return (
      <Page>
        <LoadingBlock />
      </Page>
    );
  }
  if (lead.isError || scope === null) {
    return (
      <Page>
        {lead.isError && !(lead.error instanceof ApiError && lead.error.status === 404) ? (
          <ErrorBlock error={lead.error} onRetry={() => void lead.refetch()} />
        ) : lead.isError ? (
          <EmptyState icon={<Handshake className="size-8" />} title="Lead tidak ditemukan">
            Lead mungkin sudah dihapus, atau bukan lead milik Anda.
          </EmptyState>
        ) : (
          <EmptyState icon={<Handshake className="size-8" />} title="Tidak punya akses">
            Menu Lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner.
          </EmptyState>
        )}
        <Link to="/leads" className="mt-4 inline-block text-sm text-brand-700 hover:underline">
          Kembali ke daftar lead
        </Link>
      </Page>
    );
  }
  // key: form diisi ulang dari data terbaru setelah disimpan / status berubah
  return <LeadDetailView key={lead.data.updatedAt} lead={lead.data} scope={scope} />;
}
