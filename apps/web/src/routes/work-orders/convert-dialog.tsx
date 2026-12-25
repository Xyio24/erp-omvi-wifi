/**
 * Dialog konversi lead -> PSB: area -> ODP (port kosong) -> port, paket, teknisi, tanggal.
 * Satu permintaan membuat pelanggan + layanan "Menunggu pasang" + WO PSB (ditugaskan & dikirim ke grup).
 */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { mapQuery } from "../../components/board/query-helpers";
import { Button, Dialog, Field, Input, QuerySelect, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { packagesQuery, useApiMutation, WO_KEYS } from "../../lib/queries";
import type { ConvertLeadResult, Lead } from "../../lib/types";
import { emptyPortSelection, OdpPortPicker } from "../customers/odp-port-picker";
import { TechnicianPicker } from "./new";

export function ConvertLeadDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const navigate = useNavigate();
  const packages = useQuery(packagesQuery);
  const [port, setPort] = useState(emptyPortSelection);
  const [packageId, setPackageId] = useState(lead.packageId ?? "");
  const [technicianIds, setTechnicianIds] = useState<string[]>([]);
  const [date, setDate] = useState(lead.requestedInstallDate ?? todayLocal());
  const [notes, setNotes] = useState("");

  const convert = useApiMutation({
    fn: () =>
      api<ConvertLeadResult>(`/leads/${lead.id}/convert`, {
        method: "POST",
        body: {
          odpPortId: port.odpPortId,
          packageId,
          technicianIds,
          leadTechnicianId: technicianIds[0] ?? null,
          scheduledDate: date,
          notes: notes.trim() || null,
        },
      }),
    invalidate: WO_KEYS,
    success: (r) => `Lead dikonversi: pelanggan ${r.customer.code}, ${r.workOrder.code}`,
    onSuccess: (r) => {
      const d = r.dispatch;
      if (d && !d.ok) toast.warning(d.skipped ? "WO belum dikirim ke grup (kirim otomatis dimatikan)" : `WO belum terkirim ke grup teknisi: ${d.error}`);
      for (const w of r.warnings) toast.warning(w);
      onClose();
      void navigate({ to: "/work-orders/$woId", params: { woId: r.workOrder.id } });
    },
  });

  const ready = Boolean(port.odpPortId && packageId && technicianIds.length > 0 && date);

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Konversi ke WO PSB"
      description={`Membuat pelanggan "${lead.name}" (status Menunggu pasang), memesan port ODP, dan membuat work order pasang baru untuk teknisi.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!ready} loading={convert.isPending} onClick={() => convert.mutate(undefined)}>
            Konversi & tugaskan
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <OdpPortPicker value={port} onChange={setPort} location={lead.location} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Paket" hint={lead.packageInterest ? `Minat sales: ${lead.packageInterest}` : undefined}>
            {(id, describedBy) => (
              <QuerySelect
                id={id}
                aria-describedby={describedBy}
                query={mapQuery(packages, (list) => list.filter((p) => p.active || p.id === packageId))}
                placeholder="Pilih paket"
                emptyLabel="Belum ada paket aktif"
                optionValue={(p) => p.id}
                optionLabel={(p) => `${p.name} · ${formatRupiah(p.price)}`}
                value={packageId}
                onChange={(e) => setPackageId(e.target.value)}
              />
            )}
          </Field>
          <Field label="Tanggal pasang">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium text-ink">Teknisi</legend>
          <TechnicianPicker value={technicianIds} onChange={setTechnicianIds} />
        </fieldset>
        <Field label="Catatan untuk teknisi (opsional)">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
