/**
 * Kelola paket layanan (keputusan owner #145): nama, kecepatan, harga per siklus, nama profil PPP di MikroTik,
 * aktif/nonaktif. Memakai /api/packages (daftar: semua pegawai; tambah/ubah: admin ke atas).
 * Paket yang dinonaktifkan tidak muncul sebagai pilihan paket baru; layanan yang sudah memakainya tidak berubah.
 */
import { formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { packagesQuery, useApiMutation } from "../../lib/queries";
import type { Package } from "../../lib/types";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Dialog, ErrorBlock, Field, Input, LoadingBlock } from "../ui";

interface PackageForm {
  name: string;
  speedMbps: string;
  price: string;
  mikrotikProfile: string;
  active: boolean;
}

const emptyForm: PackageForm = { name: "", speedMbps: "", price: "", mikrotikProfile: "", active: true };

const toForm = (p: Package): PackageForm => ({
  name: p.name,
  speedMbps: String(p.speedMbps),
  price: String(p.price),
  mikrotikProfile: p.mikrotikProfile,
  active: p.active,
});

const isInt = (s: string) => /^\d+$/.test(s.trim());

/** Pesan kekurangan isian (kosong = valid). Dipakai tombol Simpan dan uji. */
export function packageFormProblems(f: PackageForm): string[] {
  const problems: string[] = [];
  if (!f.name.trim()) problems.push("Nama paket wajib diisi");
  if (!isInt(f.speedMbps) || Number(f.speedMbps) < 1 || Number(f.speedMbps) > 10_000) problems.push("Kecepatan 1–10.000 Mbps");
  if (!isInt(f.price)) problems.push("Harga berupa angka rupiah utuh (0 atau lebih)");
  if (!f.mikrotikProfile.trim()) problems.push("Profil MikroTik wajib diisi");
  return problems;
}

export function PackagesCard({ canEdit }: { canEdit: boolean }) {
  const packages = useQuery(packagesQuery);
  const [editing, setEditing] = useState<Package | "new" | null>(null);
  const toggle = useApiMutation({
    fn: (p: Package) => api(`/packages/${p.id}`, { method: "PATCH", body: { active: !p.active } }),
    invalidate: [["packages"]],
    success: "Status paket diperbarui",
  });
  const rows = packages.data ?? [];
  const noProfile = rows.filter((p) => !p.mikrotikProfile.trim());

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div>
          <CardTitle>Paket layanan</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Nama, kecepatan, harga per siklus, dan nama PPP profile di MikroTik. Harga paket dipakai untuk tagihan; profil dipakai saat sinkron secret ke router.
          </p>
        </div>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus className="size-3.5" /> Tambah paket
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {noProfile.length > 0 && (
          <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>
              {noProfile.length} paket belum punya profil MikroTik ({noProfile.map((p) => p.name).join(", ")}). Layanan dengan paket ini tidak bisa disinkronkan ke router; isi profilnya lewat Ubah.
            </span>
          </p>
        )}
        {packages.isPending ? (
          <LoadingBlock />
        ) : packages.isError ? (
          <ErrorBlock error={packages.error} onRetry={() => void packages.refetch()} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">Belum ada paket. Tambahkan paket sebelum membuat pelanggan atau menjalankan migrasi pelanggan.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-2 pr-3 font-medium">Paket</th>
                  <th className="py-2 pr-3 font-medium">Kecepatan</th>
                  <th className="py-2 pr-3 text-right font-medium">Harga/siklus</th>
                  <th className="py-2 pr-3 font-medium">Profil MikroTik</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  {canEdit && <th className="py-2 text-right font-medium">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((p) => (
                  <tr key={p.id} className={p.active ? undefined : "text-slate-400"}>
                    <td className="py-2 pr-3 font-medium">{p.name}</td>
                    <td className="py-2 pr-3 tabular-nums">{p.speedMbps} Mbps</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{formatRupiah(p.price)}</td>
                    <td className="py-2 pr-3 font-mono text-xs">
                      {p.mikrotikProfile.trim() ? p.mikrotikProfile : <Badge tone="amber">Kosong</Badge>}
                    </td>
                    <td className="py-2 pr-3">{p.active ? <Badge tone="green">Aktif</Badge> : <Badge>Nonaktif</Badge>}</td>
                    {canEdit && (
                      <td className="py-2 text-right">
                        <div className="inline-flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                            <Pencil className="size-3.5" /> Ubah
                          </Button>
                          <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.id === p.id} onClick={() => toggle.mutate(p)}>
                            {p.active ? "Nonaktifkan" : "Aktifkan"}
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!canEdit && <p className="text-xs text-slate-500">Hanya Admin, Owner, dan Super Admin yang dapat mengubah paket.</p>}
      </CardContent>
      {editing && <PackageDialog pkg={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function PackageDialog({ pkg, onClose }: { pkg: Package | null; onClose: () => void }) {
  const [f, setF] = useState<PackageForm>(pkg ? toForm(pkg) : emptyForm);
  const set = <K extends keyof PackageForm>(k: K, v: PackageForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const problems = packageFormProblems(f);
  const save = useApiMutation({
    fn: () => {
      const body = { name: f.name.trim(), speedMbps: Number(f.speedMbps), price: Number(f.price), mikrotikProfile: f.mikrotikProfile.trim(), active: f.active };
      return pkg ? api(`/packages/${pkg.id}`, { method: "PATCH", body }) : api("/packages", { method: "POST", body });
    },
    invalidate: [["packages"], ["customers"]],
    success: pkg ? "Paket diperbarui" : "Paket ditambahkan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={pkg ? `Ubah paket ${pkg.name}` : "Tambah paket"}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={problems.length > 0} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama paket" hint='Mis. "15 Mbps". Dipakai juga sebagai pilihan paket di data pelanggan.'>
          {(id) => <Input id={id} maxLength={50} value={f.name} onChange={(e) => set("name", e.target.value)} />}
        </Field>
        <Field label="Kecepatan (Mbps)">
          {(id) => <Input id={id} inputMode="numeric" value={f.speedMbps} onChange={(e) => set("speedMbps", e.target.value)} />}
        </Field>
        <Field label="Harga per siklus (Rp)" hint="Rupiah utuh tanpa titik. Berlaku untuk tagihan berikutnya; pembayaran lama tidak berubah.">
          {(id) => <Input id={id} inputMode="numeric" value={f.price} onChange={(e) => set("price", e.target.value)} />}
        </Field>
        <Field label="Profil PPP di MikroTik" hint="Persis sama dengan nama profil di router.">
          {(id) => <Input id={id} maxLength={64} value={f.mikrotikProfile} onChange={(e) => set("mikrotikProfile", e.target.value)} />}
        </Field>
        {!f.mikrotikProfile.trim() && (
          <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 sm:col-span-2" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            Profil MikroTik kosong: layanan dengan paket ini tidak bisa disinkronkan ke router. Isi nama profil sebelum menyimpan.
          </p>
        )}
        <div className="sm:col-span-2">
          <Checkbox label="Paket aktif (bisa dipilih untuk pelanggan baru)" checked={f.active} onChange={(e) => set("active", e.target.checked)} />
        </div>
      </div>
    </Dialog>
  );
}
