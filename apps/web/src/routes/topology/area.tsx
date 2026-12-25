/**
 * Pohon satu area: PON, splitter 1:2, RK 1 dan RK 2 (8 port), ODP (8 port pelanggan). Port pelanggan tampil
 * sebagai daftar yang bisa dibaca pembaca layar: nomor port, glyph + label status, kode pelanggan (tautan ke
 * profil untuk peran yang boleh membaca pelanggan). Tambah/ubah RK & ODP hanya untuk admin/NOC.
 */
import { canReadCustomers } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Cable, Images, MapPin, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  ErrorBlock,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusGlyph,
  StatusTag,
  Textarea,
} from "../../components/ui";
import { api } from "../../lib/api";
import { areaTreeQuery, cableSummaryQuery, meQuery, useApiMutation } from "../../lib/queries";
import { FAMILY_CLASSES, FASUM_TAG, glyphOf, odpCapacityStatus, resolveStatus, SERVICE_STATUS, type StatusMeta } from "../../lib/status";
import type { AreaTree, CableTotal, NodeDetail, NodeStatus, TreeOdp, TreeOdpPort, TreeRk } from "../../lib/types";
import { cn, formatDbm, formatMeters } from "../../lib/utils";
import { canEditTopology } from "./access";
import { LocationInput, locationFrom, type LocationValue } from "./location-input";
import { NodeDetailDialog } from "./node-detail";

const TOPOLOGY_KEYS = [["topology"]];

/** Redaman input; kosong ditulis jelas (bukan tanda pisah). */
const dbm = (v: number | null) => (v === null ? "belum diukur" : formatDbm(v));

/** Status titik RK/ODP (bukan status layanan). */
const NODE_STATUS: Record<NodeStatus, StatusMeta> = {
  active: { label: "Aktif", family: "success" },
  planned: { label: "Rencana", family: "neutral", glyph: "clock" },
  inactive: { label: "Nonaktif", family: "neutral" },
};

// ---------------------------------------------------------------------------
// Form RK / ODP (dipakai untuk tambah & ubah)
// ---------------------------------------------------------------------------
interface NodeForm {
  status: NodeStatus;
  location: LocationValue;
  placement: string;
  distanceM: string;
  cableType: string;
  cableUsedM: string;
  inputPowerDbm: string;
  builtAt: string;
  notes: string;
}

const emptyForm = (): NodeForm => ({
  status: "active",
  location: { raw: "", point: null },
  placement: "",
  distanceM: "",
  cableType: "",
  cableUsedM: "",
  inputPowerDbm: "",
  builtAt: "",
  notes: "",
});

const str = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));

function formFrom(n: NodeDetail): NodeForm {
  return {
    status: n.status,
    location: n.location ? { ...locationFrom(n.location), raw: n.locationRaw || locationFrom(n.location).raw } : { raw: n.locationRaw ?? "", point: null },
    placement: str(n.placement),
    distanceM: str(n.distanceM),
    cableType: str(n.cableType),
    cableUsedM: str(n.cableUsedM),
    inputPowerDbm: str(n.inputPowerDbm),
    builtAt: str(n.builtAt),
    notes: str(n.notes),
  };
}

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));

function toPayload(f: NodeForm) {
  return {
    status: f.status,
    location: f.location.point,
    locationRaw: f.location.raw || null,
    placement: f.placement,
    distanceM: num(f.distanceM),
    cableType: f.cableType,
    cableUsedM: num(f.cableUsedM),
    inputPowerDbm: num(f.inputPowerDbm),
    builtAt: f.builtAt || null,
    notes: f.notes,
  };
}

