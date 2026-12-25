/**
 * Kelola paket layanan (keputusan owner #145): nama, kecepatan, harga per siklus, nama profil PPP di MikroTik,
 * aktif/nonaktif. Memakai /api/packages (daftar: semua pegawai; tambah/ubah: admin ke atas).
 * Paket yang dinonaktifkan tidak muncul sebagai pilihan paket baru; layanan yang sudah memakainya tidak berubah.
 * Paket nonaktif ditandai dengan tag "Nonaktif" (teks + glyph), tidak hanya diredupkan.
 */
import { formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { packagesQuery, useApiMutation } from "../../lib/queries";
import type { Package } from "../../lib/types";
import { Button, Checkbox, DataTable, Dialog, EmptyState, Field, Input, StatusGlyph, StatusTag, type Column } from "../ui";
import { blockDomId } from "./anchors";
import { useConfirm } from "../ui/confirm-dialog";
import { BlockNote, SettingsBlock } from "./settings-layout";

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

/** Peta status paket untuk StatusTag. */
export const PACKAGE_STATUS = {
  active: { label: "Aktif", family: "success" },
  inactive: { label: "Nonaktif", family: "neutral" },
} as const;

export function PackagesCard({ canEdit }: { canEdit: boolean }) {
  const packages = useQuery(packagesQuery);
  const [editing, setEditing] = useState<Package | "new" | null>(null);
  const toggle = useApiMutation({
    fn: (p: Package) => api(`/packages/${p.id}`, { method: "PATCH", body: { active: !p.active } }),
    invalidate: [["packages"]],
    success: "Status paket diperbarui",
  });
  const { confirm } = useConfirm();
  // Menonaktifkan paket menolak paket itu untuk layanan baru (requirePackage di API): minta konfirmasi; mengaktifkan tidak
  const onToggle = async (p: Package) => {
    if (p.active) {
      const ok = await confirm({
        title: `Nonaktifkan paket ${p.name}?`,
        message: "Paket tidak bisa dipilih lagi saat menambah layanan atau mengganti paket. Paket bisa diaktifkan lagi kapan saja.",
        confirmLabel: "Nonaktifkan paket",
      });
      if (!ok) return;
    }
    toggle.mutate(p);
  };
  const rows = packages.data;
  const noProfile = (rows ?? []).filter((p) => !p.mikrotikProfile.trim());

  const columns: Column<Package>[] = [
    { key: "name", header: "Paket", mobile: "title", cell: (p) => <span className="font-medium text-ink">{p.name}</span> },
    { key: "speed", header: "Kecepatan", numeric: true, cell: (p) => `${p.speedMbps} Mbps` },
    { key: "price", header: "Harga/siklus", numeric: true, cell: (p) => formatRupiah(p.price) },
    {
      key: "profile",
      header: "Profil MikroTik",
      cell: (p) => (p.mikrotikProfile.trim() ? <span className="font-mono text-xs">{p.mikrotikProfile}</span> : <StatusTag meta={{ label: "Profil kosong", family: "warning" }} />),
    },
    { key: "status", header: "Status", mobile: "title", cell: (p) => <StatusTag meta={p.active ? PACKAGE_STATUS.active : PACKAGE_STATUS.inactive} /> },
    ...(canEdit
      ? [
          {
            key: "actions",
            header: <span className="sr-only">Aksi</span>,
            className: "text-right",
            cell: (p: Package) => (
              <div className="inline-flex flex-wrap justify-end gap-1">
                <Button size="sm" variant="ghost" aria-label={`Ubah paket ${p.name}`} onClick={() => setEditing(p)}>
                  Ubah
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${p.active ? "Nonaktifkan" : "Aktifkan"} paket ${p.name}`}
                  loading={toggle.isPending && toggle.variables?.id === p.id}
                  onClick={() => void onToggle(p)}
                >
                  {p.active ? "Nonaktifkan" : "Aktifkan"}
                </Button>
              </div>
            ),
          } satisfies Column<Package>,
        ]
      : []),
  ];

  return (
    <SettingsBlock
      id={blockDomId("packages")}
      title="Daftar paket"
      description="Harga paket dipakai untuk tagihan; profil dipakai saat sinkron secret ke router."
      status={
        canEdit ? (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus className="size-4" aria-hidden /> Tambah paket
          </Button>
        ) : null
      }
    >
      <div className="space-y-3">
        {noProfile.length > 0 && (
          <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-warning-strong" role="status">
            <StatusGlyph shape="triangle" className="mt-1" />
            <span>
              {noProfile.length} paket belum punya profil MikroTik ({noProfile.map((p) => p.name).join(", ")}). Layanan dengan paket ini tidak bisa disinkronkan ke router; isi profilnya lewat Ubah.
            </span>
          </p>
        )}
        <DataTable
          label="Daftar paket layanan"
          columns={columns}
          rows={rows}
          rowKey={(p) => p.id}
          loading={packages.isPending}
          error={packages.isError ? packages.error : undefined}
          onRetry={() => void packages.refetch()}
          empty={
            <EmptyState title="Belum ada paket">
              {canEdit ? "Tambahkan paket lewat tombol Tambah paket" : "Admin perlu menambahkan paket"} sebelum membuat pelanggan atau menjalankan migrasi pelanggan.
            </EmptyState>
          }
        />
        {!canEdit && <BlockNote>Hanya Admin, Owner, dan Super Admin yang dapat mengubah paket.</BlockNote>}
      </div>
      {editing && <PackageDialog pkg={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </SettingsBlock>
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
          {(id, d) => <Input id={id} aria-describedby={d} maxLength={50} value={f.name} onChange={(e) => set("name", e.target.value)} />}
        </Field>
        <Field label="Kecepatan (Mbps)">
          {(id) => <Input id={id} inputMode="numeric" value={f.speedMbps} onChange={(e) => set("speedMbps", e.target.value)} />}
        </Field>
        <Field label="Harga per siklus (Rp)" hint="Rupiah utuh tanpa titik. Berlaku untuk tagihan berikutnya; pembayaran lama tidak berubah.">
          {(id, d) => <Input id={id} aria-describedby={d} inputMode="numeric" value={f.price} onChange={(e) => set("price", e.target.value)} />}
        </Field>
        <Field label="Profil PPP di MikroTik" hint="Persis sama dengan nama profil di router.">
          {(id, d) => <Input id={id} aria-describedby={d} maxLength={64} value={f.mikrotikProfile} onChange={(e) => set("mikrotikProfile", e.target.value)} />}
        </Field>
        {!f.mikrotikProfile.trim() && (
          <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-xs text-warning-strong sm:col-span-2" role="status">
            <StatusGlyph shape="triangle" className="mt-0.5" />
            Profil MikroTik kosong: layanan dengan paket ini tidak bisa disinkronkan ke router. Isi nama profil sebelum menyimpan.
          </p>
        )}
        {problems.length > 0 && <p className="text-xs text-ink-muted sm:col-span-2">Belum bisa disimpan: {problems.join("; ")}.</p>}
        <div className="sm:col-span-2">
          <Checkbox label="Paket aktif (bisa dipilih untuk pelanggan baru)" checked={f.active} onChange={(e) => set("active", e.target.checked)} />
        </div>
      </div>
    </Dialog>
  );
}
