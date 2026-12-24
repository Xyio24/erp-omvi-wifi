/**
 * Isian data awal WO per jenis (payload), dipakai halaman "Buat WO". Nilai disimpan sebagai teks
 * di `WoDraft`, lalu `buildPayload` menyusun payload yang dikirim ke API (server memvalidasi ulang).
 */
import { GANGGUAN_SOURCE_LABELS, GANGGUAN_SOURCES, RK_PORT_COUNT, type GangguanSource, type WoType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useRef, useState } from "react";
import { mapQuery } from "../../components/board/query-helpers";
import { Button, ErrorState, Field, focusWhenLost, Input, LoadingState, QuerySelect, Select, StatusTag, Textarea, type QueryLike } from "../../components/ui";
import { cn } from "../../lib/cn";
import { areasQuery, areaTreeQuery, customersQuery } from "../../lib/queries";
import { SERVICE_STATUS } from "../../lib/status";
import type { SubscriptionStatus } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { emptyPortSelection, OdpPortPicker, type PortSelection } from "../customers/odp-port-picker";
import { STATUS_LABELS } from "../customers/shared";
import { LocationInput, type LocationValue } from "../topology/location-input";

export interface SubscriptionPick {
  id: string;
  customerCode: string;
  customerName: string;
  status: SubscriptionStatus;
  odpCode: string | null;
  odpPortNo: number | null;
}

export interface WoDraft {
  subscription: SubscriptionPick | null;
  areaId: string;
  rkNo: string;
  rkId: string;
  rkPort: string;
  parentOdpId: string;
  location: LocationValue;
  placement: string;
  cableType: string;
  distanceM: string;
  complaint: string;
  source: GangguanSource;
  sourceRef: string;
  reason: string;
  oldOnuSn: string;
  proposedName: string;
  description: string;
  newAddress: string;
  newPort: PortSelection;
  requestedDate: string;
}

export const emptyDraft = (): WoDraft => ({
  subscription: null,
  areaId: "",
  rkNo: "1",
  rkId: "",
  rkPort: "",
  parentOdpId: "",
  location: { raw: "", point: null },
  placement: "",
  cableType: "",
  distanceM: "",
  complaint: "",
  source: "manual",
  sourceRef: "",
  reason: "",
  oldOnuSn: "",
  proposedName: "",
  description: "",
  newAddress: "",
  newPort: emptyPortSelection(),
  requestedDate: "",
});

const text = (s: string) => (s.trim() === "" ? null : s.trim());
const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));

/** Payload yang dikirim ke API untuk jenis WO ini. */
export function buildPayload(type: WoType, d: WoDraft): Record<string, unknown> {
  const sub = d.subscription?.id;
  switch (type) {
    case "open_area":
      return { proposedName: d.proposedName, location: d.location.point, description: text(d.description) };
    case "build_rk":
      return {
        areaId: d.areaId,
        rkNo: Number(d.rkNo),
        plannedLocation: d.location.point,
        placement: text(d.placement),
        cableType: text(d.cableType),
        distanceM: num(d.distanceM),
      };
    case "build_odp":
      return {
        rkId: d.rkId,
        rkPort: Number(d.rkPort),
        parentOdpId: d.parentOdpId || null,
        plannedLocation: d.location.point,
        placement: text(d.placement),
        cableType: text(d.cableType),
        distanceM: num(d.distanceM),
      };
    case "psb":
      return { subscriptionId: sub, requestedDate: d.requestedDate || null };
    case "gangguan":
      return { subscriptionId: sub, complaint: d.complaint, source: d.source, sourceRef: text(d.sourceRef) };
    case "dismantle":
      return { subscriptionId: sub, reason: text(d.reason) };
    case "relocate":
      return { subscriptionId: sub, newLocation: d.location.point, newAddress: text(d.newAddress), newOdpPortId: d.newPort.odpPortId };
    case "device_swap":
      return { subscriptionId: sub, oldOnuSn: text(d.oldOnuSn)?.toUpperCase() ?? null, reason: text(d.reason) };
  }
}

/** Alasan form belum bisa dikirim (null = siap). Server tetap memvalidasi. */
export function draftProblem(type: WoType, d: WoDraft): string | null {
  const badLocation = d.location.raw !== "" && !d.location.point;
  if (badLocation) return "Koordinat belum terbaca";
  switch (type) {
    case "open_area":
      return d.proposedName.trim() ? null : "Nama calon area wajib diisi";
    case "build_rk":
      return d.areaId ? null : "Pilih area";
    case "build_odp":
      return d.rkId && d.rkPort ? null : "Pilih RK dan port RK";
    case "gangguan":
      return !d.subscription ? "Pilih pelanggan" : d.complaint.trim() ? null : "Keluhan wajib diisi";
    case "relocate":
      return !d.subscription ? "Pilih pelanggan" : !d.location.point ? "Titik lokasi baru wajib diisi" : d.newPort.odpPortId ? null : "Pilih port ODP baru";
    default:
      return d.subscription ? null : "Pilih pelanggan";
  }
}

