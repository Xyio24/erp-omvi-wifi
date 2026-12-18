/**
 * Topologi FTTH: daftar area (1 PON = 1 area) dan OLT beserta PON port-nya. Semua peran boleh membaca;
 * tombol tambah/ubah hanya untuk admin/NOC (owner & super_admin selalu boleh), sama dengan RBAC API topologi.
 * Mode OLT yang tampil adalah mode EFEKTIF (saklar OLT + saklar simulasi global), bukan hanya saklar OLT.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound, Plus, Server } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingState,
  ModeChip,
  PageHeader,
  Select,
  STRETCHED_LINK,
  StatusGlyph,
  StatusTag,
  Textarea,
  type Column,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useDeviceModes, type DeviceModes } from "../../lib/device-modes";
import { areasQuery, cableSummaryQuery, meQuery, oltsQuery, useApiMutation } from "../../lib/queries";
import type { AreaSummary, Olt } from "../../lib/types";
import { cn, formatMeters } from "../../lib/utils";
import { canEditTopology, oltDeviceName, oltEffectiveMode } from "./access";
import { LocationInput, type LocationValue } from "./location-input";

const TOPOLOGY_KEYS = [["topology"]];

// ---------------------------------------------------------------------------
// Dialog: OLT
// ---------------------------------------------------------------------------
function OltDialog({ open, onClose, olt }: { open: boolean; onClose: () => void; olt?: Olt | null }) {
  const editing = Boolean(olt);
  const [form, setForm] = useState({
    name: olt?.name ?? "",
    model: olt?.model ?? "C320",
    mgmtHost: olt?.mgmtHost ?? "",
    cliProtocol: (olt?.cliProtocol ?? "telnet") as "telnet" | "ssh",
    cliPort: olt?.cliPort ? String(olt.cliPort) : "",
    cliUsername: olt?.cliUsername ?? "",
    cliPassword: "",
    snmpCommunity: "",
    notes: olt?.notes ?? "",
  });
  const [location, setLocation] = useState<LocationValue>({ raw: "", point: olt?.location ?? null });
  const save = useApiMutation({
    fn: () => {
      // Kata sandi/komunitas kosong saat mengubah = tidak diubah (tidak dikirim)
      const body = {
        ...form,
        cliPort: form.cliPort.trim() === "" ? null : Number(form.cliPort),
        cliPassword: form.cliPassword || undefined,
        snmpCommunity: form.snmpCommunity || undefined,
        location: location.point,
      };
      return editing ? api(`/topology/olts/${olt!.id}`, { method: "PATCH", body }) : api("/topology/olts", { method: "POST", body });
    },
    invalidate: [...TOPOLOGY_KEYS, ["olt"]],
    success: editing ? "OLT diperbarui" : "OLT ditambahkan",
    onSuccess: onClose,
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={editing ? `Ubah OLT ${olt!.name}` : "Tambah OLT"}
      description={
        editing
          ? "Kosongkan password atau community bila tidak ingin diubah. Kredensial disimpan terenkripsi dan tidak pernah ditampilkan kembali."
          : "Kredensial disimpan terenkripsi dan tidak pernah ditampilkan kembali."
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name} onClick={() => save.mutate(undefined)}>
            {editing ? "Simpan perubahan" : "Tambah OLT"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama OLT">{(id) => <Input id={id} value={form.name} onChange={set("name")} placeholder="OLT Pusat" />}</Field>
        <Field label="Model">
          {(id) => (
            <Select id={id} value={form.model} onChange={set("model")}>
              <option value="C320">ZTE C320</option>
              <option value="C300">ZTE C300</option>
            </Select>
          )}
        </Field>
        <Field label="IP manajemen">{(id) => <Input id={id} value={form.mgmtHost} onChange={set("mgmtHost")} placeholder="192.0.2.10" />}</Field>
        <Field label="Protokol CLI">
          {(id) => (
            <Select id={id} value={form.cliProtocol} onChange={set("cliProtocol")}>
              <option value="telnet">Telnet</option>
              <option value="ssh">SSH</option>
            </Select>
          )}
        </Field>
        <Field label="Port CLI" hint="Kosongkan untuk port bawaan (Telnet 23, SSH 22)">
          {(id) => <Input id={id} type="number" min={1} max={65535} value={form.cliPort} onChange={set("cliPort")} placeholder={form.cliProtocol === "ssh" ? "22" : "23"} />}
        </Field>
        <Field label="Username CLI">{(id) => <Input id={id} value={form.cliUsername} onChange={set("cliUsername")} autoComplete="off" />}</Field>
        <Field label="Password CLI" hint={editing && olt!.hasCliPassword ? "Sudah tersimpan; isi hanya untuk menggantinya" : undefined}>
          {(id) => <Input id={id} type="password" value={form.cliPassword} onChange={set("cliPassword")} autoComplete="new-password" />}
        </Field>
        <Field label="SNMP community (read)" hint="Untuk memantau redaman dan status ONU">
          {(id) => <Input id={id} type="password" value={form.snmpCommunity} onChange={set("snmpCommunity")} autoComplete="off" />}
        </Field>
        <LocationInput label="Lokasi OLT" value={location} onChange={setLocation} />
        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={set("notes")} />}
        </Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Dialog: PON port
// ---------------------------------------------------------------------------
function PonDialog({ olt, onClose }: { olt: Olt | null; onClose: () => void }) {
  const [shelf, setShelf] = useState("1");
  const [slot, setSlot] = useState("1");
  const [count, setCount] = useState("8");
  const save = useApiMutation({
    fn: () =>
      api(`/topology/olts/${olt!.id}/pon-ports`, {
        method: "POST",
        body: { shelf: Number(shelf), slot: Number(slot), ports: Array.from({ length: Number(count) }, (_, i) => i + 1) },
      }),
    invalidate: TOPOLOGY_KEYS,
    success: "PON port ditambahkan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open={Boolean(olt)}
      onClose={onClose}
      title={`Tambah PON port di ${olt?.name ?? "OLT"}`}
      description="Kode PON mengikuti format shelf.slot.port (contoh 1.1.1 = gpon-olt_1/1/1). Port yang sudah ada dilewati."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>
            Tambah PON port
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-4">
        <Field label="Shelf">{(id) => <Input id={id} type="number" min={0} value={shelf} onChange={(e) => setShelf(e.target.value)} />}</Field>
        <Field label="Slot">{(id) => <Input id={id} type="number" min={0} value={slot} onChange={(e) => setSlot(e.target.value)} />}</Field>
        <Field label="Jumlah port">
          {(id) => (
            <Select id={id} value={count} onChange={(e) => setCount(e.target.value)}>
              <option value="8">8 (GTGO)</option>
              <option value="16">16 (GTGH)</option>
            </Select>
          )}
        </Field>
      </div>
      <p className="mt-3 text-sm text-ink-soft">
        Port yang dibuat:{" "}
        <span className="font-mono text-ink">
          {shelf}.{slot}.1 sampai {shelf}.{slot}.{count}
        </span>
      </p>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Dialog: Area
// ---------------------------------------------------------------------------
function AreaDialog({ open, onClose, olts }: { open: boolean; onClose: () => void; olts: Olt[] }) {
  const [name, setName] = useState("");
  const [shortCode, setShortCode] = useState("");
  const [ponPortId, setPonPortId] = useState("");
  const areas = useQuery(areasQuery);
  const usedPon = new Set((areas.data ?? []).map((a) => a.ponPortId).filter(Boolean));
  const pon = olts.flatMap((o) => o.ponPorts.map((p) => ({ ...p, oltName: o.name }))).find((p) => p.id === ponPortId);

  const save = useApiMutation({
    fn: () => api("/topology/areas", { method: "POST", body: { name, shortCode, ponPortId: ponPortId || null } }),
    invalidate: TOPOLOGY_KEYS,
    success: "Area ditambahkan",
    onSuccess: onClose,
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Tambah area"
      description="Satu PON port untuk satu area. Dari PON, splitter 1:2 membagi ke RK 1 dan RK 2."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!name || !shortCode} onClick={() => save.mutate(undefined)}>
            Tambah area
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nama area">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sukamaju" />}</Field>
        <Field label="Singkatan" hint="2 sampai 10 huruf atau angka, diawali huruf. Dipakai di kode RK/ODP; tidak bisa diubah setelah ada RK.">
          {(id) => (
            <Input
              id={id}
              value={shortCode}
              onChange={(e) => setShortCode(e.target.value.toUpperCase())}
              placeholder="ABC"
              maxLength={10}
              // Kode area memang huruf kapital (data), bukan gaya label
              className="font-mono"
            />
          )}
        </Field>
        <Field label="PON port OLT" hint="PON yang sudah dipakai area lain tidak bisa dipilih.">
          {(id) => (
            <Select id={id} value={ponPortId} onChange={(e) => setPonPortId(e.target.value)}>
              <option value="">Pilih PON</option>
              {olts.map((o) => (
                <optgroup key={o.id} label={o.name}>
                  {o.ponPorts.map((p) => (
                    <option key={p.id} value={p.id} disabled={usedPon.has(p.id)}>
                      {p.code} {usedPon.has(p.id) ? "(dipakai)" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
        {shortCode && pon && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-control bg-surface-raised px-3 py-2 text-sm text-ink">
            <dt className="text-ink-muted">Kode port area</dt>
            <dd className="font-mono font-semibold">
              {shortCode} {pon.code}
            </dd>
            <dt className="text-ink-muted">RK pertama</dt>
            <dd className="font-mono">
              {shortCode} {pon.code}.1
            </dd>
          </dl>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Bagian OLT
// ---------------------------------------------------------------------------
function OltRow({ olt, areas, modes, canEdit, onEdit, onAddPon }: { olt: Olt; areas: readonly AreaSummary[]; modes: DeviceModes | undefined; canEdit: boolean; onEdit: () => void; onAddPon: () => void }) {
  const eff = oltEffectiveMode(olt, modes);
  const device = oltDeviceName(olt.name);
  const areaByPon = new Map(areas.filter((a) => a.ponPortId).map((a) => [a.ponPortId!, a]));
  const used = olt.ponPorts.filter((p) => areaByPon.has(p.id)).length;
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4">
      <div className="min-w-0 space-y-2">
        <h3 className="font-semibold text-ink">
          {olt.name} <span className="font-normal text-ink-muted">{`${olt.vendor} ${olt.model}`}</span>
        </h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
          <span className="font-mono">
            {olt.mgmtHost ?? "IP manajemen belum diisi"}
            {olt.cliProtocol ? ` (${olt.cliProtocol === "ssh" ? "SSH" : "Telnet"}${olt.cliPort ? ` port ${olt.cliPort}` : ""})` : ""}
          </span>
          {olt.hasCliPassword && (
            <span className="inline-flex items-center gap-1 text-ink-soft">
              {/* KeyRound = kredensial CLI */}
              <KeyRound className="size-3.5" aria-hidden /> Kredensial CLI tersimpan
            </span>
          )}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <ModeChip mode={eff.mode} device={device} />
          <span className="text-ink-soft">{eff.reason}</span>
        </p>
        {olt.ponPorts.length === 0 ? (
          <p className="text-sm text-ink-muted">Belum ada PON port.</p>
        ) : (
          <div>
            <p className="text-sm text-ink-soft">
              {olt.ponPorts.length} PON port, {used} dipakai area, {olt.ponPorts.length - used} kosong
            </p>
            <ul aria-label={`PON port ${olt.name}`} className="mt-1.5 flex flex-wrap gap-1.5">
              {olt.ponPorts.map((p) => {
                const area = areaByPon.get(p.id);
                return (
                  <li
                    key={p.id}
                    title={area ? `Dipakai area ${area.name}` : "Belum dipakai area"}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-chip px-2 py-0.5 font-mono text-xs",
                      area ? "bg-primary-subtle text-primary-ink" : "bg-surface-sunken text-ink",
                    )}
                  >
                    <StatusGlyph shape={area ? "dot" : "ring"} />
                    {p.code}
                    <span className="sr-only">{area ? `, dipakai area ${area.name}` : ", kosong"}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onEdit} aria-label={`Ubah OLT ${olt.name}`}>
            Ubah OLT
          </Button>
          <Button size="sm" variant="outline" onClick={onAddPon} aria-label={`Tambah PON port di ${olt.name}`}>
            <Plus className="size-4" aria-hidden /> Tambah PON port
          </Button>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------
export function TopologyPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles;
  const canEdit = canEditTopology(roles ?? []);
  const modes = useDeviceModes(roles);
  const olts = useQuery(oltsQuery);
  const areas = useQuery(areasQuery);
  const cables = useQuery(cableSummaryQuery);
  const [dialog, setDialog] = useState<"olt" | "area" | null>(null);
  const [ponFor, setPonFor] = useState<Olt | null>(null);
  const [editOlt, setEditOlt] = useState<Olt | null>(null);
  const hasPon = Boolean(olts.data?.some((o) => o.ponPorts.length));

  const columns: Column<AreaSummary>[] = [
    {
      key: "name",
      header: "Area",
      mobile: "title",
      cell: (a) => (
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          <Link to="/topology/areas/$areaId" params={{ areaId: a.id }} className={cn("font-semibold text-primary-ink hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center", STRETCHED_LINK)}>
            {a.name}
          </Link>
          <span className="font-mono text-xs text-ink-muted">{a.shortCode}</span>
        </span>
      ),
    },
    {
      key: "port",
      header: "Kode port",
      cell: (a) => (a.portCode ? <span className="font-mono">{a.portCode}</span> : <StatusTag meta={{ label: "Belum ada PON", family: "warning" }} />),
    },
    { key: "olt", header: "OLT", cell: (a) => a.oltName ?? "Belum ada OLT" },
    // Satuan tertulis di bawah md (tabel menjadi daftar bertumpuk tanpa judul kolom)
    { key: "rk", header: "RK", numeric: true, cell: (a) => <>{a.rkCount} dari 2<span className="md:hidden"> RK</span></> },
    { key: "odp", header: "ODP", numeric: true, cell: (a) => <>{a.odpCount}<span className="md:hidden"> ODP</span></> },
    { key: "cust", header: "Pelanggan", numeric: true, cell: (a) => <>{a.customerCount} dari {a.capacity}<span className="md:hidden"> pelanggan</span></> },
    {
      key: "cable",
      header: "Panjang kabel di peta",
      numeric: true,
      cell: (a) => {
        if (cables.isError) return "Gagal dimuat";
        const m = cables.data?.areas.find((x) => x.areaId === a.id)?.totalM;
        return m ? formatMeters(m) : cables.isPending ? "Memuat…" : "Belum digambar";
      },
    },
  ];

  return (
    <Page>
      <PageHeader
        title="Topologi FTTH"
        description="Urutan jaringan: OLT, PON port (1 area), splitter 1:2, RK 1 dan RK 2 (1:8), ODP (1:8), rumah pelanggan. Maksimal 128 pelanggan per PON."
        actions={
          canEdit && (
            <>
              <Button variant="outline" onClick={() => setDialog("olt")}>
                <Server className="size-4" aria-hidden /> Tambah OLT
              </Button>
              <Button onClick={() => setDialog("area")} disabled={!hasPon} title={hasPon ? undefined : "Tambahkan PON port di OLT lebih dulu"}>
                <Plus className="size-4" aria-hidden /> Tambah area
              </Button>
            </>
          )
        }
      />

      {olts.isPending || areas.isPending ? (
        <LoadingState label="Memuat topologi…" rows={4} />
      ) : olts.isError ? (
        <ErrorBlock error={olts.error} onRetry={() => void olts.refetch()} />
      ) : areas.isError ? (
        <ErrorBlock error={areas.error} onRetry={() => void areas.refetch()} />
      ) : (
        <div className="space-y-6">
          <section aria-labelledby="topo-areas" className="space-y-3">
            <h2 id="topo-areas" className="text-lg font-semibold text-ink">
              Area
            </h2>
            <DataTable
              label="Daftar area"
              columns={columns}
              rows={areas.data}
              rowKey={(a) => a.id}
              interactiveRows
              empty={
                <EmptyState
                  title="Belum ada area"
                  action={
                    canEdit && hasPon ? (
                      <Button size="sm" onClick={() => setDialog("area")}>
                        <Plus className="size-4" aria-hidden /> Tambah area
                      </Button>
                    ) : undefined
                  }
                >
                  {canEdit ? "Tambahkan OLT beserta PON port-nya, lalu buat satu area untuk tiap PON." : "Area dibuat oleh admin atau NOC setelah OLT dan PON port tercatat."}
                </EmptyState>
              }
            />
          </section>

          <Card>
            <CardHeader>
              <CardTitle>OLT dan PON port</CardTitle>
            </CardHeader>
            <CardContent className="py-0">
              {olts.data.length === 0 ? (
                <EmptyState
                  className="my-4"
                  title="Belum ada OLT"
                  action={
                    canEdit ? (
                      <Button size="sm" onClick={() => setDialog("olt")}>
                        <Server className="size-4" aria-hidden /> Tambah OLT
                      </Button>
                    ) : undefined
                  }
                >
                  {canEdit ? "Tambahkan OLT ZTE C320 atau C300 lebih dulu." : "OLT dicatat oleh admin atau NOC."}
                </EmptyState>
              ) : (
                <ul className="divide-y divide-outline">
                  {olts.data.map((o) => (
                    <OltRow key={o.id} olt={o} areas={areas.data} modes={modes} canEdit={canEdit} onEdit={() => setEditOlt(o)} onAddPon={() => setPonFor(o)} />
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {canEdit && (
        <>
          <OltDialog key={dialog === "olt" ? "olt-open" : "olt"} open={dialog === "olt"} onClose={() => setDialog(null)} />
          <AreaDialog key={dialog === "area" ? "area-open" : "area"} open={dialog === "area"} onClose={() => setDialog(null)} olts={olts.data ?? []} />
          <OltDialog key={editOlt?.id ?? "olt-edit"} open={editOlt !== null} olt={editOlt} onClose={() => setEditOlt(null)} />
          <PonDialog key={ponFor?.id ?? "pon"} olt={ponFor} onClose={() => setPonFor(null)} />
        </>
      )}
    </Page>
  );
}
