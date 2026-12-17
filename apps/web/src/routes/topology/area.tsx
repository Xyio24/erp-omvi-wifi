import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Cable, Images, MapPin, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Textarea,
} from "../../components/ui";
import { api } from "../../lib/api";
import { areaTreeQuery, cableSummaryQuery, useApiMutation } from "../../lib/queries";
import type { AreaTree, CableTotal, NodeDetail, NodeStatus, TreeOdp, TreeRk } from "../../lib/types";
import { cn, formatDbm, formatMeters, STATUS_META, subscriptionColor, subscriptionMark } from "../../lib/utils";
import { LocationInput, locationFrom, type LocationValue } from "./location-input";
import { NodeDetailDialog } from "./node-detail";

const TOPOLOGY_KEYS = [["topology"]];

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
      <Field label="Penempatan">{(id) => <Input id={id} value={form.placement} onChange={set("placement")} placeholder="Tiang / dinding" />}</Field>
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
      <Field label="Tipe kabel">{(id) => <Input id={id} value={form.cableType} onChange={set("cableType")} placeholder="Drop core / ADSS 12 core" />}</Field>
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

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <>
          {title} <span className="ml-1 font-mono text-brand-700">{code}</span>
        </>
      }
      description={state.kind === "add-rk" || state.kind === "add-odp" ? "Kode dibuat otomatis dan tidak bisa diubah. 8 port dibuat otomatis." : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Simpan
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
function OdpPortsGrid({ odp }: { odp: TreeOdp }) {
  return (
    <div className="grid grid-cols-4 gap-1">
      {odp.ports.map((p) => {
        const s = p.subscription;
        const mark = s ? subscriptionMark(s.status, s.isFasum) : "solid";
        const color = s ? subscriptionColor(s.status, s.isFasum) : undefined;
        return (
          <div
            key={p.id}
            title={s ? `${s.customerCode} · ${s.customerName} · ${STATUS_META[s.status]?.label ?? s.status}${s.isFasum ? " · Fasum" : ""}` : `Port ${p.portNo} kosong`}
            className={cn(
              "flex h-9 flex-col items-center justify-center rounded border text-[10px] leading-tight",
              !s && "border-dashed border-slate-300 text-slate-400",
              s && mark === "solid" && "border-transparent text-white",
              s && mark === "outline" && "border-transparent text-white ring-2 ring-ink ring-inset",
              s && mark === "ring" && "border-2 bg-white text-ink",
            )}
            style={s ? (mark === "ring" ? { borderColor: color } : { backgroundColor: color }) : undefined}
          >
            <span className="font-semibold">{p.portNo}</span>
            {s && <span className="font-mono">{s.customerCode}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** "1,2 km kabel (4 jalur)" dari ringkasan /api/cables/summary. */
function CableTotalText({ total }: { total: CableTotal | undefined }) {
  if (!total) return <span className="text-slate-400">belum ada jalur kabel di peta</span>;
  return (
    <span>
      {formatMeters(total.totalM)} kabel ({total.count} jalur)
    </span>
  );
}

function RkCard({ rk, cable, onDialog }: { rk: TreeRk; cable: CableTotal | undefined; onDialog: (d: DialogState) => void }) {
  const odpCount = rk.ports.filter((p) => p.odp).length;
  const used = rk.ports.reduce((n, p) => n + (p.odp?.ports.filter((x) => x.subscription).length ?? 0), 0);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            RK {rk.rkNo} <span className="font-mono text-sm font-normal text-brand-700">{rk.code}</span>
            {rk.status !== "active" && <Badge tone="amber">{rk.status === "planned" ? "rencana" : "nonaktif"}</Badge>}
          </CardTitle>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span>Input {formatDbm(rk.inputPowerDbm)}</span>
            <span>
              {odpCount}/8 ODP · {used} pelanggan
            </span>
            <span className="inline-flex items-center gap-1" title="Total panjang jalur kabel yang tergambar di peta untuk RK ini">
              <Cable className="size-3" /> <CableTotalText total={cable} />
            </span>
            {rk.location ? (
              <span className="inline-flex items-center gap-0.5">
                <MapPin className="size-3" /> ada titik
              </span>
            ) : (
              <Badge tone="amber">tanpa koordinat</Badge>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={() => onDialog({ kind: "detail-rk", rk })}>
            <Images className="size-3.5" /> Detail & foto
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onDialog({ kind: "edit-rk", rk })}>
            <Pencil className="size-3.5" /> Ubah
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {rk.ports.map((port) =>
          port.odp ? (
            <div key={port.id} className="rounded-lg border border-slate-200 p-2.5">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase text-slate-400">Port RK {port.portNo}</p>
                  <button
                    type="button"
                    className="block max-w-full truncate font-mono text-sm font-semibold text-slate-800 hover:text-brand-700 hover:underline"
                    onClick={() => onDialog({ kind: "detail-odp", odp: port.odp! })}
                    title="Detail & foto"
                  >
                    {port.odp.code}
                  </button>
                  <p className="text-[11px] text-slate-500">
                    {port.odp.ports.filter((p) => p.subscription).length}/8 terpakai · {formatDbm(port.odp.inputPowerDbm)}
                  </p>
                </div>
                <div className="flex shrink-0">
                  <button
                    type="button"
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    onClick={() => onDialog({ kind: "detail-odp", odp: port.odp! })}
                    aria-label={`Detail & foto ${port.odp.code}`}
                    title="Detail & foto"
                  >
                    <Images className="size-3.5" />
                  </button>
                  <button
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    onClick={() => onDialog({ kind: "edit-odp", odp: port.odp! })}
                    aria-label={`Ubah ${port.odp.code}`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </div>
              </div>
              <OdpPortsGrid odp={port.odp} />
            </div>
          ) : (
            <button
              key={port.id}
              onClick={() => onDialog({ kind: "add-odp", rk, rkPort: port.portNo })}
              className="flex min-h-28 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 text-sm text-slate-500 transition-colors hover:border-brand-500 hover:bg-brand-50 hover:text-brand-800"
            >
              <span className="text-[11px] font-medium uppercase text-slate-400">Port RK {port.portNo}</span>
              <span className="inline-flex items-center gap-1">
                <Plus className="size-3.5" /> ODP
              </span>
            </button>
          ),
        )}
      </CardContent>
    </Card>
  );
}

export function AreaPage({ areaId }: { areaId: string }) {
  const tree = useQuery(areaTreeQuery(areaId));
  const cables = useQuery(cableSummaryQuery);
  const [dialog, setDialog] = useState<DialogState>(null);

  if (tree.isPending) return <Page><LoadingBlock /></Page>;
  if (tree.isError) return <Page><ErrorBlock error={tree.error} onRetry={() => void tree.refetch()} /></Page>;

  const area = tree.data;
  const missingRks = [1, 2].filter((n) => !area.rks.some((r) => r.rkNo === n));

  return (
    <Page>
      <Link to="/topology" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> Topologi
      </Link>
      <PageHeader
        title={
          <>
            Area {area.name} <span className="font-mono text-base font-normal text-brand-700">{area.portCode ?? area.shortCode}</span>
          </>
        }
        description="PON → splitter 1:2 → RK 1 & RK 2 → 8 port RK → ODP → 8 port pelanggan. Warna port = status layanan."
        actions={
          area.portCode &&
          missingRks.map((n) => (
            <Button key={n} onClick={() => setDialog({ kind: "add-rk", rkNo: n })}>
              <Plus className="size-4" /> Tambah RK {n}
            </Button>
          ))
        }
      />

      {!area.portCode && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Area ini belum terhubung ke PON port OLT, jadi RK belum bisa dibuat.
        </div>
      )}

      <p className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-600" title="Kabel dihitung per RK lewat ujungnya (RK/ODP), atau lewat cakupan area">
        <Cable className="size-4 text-slate-400" /> Jalur kabel area: <CableTotalText total={cables.data?.areas.find((a) => a.areaId === area.id)} />
      </p>

      <div className="mb-4 flex flex-wrap gap-3 text-xs text-slate-600">
        {(["active", "isolated", "pending_install", "fasum"] as const).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span
              className={cn("size-3 rounded-sm", STATUS_META[k]!.mark === "outline" && "ring-2 ring-ink ring-inset")}
              style={{ backgroundColor: STATUS_META[k]!.color }}
            />
            {STATUS_META[k]!.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-sm border border-dashed border-slate-400" /> Kosong
        </span>
      </div>

      <div className="space-y-6">
        {area.rks.map((rk) => (
          <RkCard key={rk.id} rk={rk} cable={cables.data?.rks.find((r) => r.rkId === rk.id)} onDialog={setDialog} />
        ))}
      </div>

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
      {dialog && dialog.kind !== "detail-rk" && dialog.kind !== "detail-odp" && (
        <NodeDialog key={JSON.stringify(dialog.kind)} state={dialog} area={area} onClose={() => setDialog(null)} />
      )}
    </Page>
  );
}
