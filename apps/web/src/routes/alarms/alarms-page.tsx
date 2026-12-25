/**
 * Halaman NOC › Alarm (dial E1 / R2 / M1): alarm akar dulu (anak dibuka dengan tombol panah 44px), riwayat
 * berhalaman, dan pemeliharaan terencana. Titik fokus = daftar alarm aktif; ringkasan jumlah hanya satu baris.
 * Tingkat tampil sebagai StatusTag (mayor tint, kritis padat). Filter memakai label terlihat.
 * Peran tanpa akses melihat ForbiddenState tanpa memanggil API. Dokumentasi: docs/alarm-noc.md.
 */
import { ALARM_SCOPE_LABELS, ALARM_SCOPE_TYPES, ALARM_SEVERITIES, ALARM_SEVERITY_LABELS, ALARM_TYPE_LABELS, ALARM_TYPES, type AlarmScopeType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState, type ChangeEvent } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  FilterBar,
  FilteredEmptyState,
  ForbiddenState,
  LoadingState,
  PageHeader,
  Pagination,
  QuerySelect,
  Select,
  StatusTag,
  TabPanel,
  Tabs,
} from "../../components/ui";
import { areasQuery, meQuery } from "../../lib/queries";
import { ALARM_SEVERITY } from "../../lib/status";
import { formatDateTime, formatNumber } from "../../lib/utils";
import { AckDialog, AlarmDetailDialog, TicketLink } from "./alarm-detail";
import { alarmCountQuery, alarmDetailQuery, alarmHistoryQuery, alarmsQuery, canViewAlarms, type AlarmFilters, type AlarmItem } from "./api";
import { AlarmDuration, AlarmStateTag, AlarmTypeBadge, SeverityBadge, useNow } from "./common";
import { MaintenancePanel } from "./maintenance";

type TabKey = "aktif" | "riwayat" | "pemeliharaan";
const TAB_BASE = "alarm";

const activeFilterCount = (f: AlarmFilters) => Object.values(f).filter(Boolean).length;

/** Lingkup tanpa jumlah pelanggan yang diketahui (router, sistem): ditulis "–", bukan angka karangan. */
const unknownScope = (a: AlarmItem) => a.scopeType === "router" || a.scopeType === "system";