function NodeFields({ form, setForm }: { form: NodeForm; setForm: (f: NodeForm) => void }) {
  const set = (k: keyof NodeForm) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <LocationInput value={form.location} onChange={(location) => setForm({ ...form, location })} className="sm:col-span-2" />
      <Field label="Penempatan">{(id) => <Input id={id} value={form.placement} onChange={set("placement")} placeholder="Tiang atau dinding" />}</Field>
      <Field label="Status">
        {(id) => (
          <Select id={id} value={form.status} onChange={set("status")}>
            <option value="active">Aktif</option>
            <option value="planned">Rencana</option>
            <option value="inactive">Nonaktif</option>
          </Select>
        )}
      </Field>
      <Field label="Redaman input (dBm)">
        {(id) => <Input id={id} inputMode="decimal" value={form.inputPowerDbm} onChange={set("inputPowerDbm")} placeholder="-18.5" />}
      </Field>
      <Field label="Tanggal bangun">{(id) => <Input id={id} type="date" value={form.builtAt} onChange={set("builtAt")} />}</Field>
      <Field label="Tipe kabel">{(id) => <Input id={id} value={form.cableType} onChange={set("cableType")} placeholder="Drop core atau ADSS 12 core" />}</Field>
      <Field label="Kabel terpakai (m)">{(id) => <Input id={id} inputMode="decimal" value={form.cableUsedM} onChange={set("cableUsedM")} />}</Field>
      <Field label="Jarak dari induk (m)">{(id) => <Input id={id} inputMode="decimal" value={form.distanceM} onChange={set("distanceM")} />}</Field>
      <Field label="Catatan" className="sm:col-span-2">
        {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={set("notes")} />}
      </Field>
    </div>
  );
}

type DialogState =
  | { kind: "add-rk"; rkNo: number }
  | { kind: "edit-rk"; rk: TreeRk }
  | { kind: "add-odp"; rk: TreeRk; rkPort: number }
  | { kind: "edit-odp"; odp: TreeOdp }
  | { kind: "detail-rk"; rk: TreeRk }
  | { kind: "detail-odp"; odp: TreeOdp }
  | null;

type FormDialogState = Extract<DialogState, { kind: "add-rk" | "edit-rk" | "add-odp" | "edit-odp" }>;

function NodeDialog({ state, area, onClose }: { state: FormDialogState; area: AreaTree; onClose: () => void }) {
  const existing = state.kind === "edit-rk" ? state.rk : state.kind === "edit-odp" ? state.odp : null;
  const [form, setForm] = useState<NodeForm>(existing ? formFrom(existing) : emptyForm());

  const code =
    state.kind === "add-rk"
      ? `${area.portCode}.${state.rkNo}`
      : state.kind === "add-odp"
        ? `${state.rk.code}.${state.rkPort}`
        : state.kind === "edit-rk"
          ? state.rk.code
          : state.odp.code;

  const save = useApiMutation({
    fn: () => {
      const body = toPayload(form);
      switch (state.kind) {
        case "add-rk":
          return api("/topology/rks", { method: "POST", body: { ...body, areaId: area.id, rkNo: state.rkNo } });
        case "edit-rk":
          return api(`/topology/rks/${state.rk.id}`, { method: "PATCH", body });
        case "add-odp":
          return api("/topology/odps", { method: "POST", body: { ...body, rkId: state.rk.id, rkPort: state.rkPort } });
        case "edit-odp":
          return api(`/topology/odps/${state.odp.id}`, { method: "PATCH", body });
      }
    },
    invalidate: TOPOLOGY_KEYS,
    success: state.kind.startsWith("add") ? `${code} ditambahkan` : `${code} disimpan`,
    onSuccess: onClose,
  });

  const title = { "add-rk": "Tambah RK", "edit-rk": "Ubah RK", "add-odp": "Tambah ODP", "edit-odp": "Ubah ODP" }[state.kind];
  const adding = state.kind === "add-rk" || state.kind === "add-odp";

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <>
          {title} <span className="ml-1 font-mono">{code}</span>
        </>
      }
      description={adding ? "Kode dibuat otomatis dan tidak bisa diubah. 8 port dibuat otomatis." : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            {adding ? title : "Simpan perubahan"}
          </Button>
        </>
      }
    >
      <NodeFields form={form} setForm={setForm} />
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Tampilan pohon
// ---------------------------------------------------------------------------

/** Status layanan satu port; Fasum ditandai sebagai tambahan (bukan pengganti status). */
function portStatus(p: TreeOdpPort): { meta: StatusMeta; fasum: boolean } | null {
  const s = p.subscription;
  if (!s) return null;
  return { meta: resolveStatus(SERVICE_STATUS, s.status), fasum: s.isFasum && s.status !== "terminated" };
}

