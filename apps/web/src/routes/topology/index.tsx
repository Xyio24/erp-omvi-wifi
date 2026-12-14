import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound, Plus, Server } from "lucide-react";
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
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Textarea,
} from "../../components/ui";
import { api } from "../../lib/api";
import { areasQuery, cableSummaryQuery, oltsQuery, useApiMutation } from "../../lib/queries";
import type { Olt } from "../../lib/types";
import { formatMeters } from "../../lib/utils";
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
      description={editing ? "Kosongkan password/community bila tidak ingin diubah. Kredensial disimpan terenkripsi dan tidak pernah ditampilkan kembali." : "Kredensial disimpan terenkripsi dan tidak pernah ditampilkan kembali."}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!form.name} onClick={() => save.mutate(undefined)}>
            Simpan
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
        <Field label="IP manajemen">{(id) => <Input id={id} value={form.mgmtHost} onChange={set("mgmtHost")} placeholder="10.0.0.2" />}</Field>
        <Field label="Protokol CLI">
          {(id) => (
            <Select id={id} value={form.cliProtocol} onChange={set("cliProtocol")}>
              <option value="telnet">Telnet</option>
              <option value="ssh">SSH</option>
            </Select>
          )}
        </Field>
        <Field label="Port CLI" hint="Kosong = bawaan (telnet 23, SSH 22)">
          {(id) => <Input id={id} type="number" min={1} max={65535} value={form.cliPort} onChange={set("cliPort")} placeholder={form.cliProtocol === "ssh" ? "22" : "23"} />}
        </Field>
        <Field label="Username CLI">{(id) => <Input id={id} value={form.cliUsername} onChange={set("cliUsername")} autoComplete="off" />}</Field>
        <Field label="Password CLI" hint={editing && olt!.hasCliPassword ? "Sudah tersimpan; isi hanya untuk menggantinya" : undefined}>
          {(id) => <Input id={id} type="password" value={form.cliPassword} onChange={set("cliPassword")} autoComplete="new-password" />}
        </Field>
        <Field label="SNMP community (read)" hint="Untuk monitoring redaman & status ONU (Fase 5)">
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
      title={`Tambah PON port · ${olt?.name ?? ""}`}
      description="Kode PON mengikuti format shelf.slot.port (contoh 1.1.1 = gpon-olt_1/1/1). Port yang sudah ada dilewati."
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
      <p className="mt-3 font-mono text-xs text-slate-500">
        {shelf}.{slot}.1 … {shelf}.{slot}.{count}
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
      description="1 PON port = 1 area. Dari PON masuk splitter 1:2 → RK 1 & RK 2."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!name || !shortCode} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nama area">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sukamaju" />}</Field>
        <Field label="Singkatan" hint="2–10 huruf/angka, diawali huruf. Dipakai di kode RK/ODP; tidak bisa diubah setelah ada RK.">
          {(id) => (
            <Input
              id={id}
              value={shortCode}
              onChange={(e) => setShortCode(e.target.value.toUpperCase())}
              placeholder="DENG"
              maxLength={10}
              className="font-mono uppercase"
            />
          )}
        </Field>
        <Field label="PON port OLT">
          {(id) => (
            <Select id={id} value={ponPortId} onChange={(e) => setPonPortId(e.target.value)}>
              <option value="">— pilih PON —</option>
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
          <p className="rounded-md bg-brand-50 px-3 py-2 text-sm text-brand-900">
            Kode port area: <span className="font-mono font-semibold">{shortCode} {pon.code}</span> · RK pertama:{" "}
            <span className="font-mono">{shortCode} {pon.code}.1</span>
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------
export function TopologyPage() {
  const olts = useQuery(oltsQuery);
  const areas = useQuery(areasQuery);
  const cables = useQuery(cableSummaryQuery);
  const [dialog, setDialog] = useState<"olt" | "area" | null>(null);
  const [ponFor, setPonFor] = useState<Olt | null>(null);
  const [editOlt, setEditOlt] = useState<Olt | null>(null);

  return (
    <Page>
      <PageHeader
        title="Topologi FTTH"
        description="OLT → PON (1 area) → splitter 1:2 → RK 1 & 2 (1:8) → ODP (1:8) → pelanggan. Maks. 128 pelanggan per PON."
        actions={
          <>
            <Button variant="outline" onClick={() => setDialog("olt")}>
              <Server className="size-4" /> Tambah OLT
            </Button>
            <Button onClick={() => setDialog("area")} disabled={!olts.data?.some((o) => o.ponPorts.length)}>
              <Plus className="size-4" /> Tambah area
            </Button>
          </>
        }
      />

      {olts.isPending || areas.isPending ? (
        <LoadingBlock />
      ) : olts.isError ? (
        <ErrorBlock error={olts.error} onRetry={() => void olts.refetch()} />
      ) : areas.isError ? (
        <ErrorBlock error={areas.error} onRetry={() => void areas.refetch()} />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Area</CardTitle>
            </CardHeader>
            {areas.data.length === 0 ? (
              <CardContent>
                <EmptyState title="Belum ada area">Tambahkan OLT beserta PON port-nya, lalu buat area untuk tiap PON.</EmptyState>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5">Area</th>
                      <th className="px-5 py-2.5">Kode port</th>
                      <th className="px-5 py-2.5">OLT</th>
                      <th className="px-5 py-2.5 text-right">RK</th>
                      <th className="px-5 py-2.5 text-right">ODP</th>
                      <th className="px-5 py-2.5 text-right">Pelanggan</th>
                      <th className="px-5 py-2.5 text-right" title="Total panjang jalur kabel yang tergambar di peta">
                        Kabel
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {areas.data.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <Link to="/topology/areas/$areaId" params={{ areaId: a.id }} className="font-medium text-brand-700 hover:underline">
                            {a.name}
                          </Link>
                          <span className="ml-2 font-mono text-xs text-slate-400">{a.shortCode}</span>
                        </td>
                        <td className="px-5 py-3 font-mono">{a.portCode ?? <Badge tone="amber">belum ada PON</Badge>}</td>
                        <td className="px-5 py-3 text-slate-600">{a.oltName ?? "–"}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{a.rkCount}/2</td>
                        <td className="px-5 py-3 text-right tabular-nums">{a.odpCount}</td>
                        <td className="px-5 py-3 text-right tabular-nums">
                          {a.customerCount}/{a.capacity}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-slate-600">
                          {formatMeters(cables.data?.areas.find((x) => x.areaId === a.id)?.totalM)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>OLT & PON port</CardTitle>
            </CardHeader>
            <CardContent>
              {olts.data.length === 0 ? (
                <EmptyState icon={<Server className="size-8" />} title="Belum ada OLT">
                  Tambahkan OLT ZTE C320/C300 lebih dulu.
                </EmptyState>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {olts.data.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-start justify-between gap-4 py-3">
                      <div>
                        <p className="font-medium text-slate-900">
                          {o.name} <span className="text-sm font-normal text-slate-500">· {o.vendor} {o.model}</span>
                        </p>
                        <p className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                          {o.mgmtHost ?? "IP belum diisi"} · {o.cliProtocol?.toUpperCase()}
                          {o.cliPort ? `:${o.cliPort}` : ""}
                          {o.hasCliPassword && (
                            <Badge tone="green">
                              <KeyRound className="size-3" /> kredensial tersimpan
                            </Badge>
                          )}
                          <Badge tone={o.liveMode ? "red" : "amber"}>{o.liveMode ? "live aktif" : "dry-run"}</Badge>
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {o.ponPorts.length === 0 ? (
                            <span className="text-xs text-slate-400">Belum ada PON port</span>
                          ) : (
                            o.ponPorts.map((p) => (
                              <Badge key={p.id} tone={areas.data.some((a) => a.ponPortId === p.id) ? "brand" : "slate"} className="font-mono">
                                {p.code}
                              </Badge>
                            ))
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => setEditOlt(o)}>
                          Akses CLI
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setPonFor(o)}>
                          <Plus className="size-3.5" /> PON port
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <OltDialog key={dialog === "olt" ? "olt-open" : "olt"} open={dialog === "olt"} onClose={() => setDialog(null)} />
      <AreaDialog
        key={dialog === "area" ? "area-open" : "area"}
        open={dialog === "area"}
        onClose={() => setDialog(null)}
        olts={olts.data ?? []}
      />
      <OltDialog key={editOlt?.id ?? "olt-edit"} open={editOlt !== null} olt={editOlt} onClose={() => setEditOlt(null)} />
      <PonDialog key={ponFor?.id ?? "pon"} olt={ponFor} onClose={() => setPonFor(null)} />
    </Page>
  );
}
