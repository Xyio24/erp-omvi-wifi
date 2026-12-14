/**
 * Dialog konversi lead -> PSB: area -> ODP (port kosong) -> port, paket, teknisi, tanggal.
 * Satu permintaan membuat pelanggan + layanan "Menunggu pasang" + WO PSB (ditugaskan & dikirim ke grup).
 */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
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
            {(id) => (
              <Select id={id} value={packageId} onChange={(e) => setPackageId(e.target.value)}>
                <option value="">— pilih paket —</option>
                {(packages.data ?? [])
                  .filter((p) => p.active || p.id === packageId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {formatRupiah(p.price)}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Tanggal pasang">{(id) => <Input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-slate-700">Teknisi</p>
          <TechnicianPicker value={technicianIds} onChange={setTechnicianIds} />
        </div>
        <Field label="Catatan untuk teknisi (opsional)">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
