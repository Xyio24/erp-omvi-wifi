/** Halaman NOC › Alarm: alarm akar dulu (anak bisa dibuka), riwayat, dan pemeliharaan terencana. Dokumentasi: docs/alarm-noc.md. */
import { ALARM_SCOPE_LABELS, ALARM_SCOPE_TYPES, ALARM_SEVERITIES, ALARM_SEVERITY_LABELS, ALARM_TYPE_LABELS, ALARM_TYPES, type AlarmScopeType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BellOff, ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Badge, Button, Card, CardContent, EmptyState, ErrorBlock, LoadingBlock, PageHeader, Select, Tabs } from "../../components/ui";
import { areasQuery } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { AckDialog, AlarmDetailDialog, TicketLink } from "./alarm-detail";
import { alarmCountQuery, alarmDetailQuery, alarmHistoryQuery, alarmsQuery, type AlarmFilters, type AlarmItem } from "./api";
import { AlarmDuration, AlarmTypeBadge, SeverityBadge, useNow } from "./common";
import { MaintenancePanel } from "./maintenance";

type TabKey = "aktif" | "riwayat" | "pemeliharaan";

function Filters({ value, onChange }: { value: AlarmFilters; onChange: (f: AlarmFilters) => void }) {
  const areas = useQuery(areasQuery);
  const set = (k: keyof AlarmFilters) => (e: React.ChangeEvent<HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value || undefined });
  return (
    <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <Select aria-label="Lingkup" value={value.scopeType ?? ""} onChange={set("scopeType")}>
        <option value="">Semua lingkup</option>
        {ALARM_SCOPE_TYPES.map((s) => (
          <option key={s} value={s}>
            {ALARM_SCOPE_LABELS[s]}
          </option>
        ))}
      </Select>
      <Select aria-label="Tingkat" value={value.severity ?? ""} onChange={set("severity")}>
        <option value="">Semua tingkat</option>
        {[...ALARM_SEVERITIES].reverse().map((s) => (
          <option key={s} value={s}>
            {ALARM_SEVERITY_LABELS[s]}
          </option>
        ))}
      </Select>
      <Select aria-label="Jenis" value={value.type ?? ""} onChange={set("type")}>
        <option value="">Semua jenis</option>
        {ALARM_TYPES.map((t) => (
          <option key={t} value={t}>
            {ALARM_TYPE_LABELS[t]}
          </option>
        ))}
      </Select>
      <Select aria-label="Area" value={value.areaId ?? ""} onChange={set("areaId")}>
        <option value="">Semua area</option>
        {(areas.data ?? []).map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** Anak alarm dimuat saat baris dibuka (satu permintaan detail). */
function Children({ alarmId, now, onOpen }: { alarmId: string; now: number; onOpen: (id: string) => void }) {
  const q = useQuery(alarmDetailQuery(alarmId));
  if (q.isPending) return <p className="px-4 py-2 text-xs text-slate-500">Memuat…</p>;
  if (q.isError) return <p className="px-4 py-2 text-xs text-red-600">Gagal memuat alarm di bawahnya.</p>;
  return (
    <ul className="divide-y divide-slate-100 bg-slate-50/70 px-4">
      {q.data.children.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pl-6 text-sm">
          <SeverityBadge severity={c.severity} />
          <button type="button" className="min-w-0 flex-1 truncate text-left font-medium text-slate-800 hover:underline" onClick={() => onOpen(c.id)}>
            {c.title}
          </button>
          <span className="text-xs text-slate-500">
            <AlarmDuration startedAt={c.startedAt} clearedAt={c.clearedAt} now={now} />
          </span>
        </li>
      ))}
      {q.data.children.length === 0 && <li className="py-2 pl-6 text-xs text-slate-500">Tidak ada alarm anak.</li>}
    </ul>
  );
}