function Filters({ value, onChange }: { value: AlarmFilters; onChange: (f: AlarmFilters) => void }) {
  const areas = useQuery(areasQuery);
  const set = (k: keyof AlarmFilters) => (e: ChangeEvent<HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value || undefined });
  const count = activeFilterCount(value);
  return (
    <FilterBar
      activeCount={count}
      onClear={() => onChange({})}
      filters={
        <>
          <Field label="Lingkup" className="w-full sm:w-44">
            {(id) => (
              <Select id={id} value={value.scopeType ?? ""} onChange={set("scopeType")}>
                <option value="">Semua lingkup</option>
                {ALARM_SCOPE_TYPES.map((s) => (
                  <option key={s} value={s}>
                    {ALARM_SCOPE_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Tingkat" className="w-full sm:w-40">
            {(id) => (
              <Select id={id} value={value.severity ?? ""} onChange={set("severity")}>
                <option value="">Semua tingkat</option>
                {[...ALARM_SEVERITIES].reverse().map((s) => (
                  <option key={s} value={s}>
                    {ALARM_SEVERITY_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Jenis" className="w-full sm:w-52">
            {(id) => (
              <Select id={id} value={value.type ?? ""} onChange={set("type")}>
                <option value="">Semua jenis</option>
                {ALARM_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ALARM_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Area" className="w-full sm:w-48">
            {(id) => (
              <QuerySelect
                id={id}
                query={areas}
                placeholder="Semua area"
                emptyLabel="Belum ada area"
                optionValue={(a) => a.id}
                optionLabel={(a) => a.name}
                value={value.areaId ?? ""}
                onChange={set("areaId")}
              />
            )}
          </Field>
        </>
      }
    />
  );
}

/** Anak alarm dimuat saat baris dibuka (satu permintaan detail). */
function Children({ id, alarmId, now, onOpen }: { id: string; alarmId: string; now: number; onOpen: (id: string) => void }) {
  const q = useQuery(alarmDetailQuery(alarmId));
  return (
    <div id={id} className="border-t border-outline bg-surface-raised px-3 py-2 sm:pl-16">
      {q.isPending ? (
        <LoadingState label="Memuat alarm di bawahnya…" className="py-3" />
      ) : q.isError ? (
        <ErrorState title="Gagal memuat alarm di bawahnya" error={q.error} onRetry={() => void q.refetch()} className="my-2" />
      ) : q.data.children.length === 0 ? (
        <p className="py-2 text-sm text-ink-muted">Tidak ada alarm anak.</p>
      ) : (
        <ul className="divide-y divide-outline">
          {q.data.children.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              <SeverityBadge severity={c.severity} />
              <button
                type="button"
                className="min-h-9 min-w-0 flex-1 truncate text-left font-medium text-ink hover:underline pointer-coarse:min-h-11"
                onClick={() => onOpen(c.id)}
              >
                {c.title}
              </button>
              <span className="text-xs text-ink-muted">
                <AlarmDuration startedAt={c.startedAt} clearedAt={c.clearedAt} now={now} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AlarmRow({ a, now, history, gutter, onOpen }: { a: AlarmItem; now: number; history?: boolean; gutter: boolean; onOpen: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [acking, setAcking] = useState(false);
  const childrenId = `alarm-anak-${a.id}`;
  const titleId = useId();
  return (
    <li>
      <div className="flex flex-wrap items-start gap-x-2 gap-y-2 px-3 py-3 sm:flex-nowrap sm:px-4">
        {a.childCount > 0 ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-11 shrink-0 text-ink-soft pointer-coarse:size-11"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? "Tutup alarm di bawahnya" : "Buka alarm di bawahnya"}
            aria-expanded={expanded}
            aria-controls={expanded ? childrenId : undefined}
          >
            {expanded ? <ChevronDown className="size-5" aria-hidden /> : <ChevronRight className="size-5" aria-hidden />}
          </Button>
        ) : (
          // Ruang yang sama supaya judul semua baris sejajar; tidak ada tombol mati untuk alarm tanpa anak. Hanya ada
          // bila salah satu baris di daftar punya anak: tanpa tombol buka di mana pun, lorong kosong itu tidak memisahkan apa pun
          gutter && <span aria-hidden className="size-11 shrink-0 max-sm:hidden" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SeverityBadge severity={a.severity} />
            <button
              id={titleId}
              type="button"
              className="min-h-9 min-w-0 text-left text-sm font-semibold text-ink [overflow-wrap:anywhere] hover:underline pointer-coarse:min-h-11"
              onClick={() => onOpen(a.id)}
            >
              {a.title}
            </button>
            {(a.ackAt || (history && a.clearedAt)) && <AlarmStateTag clearedAt={a.clearedAt} ackAt={a.ackAt} />}
          </div>
          <p className="text-xs text-ink-muted">
            <AlarmTypeBadge type={a.type} className="text-ink-muted" /> · {ALARM_SCOPE_LABELS[a.scopeType as AlarmScopeType]}
            {a.scopeLabel ? ` ${a.scopeLabel}` : ""} · mulai {formatDateTime(a.startedAt)}
            {history && a.clearedAt ? ` · pulih ${formatDateTime(a.clearedAt)}` : ""}
          </p>
          {a.childCount > 0 && <p className="text-xs font-medium text-ink">{a.childCount} alarm di bawahnya</p>}
          {a.detail && <p className="text-xs text-ink-muted">{a.detail}</p>}
          {a.ackNote && <p className="text-xs text-ink-muted">Catatan ack: {a.ackNote}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft max-sm:basis-full max-sm:pl-0 sm:flex-col sm:items-end sm:text-right">
          <span className="tabular-nums">
            <AlarmDuration startedAt={a.startedAt} clearedAt={a.clearedAt} now={now} />
          </span>
          <span className="tabular-nums">{unknownScope(a) ? "–" : `${a.affectedCount} pelanggan`}</span>
          <TicketLink ticket={a.ticket} />
          {!history && !a.ackAt && (
            // Nama tombol tetap "Ack"; judul alarm lewat aria-describedby (nama "Ack <judul>" akan ikut cocok dengan
            // pencarian tombol berdasarkan judul alarm di E2E 09)
            <Button variant="outline" size="sm" aria-describedby={titleId} onClick={() => setAcking(true)}>
              Ack
            </Button>
          )}
        </div>
      </div>
      {expanded && <Children id={childrenId} alarmId={a.id} now={now} onOpen={onOpen} />}
      {acking && <AckDialog alarm={a} open onClose={() => setAcking(false)} />}
    </li>
  );
}

function ActiveTab({ filters, onClearFilters, onOpen }: { filters: AlarmFilters; onClearFilters: () => void; onOpen: (id: string) => void }) {
  const q = useQuery(alarmsQuery(filters));
  const now = useNow();
  if (q.isPending) return <LoadingState label="Memuat alarm aktif…" rows={3} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.items.length === 0) {
    if (activeFilterCount(filters) > 0) return <FilteredEmptyState onClearFilter={onClearFilters} />;
    return (
      <EmptyState title="Tidak ada alarm aktif">
        Semua ONU, ODP, RK, PON, OLT dan router yang dipantau normal. Alarm hanya muncul bila poller NOC aktif (Pengaturan › Poller NOC).
      </EmptyState>
    );
  }
  const gutter = q.data.items.some((a) => a.childCount > 0);
  return (
    <Card>
      <ul aria-label="Alarm aktif" className="divide-y divide-outline">
        {q.data.items.map((a) => (
          <AlarmRow key={a.id} a={a} now={now} gutter={gutter} onOpen={onOpen} />
        ))}
      </ul>
    </Card>
  );
}

const PAGE = 30;

function HistoryTab({ filters, onClearFilters, onOpen }: { filters: AlarmFilters; onClearFilters: () => void; onOpen: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const q = useQuery(alarmHistoryQuery(filters, (page - 1) * PAGE, PAGE));
  const now = useNow();
  if (q.isPending) return <LoadingState label="Memuat riwayat alarm…" rows={3} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.items.length === 0 && page === 1) {
    if (activeFilterCount(filters) > 0) return <FilteredEmptyState onClearFilter={onClearFilters} />;
    return <EmptyState title="Belum ada riwayat alarm">Alarm yang sudah pulih tampil di sini.</EmptyState>;
  }
  const gutter = q.data.items.some((a) => a.childCount > 0);
  return (
    <div>
      <Card>
        <ul aria-label="Riwayat alarm" className="divide-y divide-outline">
          {q.data.items.map((a) => (
            <AlarmRow key={a.id} a={a} now={now} history gutter={gutter} onOpen={onOpen} />
          ))}
        </ul>
      </Card>
      <Pagination page={page} pageSize={PAGE} total={q.data.total} onPageChange={setPage} />
    </div>
  );
}

/** Satu baris ringkasan jumlah alarm terbuka (bukan kartu angka): jumlah, per tingkat, belum di-ack. */
function CountLine() {
  const count = useQuery(alarmCountQuery);
  if (count.isPending) return <LoadingState label="Memuat jumlah alarm…" className="mb-4 py-2" />;
  if (count.isError) return <ErrorState title="Jumlah alarm gagal dimuat" error={count.error} onRetry={() => void count.refetch()} className="mb-4" />;
  if (count.data.open === 0) return null;
  return (
    <p className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink">
      <span>
        <strong className="tabular-nums">{formatNumber(count.data.open)}</strong> alarm terbuka
      </span>
      {[...ALARM_SEVERITIES].reverse().map((s) =>
        count.data.bySeverity[s] > 0 ? (
          <StatusTag key={s} meta={ALARM_SEVERITY[s]!} solid={s === "critical"} label={`${ALARM_SEVERITY_LABELS[s]}: ${formatNumber(count.data.bySeverity[s])}`} />
        ) : null,
      )}
      <span className="text-ink-muted">
        Belum di-ack: <strong className="text-ink tabular-nums">{formatNumber(count.data.unacked)}</strong>
      </span>
    </p>
  );
}

function AlarmsContent() {
  const [tab, setTab] = useState<TabKey>("aktif");
  const [filters, setFilters] = useState<AlarmFilters>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const count = useQuery(alarmCountQuery);
  const clear = () => setFilters({});
  return (
    <>
      <Tabs<TabKey>
        className="mb-4"
        label="Bagian alarm"
        idBase={TAB_BASE}
        value={tab}
        onChange={setTab}
        items={[
          { key: "aktif", label: "Aktif", badge: count.data?.open || null },
          { key: "riwayat", label: "Riwayat" },
          { key: "pemeliharaan", label: "Pemeliharaan" },
        ]}
      />
      <TabPanel idBase={TAB_BASE} tabKey={tab}>
        {tab === "aktif" && <CountLine />}
        {tab !== "pemeliharaan" && <Filters value={filters} onChange={setFilters} />}
        {tab === "aktif" && <ActiveTab filters={filters} onClearFilters={clear} onOpen={setOpenId} />}
        {tab === "riwayat" && <HistoryTab key={JSON.stringify(filters)} filters={filters} onClearFilters={clear} onOpen={setOpenId} />}
        {tab === "pemeliharaan" && <MaintenancePanel />}
      </TabPanel>
      <AlarmDetailDialog alarmId={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

export function AlarmsPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles;
  // Sama dengan requireRole("noc", "admin") di API alarm (owner & super admin selalu boleh)
  const canView = roles ? canViewAlarms(roles) : undefined;
  return (
    <Page>
      <PageHeader
        title="Alarm NOC"
        description="Gangguan jaringan hasil korelasi: satu alarm ODP/RK/PON/OLT menggantikan puluhan alarm ONU di bawahnya. Muncul setelah beberapa siklus poll berturut-turut agar tidak berisik."
        actions={
          canView && (
            <Link to="/noc" className={buttonClass("outline", "sm")}>
              Ringkasan NOC
            </Link>
          )
        }
      />
      {me.isError ? (
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      ) : canView === false ? (
        <ForbiddenState />
      ) : canView === undefined ? (
        <LoadingState />
      ) : (
        <AlarmsContent />
      )}
    </Page>
  );
}
