/**
 * Bagian alarm di profil pelanggan (tab Jaringan): alarm ONU sendiri, penyebab di atasnya, dan riwayat terakhir.
 * Hanya untuk peran yang boleh membaca alarm (owner, super admin, admin, NOC); peran lain tidak memanggil API
 * (tidak ada 403) dan bagian ini tidak tampil. Keadaan memuat, galat (dengan "Coba lagi"), dan kosong selalu tampil.
 */
import { ALARM_SCOPE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle, ErrorBlock, LoadingState, StatusGlyph, StatusTag } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { canViewAlarms, subscriptionAlarmsQuery, type AlarmItem } from "./api";
import { AlarmDuration, SeverityBadge, useNow } from "./common";

function Line({ a, now }: { a: AlarmItem; now: number }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <SeverityBadge severity={a.severity} />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-ink">{a.title}</span>
        <span className="block text-xs text-ink-muted">
          {ALARM_SCOPE_LABELS[a.scopeType]}
          {a.scopeLabel ? ` ${a.scopeLabel}` : ""} · mulai {formatDateTime(a.startedAt)}
          {a.clearedAt ? ` · pulih ${formatDateTime(a.clearedAt)}` : ""}
        </span>
      </span>
      <span className="text-xs text-ink-soft tabular-nums">
        <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
      </span>
    </li>
  );
}

function Shell({ status, children }: { status?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle>Alarm jaringan</CardTitle>
        {status}
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

function SubscriptionAlarms({ subscriptionId }: { subscriptionId: string }) {
  const q = useQuery(subscriptionAlarmsQuery(subscriptionId));
  const now = useNow();
  if (q.isPending)
    return (
      <Shell>
        <LoadingState label="Memuat alarm layanan…" className="py-4" />
      </Shell>
    );
  if (q.isError)
    return (
      <Shell>
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      </Shell>
    );
  const { active, upstream, recent } = q.data;
  const status = active.length > 0 ? <StatusTag meta={{ label: `${active.length} aktif`, family: "danger" }} /> : <StatusTag meta={{ label: "Normal", family: "success" }} />;
  if (active.length === 0 && upstream.length === 0 && recent.length === 0) {
    return (
      <Shell status={status}>
        <p className="text-sm text-ink-muted">Belum ada alarm untuk layanan ini.</p>
      </Shell>
    );
  }
  return (
    <Shell status={status}>
      {upstream.length > 0 && (
        <div className="rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
          <p className="flex items-start gap-2">
            <StatusGlyph shape="triangle" className="mt-1 text-warning-ink" />
            <span>
              Gangguan di atas pelanggan ini: {upstream.map((u) => u.title).join(", lalu ")}. Pelanggan lain di bawah lingkup yang sama ikut terdampak.
            </span>
          </p>
        </div>
      )}
      {active.length > 0 && (
        <ul aria-label="Alarm aktif layanan ini" className="divide-y divide-outline">
          {active.map((a) => (
            <Line key={a.id} a={a} now={now} />
          ))}
        </ul>
      )}
      {recent.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-ink">Riwayat terakhir</h3>
          <ul className="divide-y divide-outline">
            {recent.map((a) => (
              <Line key={a.id} a={a} now={now} />
            ))}
          </ul>
        </div>
      )}
    </Shell>
  );
}

/** Tersembunyi untuk peran tanpa akses alarm; untuk peran lain selalu tampil dengan keadaannya. */
export function CustomerAlarmsSection({ subscriptionId }: { subscriptionId: string }) {
  const me = useQuery(meQuery);
  if (!me.data || !canViewAlarms(me.data.roles)) return null;
  return <SubscriptionAlarms subscriptionId={subscriptionId} />;
}