export const WO_TYPE_HINTS: Record<WoType, string> = {
  psb: "Pasang baru untuk layanan berstatus Menunggu pasang. Dari lead, gunakan tombol Konversi di halaman lead.",
  build_rk: "Rencana bangun RK (splitter 1:8) di area yang sudah punya PON. Maks. 2 RK per area.",
  build_odp: "Rencana bangun ODP di port RK yang masih kosong, termasuk ODP terusan.",
  gangguan: "Keluhan pelanggan, tiket, atau alarm NOC yang perlu ditangani teknisi.",
  dismantle: "Cabut layanan dan ambil kembali ONT.",
  relocate: "Pindah alamat: titik lokasi dan port ODP baru.",
  device_swap: "Ganti ONT/ONU pelanggan.",
  open_area: "Survei/pembukaan area baru.",
};

// ---------------------------------------------------------------------------
// Pemilih layanan pelanggan
// ---------------------------------------------------------------------------

export function SubscriptionPicker({
  value,
  onChange,
  pendingOnly,
}: {
  value: SubscriptionPick | null;
  onChange: (v: SubscriptionPick | null) => void;
  /** PSB: hanya layanan Menunggu pasang. */
  pendingOnly?: boolean;
}) {
  const [q, setQ] = useState("");
  const debounced = useDebounced(q.trim(), 350);
  const result = useQuery({
    ...customersQuery({ q: debounced, status: pendingOnly ? "pending_install" : undefined, pageSize: 8 }),
    enabled: debounced.length >= 2,
  });
  const rows = (result.data?.items ?? []).filter((c) => c.main && c.main.status !== "terminated");
  // Memilih dan "Ganti pelanggan" saling menukar daftar hasil dengan kartu terpilih: fokus pindah ke "Ganti
  // pelanggan" setelah memilih, dan ke kolom cari setelah mengganti
  const changeRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  if (value) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-primary bg-primary-subtle px-3 py-2 text-sm">
        <div className="min-w-0">
          <p className="font-medium text-ink">
            <span className="font-mono">{value.customerCode}</span> · {value.customerName}
          </p>
          {/* ink-soft: teks kedua di atas tint biru (ink-muted gagal 4,5:1 di tint) */}
          <p className="text-xs text-ink-soft">
            {STATUS_LABELS[value.status]}
            {value.odpCode ? ` · ${value.odpCode} port ${value.odpPortNo}` : ""}
          </p>
        </div>
        <Button
          ref={changeRef}
          size="sm"
          variant="outline"
          onClick={() => {
            onChange(null);
            focusWhenLost(() => searchRef.current);
          }}
        >
          Ganti pelanggan
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Field label="Cari pelanggan">
        {(id) => (
          <div className="relative">
            {/* Search: kotak pencarian pelanggan */}
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input id={id} ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama atau ID pelanggan (min. 2 huruf)…" className="pl-9" />
          </div>
        )}
      </Field>
      {debounced.length >= 2 && result.isPending && <LoadingState label="Mencari pelanggan…" className="py-2" />}
      {result.isError && <ErrorState title="Pencarian pelanggan gagal" error={result.error} onRetry={() => void result.refetch()} />}
      {debounced.length >= 2 && result.isSuccess && rows.length === 0 && (
        <p className="text-sm text-ink-muted">{pendingOnly ? "Tidak ada pelanggan berstatus Menunggu pasang yang cocok." : "Tidak ada pelanggan aktif yang cocok."}</p>
      )}
      {rows.length > 0 && (
        <ul aria-label="Hasil pencarian pelanggan" className={cn("space-y-1", result.isFetching && "opacity-60")}>
          {rows.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => {
                  onChange({
                    id: c.main!.id,
                    customerCode: c.code,
                    customerName: c.name,
                    status: c.main!.status,
                    odpCode: c.main!.odpCode,
                    odpPortNo: c.main!.odpPortNo,
                  });
                  focusWhenLost(() => changeRef.current);
                }}
                className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-control border border-outline bg-surface px-3 py-2 text-left text-sm text-ink hover:border-outline-strong hover:bg-surface-raised active:bg-surface-sunken"
              >
                <span className="min-w-0">
                  <span className="font-mono text-xs font-semibold">{c.code}</span> · {c.name}
                </span>
                <StatusTag map={SERVICE_STATUS} value={c.main!.status} label={STATUS_LABELS[c.main!.status]} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Isian per jenis
// ---------------------------------------------------------------------------

function NodeFields({ draft, set, locationLabel }: { draft: WoDraft; set: (p: Partial<WoDraft>) => void; locationLabel: string }) {
  return (
    <>
      <LocationInput label={locationLabel} value={draft.location} onChange={(location) => set({ location })} className="sm:col-span-2" />
      <Field label="Penempatan" className="sm:col-span-2">
        {(id) => <Input id={id} value={draft.placement} maxLength={200} onChange={(e) => set({ placement: e.target.value })} placeholder="Mis. tiang listrik sebelah pos ronda" />}
      </Field>
      <Field label="Tipe kabel">{(id) => <Input id={id} value={draft.cableType} maxLength={60} onChange={(e) => set({ cableType: e.target.value })} placeholder="2 Core Jeltube" />}</Field>
      <Field label="Jarak dari titik sebelumnya (m)">
        {(id) => <Input id={id} inputMode="decimal" value={draft.distanceM} onChange={(e) => set({ distanceM: e.target.value })} />}
      </Field>
    </>
  );
}

function AreaSelect({ value, onChange, onlyWithPon }: { value: string; onChange: (id: string) => void; onlyWithPon?: boolean }) {
  const areas = useQuery(areasQuery);
  return (
    <Field label="Area">
      {(id) => (
        <QuerySelect
          id={id}
          query={mapQuery(areas, (list) => list.filter((a) => !onlyWithPon || a.ponPortId))}
          placeholder="Pilih area"
          emptyLabel={onlyWithPon ? "Belum ada area yang punya PON" : "Belum ada area"}
          optionValue={(a) => a.id}
          optionLabel={(a) => `${a.name} (${a.portCode ?? a.shortCode})`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** Belum ada area dipilih: pilihan turunan (RK, ODP induk) menunggu, tanpa memanggil API. */
const IDLE_QUERY = { data: undefined, error: null, isPending: false, isError: false, refetch: () => undefined };

function BuildOdpFields({ draft, set }: { draft: WoDraft; set: (p: Partial<WoDraft>) => void }) {
  const tree = useQuery({ ...areaTreeQuery(draft.areaId), enabled: Boolean(draft.areaId) });
  const rk = tree.data?.rks.find((r) => r.id === draft.rkId);
  const treeQuery: QueryLike<NonNullable<typeof tree.data>> = draft.areaId ? tree : IDLE_QUERY;
  return (
    <>
      <AreaSelect value={draft.areaId} onChange={(areaId) => set({ areaId, rkId: "", rkPort: "", parentOdpId: "" })} />
      <Field label="RK">
        {(id) => (
          <QuerySelect
            id={id}
            query={mapQuery(treeQuery, (t) => t.rks)}
            placeholder="Pilih RK"
            emptyLabel={draft.areaId ? "Area ini belum punya RK" : "Pilih area dulu"}
            optionValue={(r) => r.id}
            optionLabel={(r) => r.code}
            value={draft.rkId}
            disabled={!draft.areaId}
            onChange={(e) => set({ rkId: e.target.value, rkPort: "" })}
          />
        )}
      </Field>
      <Field label="Port RK (yang masih kosong)">
        {(id) => (
          <Select id={id} value={draft.rkPort} disabled={!rk} onChange={(e) => set({ rkPort: e.target.value })}>
            <option value="">{rk ? "Pilih port RK" : "Pilih RK dulu"}</option>
            {(rk?.ports ?? []).map((p) => (
              <option key={p.id} value={p.portNo} disabled={Boolean(p.odp)}>
                Port {p.portNo} {p.odp ? `· dipakai ${p.odp.code}` : "· kosong"}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="ODP induk (untuk ODP terusan)" hint="Kosongkan bila ODP ini langsung dari RK">
        {(id, describedBy) => (
          <QuerySelect
            id={id}
            aria-describedby={describedBy}
            query={mapQuery(treeQuery, (t) => t.rks.flatMap((r) => r.ports.flatMap((p) => (p.odp ? [p.odp] : []))))}
            placeholder="Bukan ODP terusan"
            emptyLabel={draft.areaId ? "Belum ada ODP di area ini" : "Pilih area dulu"}
            optionValue={(o) => o.id}
            optionLabel={(o) => o.code}
            value={draft.parentOdpId}
            disabled={!draft.areaId}
            onChange={(e) => set({ parentOdpId: e.target.value })}
          />
        )}
      </Field>
      <NodeFields draft={draft} set={set} locationLabel="Titik ODP yang direncanakan" />
    </>
  );
}

export function PayloadFields({ type, draft, setDraft }: { type: WoType; draft: WoDraft; setDraft: (d: WoDraft) => void }) {
  const set = (p: Partial<WoDraft>) => setDraft({ ...draft, ...p });
  const subscription = (pendingOnly = false) => (
    <fieldset className="min-w-0 space-y-1.5 sm:col-span-2">
      <legend className="text-sm font-medium text-ink">Pelanggan / layanan</legend>
      <SubscriptionPicker value={draft.subscription} onChange={(subscription) => set({ subscription })} pendingOnly={pendingOnly} />
    </fieldset>
  );

  switch (type) {
    case "open_area":
      return (
        <>
          <Field label="Nama calon area" className="sm:col-span-2">
            {(id) => <Input id={id} value={draft.proposedName} maxLength={80} onChange={(e) => set({ proposedName: e.target.value })} placeholder="Mis. Perumahan Contoh Baru" />}
          </Field>
          <LocationInput label="Titik survei" value={draft.location} onChange={(location) => set({ location })} className="sm:col-span-2" />
          <Field label="Keterangan" className="sm:col-span-2">
            {(id) => <Textarea id={id} rows={3} maxLength={2000} value={draft.description} onChange={(e) => set({ description: e.target.value })} />}
          </Field>
        </>
      );
    case "build_rk":
      return (
        <>
          <AreaSelect value={draft.areaId} onChange={(areaId) => set({ areaId })} onlyWithPon />
          <Field label="Nomor RK" hint={`Splitter 1:2 dari PON: hanya RK 1 atau 2 (tiap RK ${RK_PORT_COUNT} port)`}>
            {(id) => (
              <Select id={id} value={draft.rkNo} onChange={(e) => set({ rkNo: e.target.value })}>
                <option value="1">RK 1</option>
                <option value="2">RK 2</option>
              </Select>
            )}
          </Field>
          <NodeFields draft={draft} set={set} locationLabel="Titik RK yang direncanakan" />
        </>
      );
    case "build_odp":
      return <BuildOdpFields draft={draft} set={set} />;
    case "psb":
      return (
        <>
          {subscription(true)}
          <Field label="Tanggal pasang diminta">
            {(id) => <Input id={id} type="date" value={draft.requestedDate} onChange={(e) => set({ requestedDate: e.target.value })} />}
          </Field>
        </>
      );
    case "gangguan":
      return (
        <>
          {subscription()}
          <Field label="Sumber laporan">
            {(id) => (
              <Select id={id} value={draft.source} onChange={(e) => set({ source: e.target.value as GangguanSource })}>
                {GANGGUAN_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {GANGGUAN_SOURCE_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="No. tiket / ID alarm (opsional)">{(id) => <Input id={id} value={draft.sourceRef} maxLength={80} onChange={(e) => set({ sourceRef: e.target.value })} />}</Field>
          <Field label="Keluhan" className="sm:col-span-2">
            {(id) => <Textarea id={id} rows={3} maxLength={2000} value={draft.complaint} onChange={(e) => set({ complaint: e.target.value })} placeholder="Mis. internet mati sejak pagi, lampu LOS merah" />}
          </Field>
        </>
      );
    case "dismantle":
      return (
        <>
          {subscription()}
          <Field label="Alasan cabut" className="sm:col-span-2">
            {(id) => <Textarea id={id} rows={2} maxLength={500} value={draft.reason} onChange={(e) => set({ reason: e.target.value })} />}
          </Field>
        </>
      );
    case "relocate":
      return (
        <>
          {subscription()}
          <LocationInput label="Titik lokasi baru" value={draft.location} onChange={(location) => set({ location })} className="sm:col-span-2" />
          <Field label="Alamat baru" className="sm:col-span-2">
            {(id) => <Textarea id={id} rows={2} maxLength={500} value={draft.newAddress} onChange={(e) => set({ newAddress: e.target.value })} />}
          </Field>
          <fieldset className="min-w-0 space-y-1.5 sm:col-span-2">
            <legend className="text-sm font-medium text-ink">Port ODP baru</legend>
            <OdpPortPicker value={draft.newPort} onChange={(newPort) => set({ newPort })} location={draft.location.point} />
          </fieldset>
        </>
      );
    case "device_swap":
      return (
        <>
          {subscription()}
          <Field label="SN ONT lama (opsional)" hint="Kosongkan bila ingin memakai SN yang tercatat">
            {(id, describedBy) => (
              // uppercase dipertahankan: nomor seri ONT ditulis kapital seperti di label perangkat (7.5)
              <Input id={id} aria-describedby={describedBy} value={draft.oldOnuSn} maxLength={12} onChange={(e) => set({ oldOnuSn: e.target.value })} placeholder="ZTEG00000001" className="font-mono uppercase" />
            )}
          </Field>
          <Field label="Alasan ganti">{(id) => <Input id={id} value={draft.reason} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />}</Field>
        </>
      );
  }
}
