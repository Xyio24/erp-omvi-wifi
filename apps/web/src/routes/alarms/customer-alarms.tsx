/** Bagian alarm di profil pelanggan (tab Jaringan): alarm ONU sendiri, penyebab di atasnya, dan riwayat terakhir. */
import { ALARM_SCOPE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Siren } from "lucide-react";
import { Badge, Card, CardContent, CardHeader, CardTitle } from "../../components/ui";
import { formatDateTime } from "../../lib/utils";
import { subscriptionAlarmsQuery, type AlarmItem } from "./api";
import { AlarmDuration, SeverityBadge, useNow } from "./common";

function Line({ a, now }: { a: AlarmItem; now: number }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <SeverityBadge severity={a.severity} />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-slate-800">{a.title}</span>
        <span className="block text-xs text-slate-500">
          {ALARM_SCOPE_LABELS[a.scopeType]}
          {a.scopeLabel ? ` ${a.scopeLabel}` : ""} · mulai {formatDateTime(a.startedAt)}
          {a.clearedAt ? ` · pulih ${formatDateTime(a.clearedAt)}` : ""}
        </span>
      </span>
      <span className="text-xs text-slate-600">
        <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
      </span>
    </li>
  );
}

/** Tersembunyi untuk role tanpa akses alarm (API menjawab 403) dan saat belum ada alarm sama sekali. */
export function CustomerAlarmsSection({ subscriptionId }: { subscriptionId: string }) {
  const q = useQuery(subscriptionAlarmsQuery(subscriptionId));
  const now = useNow();
  if (!q.data) return null;
  const { active, upstream, recent } = q.data;
  if (active.length === 0 && upstream.length === 0 && recent.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Siren className="size-4 text-slate-500" /> Alarm jaringan
          {active.length > 0 ? <Badge tone="red">{active.length} aktif</Badge> : <Badge tone="green">Normal</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {upstream.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Gangguan di atas pelanggan ini: {upstream.map((u) => u.title).join(" → ")}. Pelanggan lain di bawah lingkup yang sama ikut terdampak.
          </div>
        )}
        {active.length > 0 && <ul className="divide-y divide-slate-100">{active.map((a) => <Line key={a.id} a={a} now={now} />)}</ul>}
        {recent.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Riwayat terakhir</p>
            <ul className="divide-y divide-slate-100">{recent.map((a) => <Line key={a.id} a={a} now={now} />)}</ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
