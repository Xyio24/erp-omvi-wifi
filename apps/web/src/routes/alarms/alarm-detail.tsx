/** Detail alarm: ringkasan, penyebab (induk), anak, pelanggan terdampak, tiket, dan ack dengan catatan. */
import { ALARM_SCOPE_LABELS, ONU_STATE_LABELS, type OnuState } from "@omvi/core";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Button, Dialog, ErrorBlock, FactList, Field, FiberPath, LoadingState, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { alarmDetailQuery, type AlarmItem } from "./api";
import { AlarmDuration, AlarmStateTag, AlarmTypeBadge, SeverityBadge, useNow } from "./common";
import { alarmFiberHops } from "./fiber-hops";

/** Kelas tautan kecil di teks/tabel: 44px di pointer kasar tanpa mengubah kepadatan desktop. */
// Kode pendek (6 karakter mono) lebarnya 42px: min-w-11 menjaga sasaran sentuh 44x44 (gerbang v2b F3)
const SMALL_LINK =
  "font-mono text-xs font-medium text-primary-ink hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center";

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
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={ack.isPending} onClick={() => ack.mutate(undefined)}>
            Ack alarm
          </Button>
        </>
      }
    >
      <Field label="Catatan (opsional)" hint="Mis. teknisi sudah berangkat, menunggu listrik PLN pulih. Alarm tetap terbuka sampai pulih.">
        {(id, describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
    </Dialog>
  );
}

export function TicketLink({ ticket }: { ticket: AlarmItem["ticket"] }) {
  if (!ticket) return <span className="text-ink-muted">–</span>;
  return (
    <Link to="/tickets/$ticketId" params={{ ticketId: ticket.id }} className={SMALL_LINK}>
      {ticket.code ?? "Tiket"}
    </Link>
  );
}

function ChildRow({ a, now }: { a: AlarmItem; now: number }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <SeverityBadge severity={a.severity} />
      <span className="min-w-0 flex-1 truncate font-medium text-ink">{a.title}</span>
      {a.clearedAt ? <AlarmStateTag clearedAt={a.clearedAt} ackAt={a.ackAt} /> : null}
      <span className="text-xs text-ink-muted tabular-nums">
        <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
      </span>
    </li>
  );
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section>
      {/* Judul dialog h2, jadi bagian di dalamnya h3 */}
      <h3 className="mb-1.5 text-sm font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function AlarmFiberPath({ alarm, parent }: { alarm: AlarmItem; parent: AlarmItem | null }) {
  const hops = alarmFiberHops(alarm, parent);
  if (hops.length === 0) return null;
  return <FiberPath hops={hops} tone="danger" />;
}

export function AlarmDetailDialog({ alarmId, onClose }: { alarmId: string | null; onClose: () => void }) {
  const q = useQuery({ ...alarmDetailQuery(alarmId ?? ""), enabled: alarmId !== null });
  const now = useNow();
  const [acking, setAcking] = useState(false);
  const a = q.data?.alarm;
  return (
    <Dialog
      open={alarmId !== null}
      onClose={onClose}
      dismissOnBackdrop
      size="lg"
      title={a?.title ?? "Detail alarm"}
      description={a ? `${ALARM_SCOPE_LABELS[a.scopeType]}${a.scopeLabel ? ` ${a.scopeLabel}` : ""}` : undefined}
    >
      {q.isPending ? (
        <LoadingState label="Memuat detail alarm…" />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={q.data.alarm.severity} size="md" />
            <AlarmStateTag
              clearedAt={q.data.alarm.clearedAt}
              ackAt={q.data.alarm.ackAt}
              label={q.data.alarm.clearedAt ? `Pulih ${formatDateTime(q.data.alarm.clearedAt)}` : undefined}
            />
            <AlarmTypeBadge type={q.data.alarm.type} />
          </div>
          {q.data.alarm.detail && <p className="text-ink">{q.data.alarm.detail}</p>}
          {/* Hop yang gagal tampil merah (rencana bagian 4); hanya hop dari data nyata. */}
          <AlarmFiberPath alarm={q.data.alarm} parent={q.data.parent} />
          <FactList
            facts={[
              { label: "Mulai", value: formatDateTime(q.data.alarm.startedAt) },
              { label: "Durasi", value: <AlarmDuration startedAt={q.data.alarm.startedAt} clearedAt={q.data.alarm.clearedAt} now={now} /> },
              { label: "Pelanggan terdampak", value: q.data.alarm.scopeType === "router" ? "tidak diketahui" : q.data.alarm.affectedCount },
              { label: "Tiket", value: <TicketLink ticket={q.data.alarm.ticket} /> },
              ...(q.data.alarm.ackAt
                ? [
                    {
                      label: "Ack",
                      value: `${formatDateTime(q.data.alarm.ackAt)} oleh ${q.data.alarm.ackByName ?? "–"}${q.data.alarm.ackNote ? `: ${q.data.alarm.ackNote}` : ""}`,
                    },
                  ]
                : []),
            ]}
          />

          {q.data.parent && (
            <Section title="Bagian dari alarm">
              <ul className="divide-y divide-outline rounded-control border border-outline px-3">
                <ChildRow a={q.data.parent} now={now} />
              </ul>
            </Section>
          )}

          {q.data.children.length > 0 && (
            <Section title={`Alarm di bawahnya (${q.data.children.length})`}>
              <ul className="max-h-56 divide-y divide-outline overflow-y-auto rounded-control border border-outline px-3" tabIndex={0} aria-label="Alarm di bawahnya">
                {q.data.children.map((c) => (
                  <ChildRow key={c.id} a={c} now={now} />
                ))}
              </ul>
            </Section>
          )}

          <Section
            title={
              <>
                Pelanggan di bawah lingkup ini ({q.data.affectedTotal}
                {q.data.affectedTotal > q.data.affectedCustomers.length ? `, ${q.data.affectedCustomers.length} teratas` : ""})
              </>
            }
          >
            {q.data.affectedCustomers.length === 0 ? (
              <p className="text-ink-muted">Tidak ada pelanggan aktif di bawah lingkup ini.</p>
            ) : (
              <ul className="max-h-64 divide-y divide-outline overflow-y-auto rounded-control border border-outline px-3" tabIndex={0} aria-label="Pelanggan terdampak">
                {q.data.affectedCustomers.map((c) => (
                  <li key={c.subscriptionId} className="flex flex-wrap items-center gap-x-3 py-1.5">
                    <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className={SMALL_LINK}>
                      {c.code}
                    </Link>
                    {/* basis-40: nama punya dasar lebar sendiri, jadi baris membungkus (status turun) dan nama tidak diperas jadi "Pe..." */}
                    <span className="min-w-0 flex-1 basis-40 truncate text-ink">{c.name}</span>
                    {c.odpCode && <span className="font-mono text-xs text-ink-muted">{c.odpCode}</span>}
                    <span className="text-xs text-ink-muted">{c.state ? (ONU_STATE_LABELS[c.state as OnuState] ?? c.state) : "status ONU belum ada"}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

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
