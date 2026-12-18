/** Dialog "Tiket baru": dari profil pelanggan (pelanggan terkunci) atau mandiri (cari pelanggan). */
import { TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_CHANNEL_LABELS, TICKET_MANUAL_CHANNELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type TicketCategory, type TicketChannel, type TicketPriority } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { mapQuery } from "../../components/board/query-helpers";
import { Button, Checkbox, Dialog, ErrorState, Field, Input, LoadingState, QuerySelect, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { customerQuery, TICKET_KEYS, ticketOptionsQuery, useApiMutation } from "../../lib/queries";
import type { TicketDetail } from "../../lib/types";
import { CustomerPicker } from "../finance/shared";
import { STATUS_LABELS } from "../customers/shared";

/** Hasil antrean pesan konfirmasi ke pelanggan sebagai toast (mode manual: arahkan ke detail tiket). */
export function toastNotify(n: TicketDetail["notify"] | undefined, doneLabel: string) {
  if (!n) return;
  if (n.ok) toast.success(`${doneLabel} diantrekan; kirim lewat tab Pesan di detail tiket bila mode manual`);
  else toast.warning(`Pesan ke pelanggan belum dibuat: ${n.error ?? "gagal"}`);
}

export function NewTicketDialog({
  onClose,
  customerId: fixedCustomerId,
  customerLabel,
}: {
  onClose: () => void;
  /** Pelanggan terkunci (dari profil pelanggan). */
  customerId?: string;
  customerLabel?: string;
}) {
  const navigate = useNavigate();
  const options = useQuery(ticketOptionsQuery);
  const [customerId, setCustomerId] = useState(fixedCustomerId ?? "");
  const [customerText, setCustomerText] = useState(customerLabel ?? "");
  const [subscriptionId, setSubscriptionId] = useState("");
  const [channel, setChannel] = useState<TicketChannel>("telepon");
  const [category, setCategory] = useState<TicketCategory>("internet_mati");
  const [priority, setPriority] = useState<TicketPriority>("normal");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState("");
  const [notify, setNotify] = useState(true);

  const profile = useQuery({ ...customerQuery(customerId), enabled: Boolean(customerId) });
  const subs = (profile.data?.subscriptions ?? []).filter((s) => s.status !== "terminated");
  const effectiveSub = subscriptionId || (subs.length > 1 ? (subs.find((s) => s.isMain)?.id ?? "") : "");
  const slaHours = options.data?.slaHours[priority];

  const save = useApiMutation({
    fn: () =>
      api<TicketDetail>("/tickets", {
        method: "POST",
        body: {
          customerId: customerId || null,
          subscriptionId: effectiveSub || null,
          channel,
          category,
          priority,
          subject,
          description: description || null,
          assigneeStaffId: assignee || null,
          notifyCustomer: notify,
        },
      }),
    invalidate: TICKET_KEYS,
    success: (t) => `Tiket ${t.code} dibuat`,
    onSuccess: (t) => {
      toastNotify(t.notify, "Pesan konfirmasi");
      onClose();
      void navigate({ to: "/tickets/$ticketId", params: { ticketId: t.id } });
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title="Tiket baru"
      description="Catat keluhan pelanggan. Target penyelesaian dihitung dari prioritas (24 jam sehari)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={subject.trim().length < 3} loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Buat tiket
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Pelanggan" hint="Kosongkan bila penelepon belum dikenali; tiket tanpa pelanggan tidak bisa dibuatkan WO.">
          {(id) =>
            fixedCustomerId ? (
              customerLabel || profile.data ? (
                <p id={id} className="rounded-control bg-surface-raised px-3 py-2.5 text-sm text-ink">
                  {customerLabel ?? `${profile.data!.customer.code} · ${profile.data!.customer.name}`}
                </p>
              ) : profile.isError ? (
                <ErrorState title="Data pelanggan gagal dimuat" error={profile.error} onRetry={() => void profile.refetch()} />
              ) : (
                <LoadingState label="Memuat pelanggan…" className="py-3" />
              )
            ) : (
              <CustomerPicker
                id={id}
                value={customerId}
                label={customerText}
                onChange={(cid, label) => {
                  setCustomerId(cid);
                  setCustomerText(label);
                  setSubscriptionId("");
                }}
              />
            )
          }
        </Field>

        {customerId && subs.length > 1 && (
          <Field label="Layanan yang bermasalah">
            {(id) => (
              <Select id={id} value={effectiveSub} onChange={(e) => setSubscriptionId(e.target.value)}>
                {subs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.package?.name ?? "–"} · {s.topology.odpCode ?? "–"} port {s.topology.portNo ?? "–"} · {STATUS_LABELS[s.status]}
                    {s.isMain ? " (utama)" : ""}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Saluran">
            {(id) => (
              <Select id={id} value={channel} onChange={(e) => setChannel(e.target.value as TicketChannel)}>
                {TICKET_MANUAL_CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {TICKET_CHANNEL_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Kategori">
            {(id) => (
              <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
                {TICKET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {TICKET_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Prioritas" hint={slaHours ? `Target selesai ${slaHours} jam` : undefined}>
            {(id) => (
              <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>
                {TICKET_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {TICKET_PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>

        <Field label="Subjek">{(id) => <Input id={id} value={subject} maxLength={160} placeholder="mis. Internet mati sejak pagi" onChange={(e) => setSubject(e.target.value)} />}</Field>
        <Field label="Keterangan">{(id) => <Textarea id={id} rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>

        <Field label="Penanggung jawab (opsional)">
          {(id) => (
            <QuerySelect
              id={id}
              query={mapQuery(options, (o) => o.handlers)}
              placeholder="Belum ditentukan"
              emptyLabel="Belum ada pegawai penanggung jawab"
              optionValue={(h) => h.id}
              optionLabel={(h) => h.name}
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
            />
          )}
        </Field>

        {customerId && <Checkbox checked={notify} onChange={(e) => setNotify(e.target.checked)} label="Antrekan pesan konfirmasi ke pelanggan (WhatsApp)" />}
      </div>
    </Dialog>
  );
}
