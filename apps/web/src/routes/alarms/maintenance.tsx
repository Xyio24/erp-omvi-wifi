/** Pemeliharaan terencana: menahan tiket otomatis & notifikasi untuk alarm di lingkup tertentu (dan di bawahnya). */
import { ALARM_SCOPE_LABELS, type AlarmScopeType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2, Wrench } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { maintenanceQuery } from "./api";

const SCOPES = ["odp", "rk", "pon", "olt", "router"] as const;

/** "2026-12-14T08:00" (datetime-local, zona perangkat) -> ISO dengan offset. */
const toIso = (local: string) => new Date(local).toISOString();

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function NewWindow({ onDone }: { onDone: () => void }) {
  const [scopeType, setScopeType] = useState<(typeof SCOPES)[number]>("odp");
  const [scopeId, setScopeId] = useState("");
  const [startsAt, setStartsAt] = useState(() => toLocalInput(new Date()));
  const [endsAt, setEndsAt] = useState(() => toLocalInput(new Date(Date.now() + 2 * 3_600_000)));
  const [reason, setReason] = useState("");
  const scopes = useQuery({
    queryKey: ["alarms", "scopes", scopeType],
    queryFn: () => api<{ items: { id: string; label: string }[] }>(`/alarms/scopes?scopeType=${scopeType}`),
  });
  const create = useApiMutation({
    fn: () => api("/alarms/maintenance", { method: "POST", body: { scopeType, scopeId, startsAt: toIso(startsAt), endsAt: toIso(endsAt), reason } }),
    invalidate: [["alarms", "maintenance"]],
    success: "Pemeliharaan terencana disimpan",
    onSuccess: () => {
      setReason("");
      setScopeId("");
      onDone();
    },
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Jadwalkan pemeliharaan</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Selama jendela ini berlaku, alarm di lingkup tersebut (dan di bawahnya) tidak membuat tiket otomatis maupun pesan ke grup NOC. Alarm tetap tercatat.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="Jenis lingkup">
          {(id) => (
            <Select
              id={id}
              value={scopeType}
              onChange={(e) => {
                setScopeType(e.target.value as (typeof SCOPES)[number]);
                setScopeId("");
              }}
            >
              {SCOPES.map((s) => (
                <option key={s} value={s}>
                  {ALARM_SCOPE_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={ALARM_SCOPE_LABELS[scopeType]}>
          {(id) => (
            <Select id={id} value={scopeId} onChange={(e) => setScopeId(e.target.value)} disabled={scopes.isPending}>
              <option value="">Pilih…</option>
              {(scopes.data?.items ?? []).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Mulai">{(id) => <Input id={id} type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />}</Field>
        <Field label="Selesai" hint="Maksimal 14 hari.">
          {(id) => <Input id={id} type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />}
        </Field>
        <Field label="Alasan" className="sm:col-span-2">
          {(id) => <Input id={id} maxLength={300} placeholder="Mis. penggantian splitter RK" value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <div className="flex justify-end sm:col-span-2">
          <Button size="sm" disabled={!scopeId || reason.trim().length < 3} loading={create.isPending} onClick={() => create.mutate(undefined)}>
            <Plus className="size-3.5" /> Simpan
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function MaintenancePanel() {
  const q = useQuery(maintenanceQuery);
  const cancel = useApiMutation({
    fn: (id: string) => api(`/alarms/maintenance/${id}`, { method: "DELETE" }),
    invalidate: [["alarms", "maintenance"]],
    success: "Pemeliharaan dibatalkan",
  });
  return (
    <div className="space-y-4">
      <NewWindow onDone={() => void q.refetch()} />
      {q.isPending ? (
        <LoadingBlock />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <EmptyState icon={<Wrench className="size-8" />} title="Tidak ada pemeliharaan terjadwal" />
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {q.data.items.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <div className="min-w-[12rem] flex-1">
                  <p className="font-medium text-slate-900">
                    {ALARM_SCOPE_LABELS[m.scopeType as AlarmScopeType]} {m.scopeLabel ?? ""}
                    {m.active ? <Badge tone="amber" className="ml-2">Sedang berlaku</Badge> : <Badge tone="slate" className="ml-2">Terjadwal</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatDateTime(m.startsAt)} – {formatDateTime(m.endsAt)} · {m.reason}
                  </p>
                </div>
                <Button variant="outline" size="sm" loading={cancel.isPending && cancel.variables === m.id} onClick={() => cancel.mutate(m.id)}>
                  <Trash2 className="size-3.5" /> Batalkan
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
