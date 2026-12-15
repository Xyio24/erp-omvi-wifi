/** Detail alarm: ringkasan, penyebab (induk), anak, pelanggan terdampak, tiket, dan ack dengan catatan. */
import { ALARM_SCOPE_LABELS, ONU_STATE_LABELS, type OnuState } from "@omvi/core";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, Dialog, ErrorBlock, Field, LoadingBlock, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { alarmDetailQuery, type AlarmItem } from "./api";
import { AlarmDuration, AlarmTypeBadge, SeverityBadge, useNow } from "./common";

export function AckDialog({ alarm, open, onClose }: { alarm: AlarmItem; open: boolean; onClose: () => void }) {
  const [note, setNote] = useState("");
  const ack = useApiMutation({
    fn: () => api(`/alarms/${alarm.id}/ack`, { method: "POST", body: note.trim() ? { note: note.trim() } : {} }),
    invalidate: [["alarms"]],
    success: "Alarm di-ack",
    onSuccess: () => {
      setNote("");
      onClose();
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Ack alarm"
      description={alarm.title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button loading={ack.isPending} onClick={() => ack.mutate(undefined)}>
            Ack
          </Button>
        </>
      }
    >
      <Field label="Catatan (opsional)" hint="Mis. teknisi sudah berangkat, menunggu listrik PLN pulih. Alarm tetap terbuka sampai pulih.">
        {(id) => <Textarea id={id} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
    </Dialog>
  );
}

export function TicketLink({ ticket }: { ticket: AlarmItem["ticket"] }) {
  if (!ticket) return <span className="text-slate-400">–</span>;
  return (
    <Link to="/tickets/$ticketId" params={{ ticketId: ticket.id }} className="font-mono text-xs font-medium text-brand-700 hover:underline">
      {ticket.code ?? "Tiket"}
    </Link>
  );
}

function ChildRow({ a, now }: { a: AlarmItem; now: number }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <SeverityBadge severity={a.severity} />
      <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{a.title}</span>
      {a.clearedAt ? <Badge tone="green">Pulih</Badge> : null}
      <span className="text-xs text-slate-500">
        <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
      </span>
    </li>
  );
}

export function AlarmDetailDialog({ alarmId, onClose }: { alarmId: string | null; onClose: () => void }) {
  const q = useQuery({ ...alarmDetailQuery(alarmId ?? ""), enabled: alarmId !== null });
  const now = useNow();
  const [acking, setAcking] = useState(false);
  const a = q.data?.alarm;
  return (
    <Dialog open={alarmId !== null} onClose={onClose} size="lg" title={a?.title ?? "Detail alarm"} description={a ? `${ALARM_SCOPE_LABELS[a.scopeType]}${a.scopeLabel ? ` ${a.scopeLabel}` : ""}` : undefined}>
      {q.isPending ? (
        <LoadingBlock />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={q.data.alarm.severity} />
            <AlarmTypeBadge type={q.data.alarm.type} />
            {q.data.alarm.clearedAt ? <Badge tone="green">Pulih {formatDateTime(q.data.alarm.clearedAt)}</Badge> : <Badge tone="red">Aktif</Badge>}
            {q.data.alarm.ackAt && <Badge tone="blue">Di-ack</Badge>}
          </div>
          {q.data.alarm.detail && <p className="text-slate-600">{q.data.alarm.detail}</p>}
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">Mulai</dt>
              <dd>{formatDateTime(q.data.alarm.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Durasi</dt>
              <dd>
                <AlarmDuration startedAt={q.data.alarm.startedAt} clearedAt={q.data.alarm.clearedAt} now={now} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Pelanggan terdampak</dt>
              <dd>{q.data.alarm.scopeType === "router" ? "tidak diketahui" : q.data.alarm.affectedCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Tiket</dt>
              <dd>
                <TicketLink ticket={q.data.alarm.ticket} />
              </dd>
            </div>
            {q.data.alarm.ackAt && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-slate-500">Ack</dt>
                <dd>
                  {formatDateTime(q.data.alarm.ackAt)} oleh {q.data.alarm.ackByName ?? "–"}
                  {q.data.alarm.ackNote ? ` — ${q.data.alarm.ackNote}` : ""}
                </dd>
              </div>
            )}
          </dl>

          {q.data.parent && (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Bagian dari alarm</h4>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3">
                <ChildRow a={q.data.parent} now={now} />
              </ul>
            </section>
          )}

          {q.data.children.length > 0 && (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Alarm di bawahnya ({q.data.children.length})</h4>
              <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 px-3">
                {q.data.children.map((c) => (
                  <ChildRow key={c.id} a={c} now={now} />
                ))}
              </ul>
            </section>
          )}

          <section>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Pelanggan di bawah lingkup ini ({q.data.affectedTotal}
              {q.data.affectedTotal > q.data.affectedCustomers.length ? `, ${q.data.affectedCustomers.length} teratas` : ""})
            </h4>
            {q.data.affectedCustomers.length === 0 ? (
              <p className="text-slate-500">Tidak ada pelanggan aktif di bawah lingkup ini.</p>
            ) : (
              <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 px-3">
                {q.data.affectedCustomers.map((c) => (
                  <li key={c.subscriptionId} className="flex flex-wrap items-center gap-x-3 py-1.5">
                    <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className="font-mono text-xs font-medium text-brand-700 hover:underline">
                      {c.code}
                    </Link>
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    {c.odpCode && <span className="text-xs text-slate-500">{c.odpCode}</span>}
                    <span className="text-xs text-slate-500">{c.state ? (ONU_STATE_LABELS[c.state as OnuState] ?? c.state) : "status ONU belum ada"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {!q.data.alarm.clearedAt && !q.data.alarm.ackAt && (
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => setAcking(true)}>
                Ack alarm
              </Button>
              <AckDialog alarm={q.data.alarm} open={acking} onClose={() => setAcking(false)} />
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
