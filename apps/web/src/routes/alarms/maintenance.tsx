/** Pemeliharaan terencana: menahan tiket otomatis & notifikasi untuk alarm di lingkup tertentu (dan di bawahnya). */
import { ALARM_SCOPE_LABELS, type AlarmScopeType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, Field, Input, LoadingState, QuerySelect, Select, StatusTag } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { maintenanceQuery, type MaintenanceWindowItem } from "./api";

const SCOPES = ["odp", "rk", "pon", "olt", "router"] as const;
type Scope = (typeof SCOPES)[number];

/** Keadaan jendela pemeliharaan: sedang berlaku menahan tiket dan notifikasi (peringatan), terjadwal menunggu (jam). */
const WINDOW_STATUS = {
  active: { label: "Sedang berlaku", family: "warning" },
  scheduled: { label: "Terjadwal", family: "neutral", glyph: "clock" },
} as const satisfies Record<string, StatusMeta>;

/** "2026-12-14T08:00" (datetime-local, zona perangkat) -> ISO dengan offset. */
const toIso = (local: string) => new Date(local).toISOString();

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function NewWindow({ onDone }: { onDone: () => void }) {
  const [scopeType, setScopeType] = useState<Scope>("odp");
  const [scopeId, setScopeId] = useState("");
  const [startsAt, setStartsAt] = useState(() => toLocalInput(new Date()));
  const [endsAt, setEndsAt] = useState(() => toLocalInput(new Date(Date.now() + 2 * 3_600_000)));
  const [reason, setReason] = useState("");
  const scopes = useQuery({
    queryKey: ["alarms", "scopes", scopeType],
    queryFn: () => api<{ items: { id: string; label: string }[] }>(`/alarms/scopes?scopeType=${scopeType}`),
    select: (d) => d.items,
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
  const timeError = startsAt && endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime() ? "Waktu selesai harus setelah waktu mulai." : undefined;
  const scopeLabel = ALARM_SCOPE_LABELS[scopeType];
  // Tombol nonaktif selalu menulis alasannya (R-27): lingkup belum dipilih, alasan terlalu pendek, atau waktu terbalik
  const blockedReason = !scopeId
    ? `Pilih ${scopeLabel} dahulu.`
    : reason.trim().length < 3
      ? "Isi alasan minimal 3 huruf."
      : timeError
        ? "Perbaiki waktu selesai."
        : null;
  const blockedId = useId();
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Jadwalkan pemeliharaan</CardTitle>
          <p className="mt-1 text-sm text-ink-muted">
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
                setScopeType(e.target.value as Scope);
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
        <Field label={scopeLabel}>
          {(id) => (
            <QuerySelect
              id={id}
              query={scopes}
              placeholder={`Pilih ${scopeLabel}`}
              emptyLabel={`Belum ada ${scopeLabel}`}
              optionValue={(i) => i.id}
              optionLabel={(i) => i.label}
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
            />
          )}
        </Field>
        <Field label="Mulai">{(id) => <Input id={id} type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />}</Field>
        <Field label="Selesai" hint="Maksimal 14 hari." error={timeError}>
          {(id, describedBy) => (
            <Input id={id} type="datetime-local" aria-describedby={describedBy} aria-invalid={timeError ? true : undefined} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          )}
        </Field>
        <Field label="Alasan" hint="Minimal 3 huruf." className="sm:col-span-2">
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} maxLength={300} placeholder="Mis. penggantian splitter RK" value={reason} onChange={(e) => setReason(e.target.value)} />
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 sm:col-span-2">
          {blockedReason && (
            <p id={blockedId} className="text-sm text-ink-soft">
              {blockedReason}
            </p>
          )}
          <Button
            disabled={blockedReason !== null}
            aria-describedby={blockedReason ? blockedId : undefined}
            loading={create.isPending}
            onClick={() => create.mutate(undefined)}
          >
            Simpan jadwal
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function WindowRow({ m, cancelling, onCancel }: { m: MaintenanceWindowItem; cancelling: boolean; onCancel: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <div className="min-w-[12rem] flex-1 space-y-1">
        <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
          <span>
            {ALARM_SCOPE_LABELS[m.scopeType as AlarmScopeType]} {m.scopeLabel ?? ""}
          </span>
          <StatusTag meta={m.active ? WINDOW_STATUS.active : WINDOW_STATUS.scheduled} />
        </p>
        <p className="text-xs text-ink-muted">
          {formatDateTime(m.startsAt)} sampai {formatDateTime(m.endsAt)} · {m.reason}
        </p>
      </div>
      <Button variant="outline" size="sm" loading={cancelling} onClick={onCancel}>
        Batalkan
      </Button>
    </li>
  );
}

export function MaintenancePanel() {
  const q = useQuery(maintenanceQuery);
  const { confirm } = useConfirm();
  const cancel = useApiMutation({
    fn: (id: string) => api(`/alarms/maintenance/${id}`, { method: "DELETE" }),
    invalidate: [["alarms", "maintenance"]],
    success: "Pemeliharaan dibatalkan",
  });
  async function askCancel(m: MaintenanceWindowItem) {
    const ok = await confirm({
      title: "Batalkan pemeliharaan?",
      message: `${ALARM_SCOPE_LABELS[m.scopeType as AlarmScopeType]} ${m.scopeLabel ?? ""}: alarm di lingkup ini kembali membuat tiket otomatis dan pesan ke grup NOC.`,
      // Berbeda jelas dari tombol "Batal" (menutup kotak) di sebelahnya
      confirmLabel: "Ya, hentikan pemeliharaan",
      destructive: true,
    });
    if (ok) cancel.mutate(m.id);
  }
  return (
    <div className="space-y-4">
      <NewWindow onDone={() => void q.refetch()} />
      <section aria-labelledby="pemeliharaan-daftar" className="space-y-2">
        <h2 id="pemeliharaan-daftar" className="text-base font-semibold text-ink">
          Jadwal pemeliharaan
        </h2>
        {q.isPending ? (
          <LoadingState label="Memuat jadwal pemeliharaan…" />
        ) : q.isError ? (
          <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
        ) : q.data.items.length === 0 ? (
          <EmptyState title="Tidak ada pemeliharaan terjadwal">Jendela yang disimpan lewat form di atas tampil di sini sampai waktunya selesai.</EmptyState>
        ) : (
          <Card>
            <ul className="divide-y divide-outline">
              {q.data.items.map((m) => (
                <WindowRow key={m.id} m={m} cancelling={cancel.isPending && cancel.variables === m.id} onCancel={() => void askCancel(m)} />
              ))}
            </ul>
          </Card>
        )}
      </section>
    </div>
  );
}