/**
 * Port pelanggan ODP: daftar 8 sel (2 kolom), tiap sel minimal 44px. Teks gelap di atas tint keluarga status
 * (bukan teks putih 10px di atas hijau/kuning), glyph + label status selalu terlihat, kode pelanggan penuh di
 * nama aksesibel.
 */
function OdpPortList({ odp, linkCustomers }: { odp: TreeOdp; linkCustomers: boolean }) {
  return (
    <ul aria-label={`Port pelanggan ODP ${odp.code}`} className="grid grid-cols-2 gap-1.5">
      {odp.ports.map((p) => {
        const st = portStatus(p);
        const s = p.subscription;
        if (!s || !st) {
          return (
            <li key={p.id} className="flex min-h-11 items-center gap-2 rounded-chip border border-dashed border-outline-strong px-2 text-xs text-ink-muted">
              <span className="font-semibold tabular-nums text-ink">{p.portNo}</span> Kosong
            </li>
          );
        }
        const label = `${st.meta.label}${st.fasum ? `, ${FASUM_TAG.label}` : ""}`;
        const body = (
          <>
            <span className="flex min-w-0 items-start gap-1.5">
              <span className="font-semibold tabular-nums">{p.portNo}</span>
              <StatusGlyph shape={glyphOf(st.meta)} className="mt-[3px]" />
              {/* Label status dibiarkan membungkus (bukan dipotong): "Menunggu pasang" harus terbaca utuh */}
              <span className="min-w-0 break-words">{label}</span>
            </span>
            <span className="block truncate font-mono text-ink">{s.customerCode}</span>
            <span className="sr-only">{s.customerName}</span>
          </>
        );
        const cls = cn("flex min-h-11 flex-col justify-center rounded-chip px-2 py-1 text-xs", FAMILY_CLASSES[st.meta.family].tag);
        return (
          <li key={p.id} title={`${s.customerCode}, ${s.customerName}, ${label}`}>
            {linkCustomers ? (
              <Link to="/customers/$customerId" params={{ customerId: s.customerId }} className={cn(cls, "underline-offset-2 hover:underline")}>
                {body}
              </Link>
            ) : (
              <div className={cls}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** "1,2 km kabel (4 jalur)" dari ringkasan /api/cables/summary. */
function CableTotalText({ total, failed }: { total: CableTotal | undefined; failed?: boolean }) {
  if (failed) return <span>ringkasan kabel gagal dimuat</span>;
  if (!total) return <span>belum ada jalur kabel di peta</span>;
  return (
    <span>
      {formatMeters(total.totalM)} kabel ({total.count} jalur)
    </span>
  );
}

function OdpCell({ odp, rkPort, canEdit, linkCustomers, onDialog }: { odp: TreeOdp; rkPort: number; canEdit: boolean; linkCustomers: boolean; onDialog: (d: DialogState) => void }) {
  const used = odp.ports.filter((p) => p.subscription).length;
  const free = odp.ports.length - used;
  return (
    <li className="rounded-control border border-outline p-3">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-ink-muted">Port RK {rkPort}</p>
          <h3 className="truncate font-mono text-sm font-semibold text-ink">{odp.code}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
            <StatusTag meta={odpCapacityStatus(free)} />
            <span>
              {used} dari {odp.ports.length} terpakai, input {dbm(odp.inputPowerDbm)}
            </span>
          </p>
        </div>
        <div className="flex shrink-0">
          <Button size="icon" variant="ghost" onClick={() => onDialog({ kind: "detail-odp", odp })} aria-label={`Detail dan foto ODP ${odp.code}`} title="Detail dan foto">
            {/* Images = galeri foto titik */}
            <Images className="size-4" aria-hidden />
          </Button>
          {canEdit && (
            <Button size="icon" variant="ghost" onClick={() => onDialog({ kind: "edit-odp", odp })} aria-label={`Ubah ODP ${odp.code}`} title="Ubah ODP">
              <Pencil className="size-4" aria-hidden />
            </Button>
          )}
        </div>
      </div>
      <OdpPortList odp={odp} linkCustomers={linkCustomers} />
    </li>
  );
}

function RkCard({
  rk,
  cable,
  cableFailed,
  canEdit,
  linkCustomers,
  onDialog,
}: {
  rk: TreeRk;
  cable: CableTotal | undefined;
  cableFailed: boolean;
  canEdit: boolean;
  linkCustomers: boolean;
  onDialog: (d: DialogState) => void;
}) {
  const odpCount = rk.ports.filter((p) => p.odp).length;
  const used = rk.ports.reduce((n, p) => n + (p.odp?.ports.filter((x) => x.subscription).length ?? 0), 0);
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            RK {rk.rkNo} <span className="font-mono text-sm font-normal text-ink-soft">{rk.code}</span>
            {rk.status !== "active" && <StatusTag meta={NODE_STATUS[rk.status]} />}
          </CardTitle>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <span>Input {dbm(rk.inputPowerDbm)}</span>
            <span>
              {odpCount} dari 8 ODP, {used} pelanggan
            </span>
            <span className="inline-flex items-center gap-1" title="Total panjang jalur kabel yang tergambar di peta untuk RK ini">
              {/* Cable = jalur kabel */}
              <Cable className="size-3.5" aria-hidden /> <CableTotalText total={cable} failed={cableFailed} />
            </span>
            {rk.location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" aria-hidden /> Titik koordinat tercatat
              </span>
            ) : (
              <StatusTag meta={{ label: "Tanpa koordinat", family: "warning" }} />
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => onDialog({ kind: "detail-rk", rk })}>
            <Images className="size-4" aria-hidden /> Detail dan foto
          </Button>
          {canEdit && (
            <Button size="sm" variant="outline" onClick={() => onDialog({ kind: "edit-rk", rk })}>
              <Pencil className="size-4" aria-hidden /> Ubah RK {rk.rkNo}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <ul aria-label={`Port RK ${rk.rkNo}`} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {rk.ports.map((port) =>
            port.odp ? (
              <OdpCell key={port.id} odp={port.odp} rkPort={port.portNo} canEdit={canEdit} linkCustomers={linkCustomers} onDialog={onDialog} />
            ) : canEdit ? (
              <li key={port.id}>
                <button
                  type="button"
                  onClick={() => onDialog({ kind: "add-odp", rk, rkPort: port.portNo })}
                  className="flex min-h-16 w-full flex-col sm:min-h-28 items-center justify-center gap-1 rounded-control border border-dashed border-outline-strong text-sm text-ink transition-colors hover:bg-surface-raised"
                >
                  <span className="text-xs text-ink-muted">Port RK {port.portNo} kosong</span>
                  <span className="inline-flex items-center gap-1 font-medium">
                    <Plus className="size-4" aria-hidden /> Tambah ODP
                  </span>
                </button>
              </li>
            ) : (
              <li key={port.id} className="flex min-h-16 sm:min-h-28 items-center justify-center rounded-control border border-dashed border-outline-strong text-sm text-ink-muted">
                Port RK {port.portNo} kosong
              </li>
            ),
          )}
        </ul>
      </CardContent>
    </Card>
  );
}

/** Keterangan warna port: glyph + label, sama dengan status layanan di seluruh aplikasi. */
function PortLegend() {
  const items: { meta: StatusMeta; text: string }[] = [
    { meta: SERVICE_STATUS.active!, text: "Aktif" },
    { meta: SERVICE_STATUS.pending_install!, text: "Menunggu pasang" },
    { meta: SERVICE_STATUS.isolated!, text: "Isolir" },
    { meta: SERVICE_STATUS.suspended!, text: "Ditangguhkan atau berhenti" },
  ];
  return (
    <ul aria-label="Keterangan port pelanggan" className="mb-4 flex flex-wrap gap-x-4 gap-y-2 text-sm text-ink-soft">
      {items.map((i) => (
        <li key={i.text} className="inline-flex items-center gap-1.5">
          <span className={cn("inline-flex size-5 items-center justify-center rounded-chip", FAMILY_CLASSES[i.meta.family].tag)}>
            <StatusGlyph shape={glyphOf(i.meta)} />
          </span>
          {i.text}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span className="size-5 rounded-chip border border-dashed border-outline-strong" aria-hidden /> Kosong
      </li>
      <li>Fasum ditulis di samping status.</li>
    </ul>
  );
}

export function AreaPage({ areaId }: { areaId: string }) {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const canEdit = canEditTopology(roles);
  const linkCustomers = canReadCustomers(roles);
  const tree = useQuery(areaTreeQuery(areaId));
  const cables = useQuery(cableSummaryQuery);
  const [dialog, setDialog] = useState<DialogState>(null);
  const breadcrumb = [
    <Link key="topo" to="/topology" className="text-primary-ink underline-offset-2 hover:underline">
      Topologi FTTH
    </Link>,
  ];

  if (tree.isPending)
    return (
      <Page>
        <PageHeader title="Area" pageTitle="Area topologi" breadcrumb={breadcrumb} />
        <LoadingState label="Memuat pohon area…" rows={4} />
      </Page>
    );
  if (tree.isError)
    return (
      <Page>
        <PageHeader title="Area" pageTitle="Area topologi" breadcrumb={breadcrumb} />
        <ErrorBlock error={tree.error} onRetry={() => void tree.refetch()} />
      </Page>
    );

  const area = tree.data;
  const missingRks = [1, 2].filter((n) => !area.rks.some((r) => r.rkNo === n));

  return (
    <Page>
      <PageHeader
        breadcrumb={breadcrumb}
        pageTitle={`Area ${area.name}`}
        title={
          <>
            Area {area.name} <span className="font-mono text-base font-normal text-ink-soft">{area.portCode ?? area.shortCode}</span>
          </>
        }
        description="Urutan: PON, splitter 1:2, RK 1 dan RK 2 (8 port), ODP (8 port pelanggan). Status port ditulis dengan glyph dan label."
        actions={
          canEdit &&
          area.portCode &&
          missingRks.map((n) => (
            <Button key={n} onClick={() => setDialog({ kind: "add-rk", rkNo: n })}>
              <Plus className="size-4" aria-hidden /> Tambah RK {n}
            </Button>
          ))
        }
      />

      {!area.portCode && (
        <p className="mb-4 flex items-start gap-2 rounded-control bg-warning-tint px-4 py-3 text-sm text-ink">
          <StatusGlyph shape="triangle" className="mt-1 text-warning-ink" />
          Area ini belum terhubung ke PON port OLT, jadi RK belum bisa dibuat. Hubungkan PON di halaman Topologi FTTH.
        </p>
      )}

      <p className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-soft" title="Kabel dihitung per RK lewat ujungnya (RK/ODP), atau lewat cakupan area">
        <Cable className="size-4" aria-hidden /> Jalur kabel area:{" "}
        <CableTotalText total={cables.data?.areas.find((a) => a.areaId === area.id)} failed={cables.isError} />
      </p>

      <PortLegend />

      {area.rks.length === 0 ? (
        <p className="rounded-control border border-dashed border-outline-strong bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          Belum ada RK di area ini.{canEdit && area.portCode ? " Tambahkan RK 1 lewat tombol di atas." : ""}
        </p>
      ) : (
        <div className="space-y-6">
          {area.rks.map((rk) => (
            <RkCard
              key={rk.id}
              rk={rk}
              cable={cables.data?.rks.find((r) => r.rkId === rk.id)}
              cableFailed={cables.isError}
              canEdit={canEdit}
              linkCustomers={linkCustomers}
              onDialog={setDialog}
            />
          ))}
        </div>
      )}

      {dialog?.kind === "detail-rk" && (
        <NodeDetailDialog
          key={`detail-${dialog.rk.id}`}
          target={{ type: "rk", node: dialog.rk }}
          onClose={() => setDialog(null)}
          onEdit={() => setDialog({ kind: "edit-rk", rk: dialog.rk })}
        />
      )}
      {dialog?.kind === "detail-odp" && (
        <NodeDetailDialog
          key={`detail-${dialog.odp.id}`}
          target={{ type: "odp", node: dialog.odp }}
          onClose={() => setDialog(null)}
          onEdit={() => setDialog({ kind: "edit-odp", odp: dialog.odp })}
        />
      )}
      {canEdit && dialog && dialog.kind !== "detail-rk" && dialog.kind !== "detail-odp" && (
        <NodeDialog key={JSON.stringify(dialog.kind)} state={dialog} area={area} onClose={() => setDialog(null)} />
      )}
    </Page>
  );
}