function AlarmRow({ a, now, history, onOpen }: { a: AlarmItem; now: number; history?: boolean; onOpen: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [acking, setAcking] = useState(false);
  return (
    <li>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
        <button
          type="button"
          className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-100 disabled:opacity-30"
          disabled={a.childCount === 0}
          onClick={() => setExpanded((v) => !v)}
          aria-label={expanded ? "Tutup alarm di bawahnya" : "Buka alarm di bawahnya"}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={a.severity} />
            <AlarmTypeBadge type={a.type} />
            <button type="button" className="min-w-0 text-left text-sm font-semibold text-slate-900 hover:underline" onClick={() => onOpen(a.id)}>
              {a.title}
            </button>
            {a.ackAt && <Badge tone="blue">Di-ack</Badge>}
            {a.childCount > 0 && <Badge tone="slate">{a.childCount} alarm di bawahnya</Badge>}
          </div>
          {a.detail && <p className="text-xs text-slate-500">{a.detail}</p>}
          <p className="text-xs text-slate-500">
            {ALARM_SCOPE_LABELS[a.scopeType as AlarmScopeType]}
            {a.scopeLabel ? ` ${a.scopeLabel}` : ""} · mulai {formatDateTime(a.startedAt)}
            {history && a.clearedAt ? ` · pulih ${formatDateTime(a.clearedAt)}` : ""}
          </p>
          {a.ackNote && <p className="text-xs italic text-slate-500">Catatan ack: {a.ackNote}</p>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 text-right text-xs text-slate-600">
          <span>
            <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
          </span>
          <span>{a.scopeType === "router" || a.scopeType === "system" ? "–" : `${a.affectedCount} pelanggan`}</span>
          <TicketLink ticket={a.ticket} />
          {!history && !a.ackAt && (
            <Button variant="outline" size="sm" onClick={() => setAcking(true)}>
              Ack
            </Button>
          )}
        </div>
      </div>
      {expanded && <Children alarmId={a.id} now={now} onOpen={onOpen} />}
      {acking && <AckDialog alarm={a} open onClose={() => setAcking(false)} />}
    </li>
  );
}

function ActiveTab({ filters, onOpen }: { filters: AlarmFilters; onOpen: (id: string) => void }) {
  const q = useQuery(alarmsQuery(filters));
  const now = useNow();
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.items.length === 0) {
    return (
      <EmptyState icon={<ShieldCheck className="size-8" />} title="Tidak ada alarm aktif">
        Semua ONU, ODP, RK, PON, OLT dan router yang dipantau normal. Alarm hanya muncul bila poller NOC aktif (Pengaturan › Poller NOC).
      </EmptyState>
    );
  }
  return (
    <Card>
      <ul className="divide-y divide-slate-100">
        {q.data.items.map((a) => (
          <AlarmRow key={a.id} a={a} now={now} onOpen={onOpen} />
        ))}
      </ul>
    </Card>
  );
}

const PAGE = 30;

function HistoryTab({ filters, onOpen }: { filters: AlarmFilters; onOpen: (id: string) => void }) {
  const [offset, setOffset] = useState(0);
  const q = useQuery(alarmHistoryQuery(filters, offset, PAGE));
  const now = useNow();
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.items.length === 0 && offset === 0) return <EmptyState title="Belum ada riwayat alarm">Alarm yang sudah pulih tampil di sini.</EmptyState>;
  return (
    <div className="space-y-3">
      <Card>
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((a) => (
            <AlarmRow key={a.id} a={a} now={now} history onOpen={onOpen} />
          ))}
        </ul>
      </Card>
      <div className="flex items-center justify-between text-sm text-slate-500">
        <span>
          {offset + 1}–{offset + q.data.items.length} dari {q.data.total}
        </span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            Sebelumnya
          </Button>
          <Button variant="outline" size="sm" disabled={offset + PAGE >= q.data.total} onClick={() => setOffset(offset + PAGE)}>
            Berikutnya
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AlarmsPage() {
  const [tab, setTab] = useState<TabKey>("aktif");
  const [filters, setFilters] = useState<AlarmFilters>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const count = useQuery(alarmCountQuery);
  return (
    <Page>
      <PageHeader
        title="Alarm NOC"
        description="Gangguan jaringan hasil korelasi: satu alarm ODP/RK/PON/OLT menggantikan puluhan alarm ONU di bawahnya. Muncul setelah beberapa siklus poll berturut-turut agar tidak berisik."
        actions={
          <Link to="/noc" className="inline-flex h-9 items-center rounded-md border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">
            Ringkasan NOC
          </Link>
        }
      />
      {count.data && count.data.open > 0 && tab === "aktif" && (
        <Card className="mb-4">
          <CardContent className="flex flex-wrap gap-x-6 gap-y-1 py-3 text-sm">
            <span>
              <strong>{count.data.open}</strong> alarm terbuka
            </span>
            {[...ALARM_SEVERITIES].reverse().map((s) =>
              count.data.bySeverity[s] > 0 ? (
                <span key={s} className="text-slate-600">
                  {ALARM_SEVERITY_LABELS[s]}: <strong>{count.data.bySeverity[s]}</strong>
                </span>
              ) : null,
            )}
            <span className="text-slate-600">
              Belum di-ack: <strong>{count.data.unacked}</strong>
            </span>
          </CardContent>
        </Card>
      )}
      <Tabs<TabKey>
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { key: "aktif", label: "Aktif", badge: count.data?.open || null },
          { key: "riwayat", label: "Riwayat" },
          { key: "pemeliharaan", label: (<><BellOff className="size-3.5" /> Pemeliharaan</>) },
        ]}
      />
      {tab !== "pemeliharaan" && <Filters value={filters} onChange={setFilters} />}
      {tab === "aktif" && <ActiveTab filters={filters} onOpen={setOpenId} />}
      {tab === "riwayat" && <HistoryTab filters={filters} onOpen={setOpenId} />}
      {tab === "pemeliharaan" && <MaintenancePanel />}
      <AlarmDetailDialog alarmId={openId} onClose={() => setOpenId(null)} />
    </Page>
  );
}
