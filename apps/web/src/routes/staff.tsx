/**
 * Pegawai & Akses: daftar pegawai (DataTable), cari, tambah/ubah lewat dialog.
 *
 * Alasan (R-31):
 * - Titik fokus = tabel pegawai; satu tombol utama "Tambah pegawai" di kepala halaman.
 * - Pegawai nonaktif ditandai StatusTag "Nonaktif" (glyph + teks), bukan baris abu-abu: teksnya tetap terbaca.
 * - Role ditampilkan sebagai chip netral; owner/super admin tidak diberi warna merek karena role bukan status.
 */
import { canEditStaffAccount, PASSWORD_MIN_LENGTH } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Plus, UserCog } from "lucide-react";
import { useMemo, useState } from "react";
import { Page } from "../components/layout/app-shell";
import {
  Badge,
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  FilterBar,
  FilteredEmptyState,
  Input,
  PageHeader,
  StatusTag,
  Textarea,
  type Column,
} from "../components/ui";
import { api } from "../lib/api";
import { meQuery, staffQuery, useApiMutation } from "../lib/queries";
import { ROLE_LABELS, type StaffMember, type StaffRole } from "../lib/types";
import { staffMatches } from "./staff-search";

const ROLES = Object.keys(ROLE_LABELS) as StaffRole[];
const ROLE_HINT: Record<StaffRole, string> = {
  owner: "Semua akses, termasuk memberi role owner/super admin",
  super_admin: "Semua akses operasional & validasi",
  admin: "CS: pelanggan, topologi, template, pegawai",
  kasir: "Terima pembayaran & buka isolir",
  noc: "Topologi, monitoring & perangkat",
  teknisi: "Work order lapangan",
  sales: "Input calon pelanggan",
};

const INACTIVE = { label: "Nonaktif", family: "neutral" } as const;

function StaffDialog({ member, onClose, isOwner }: { member: StaffMember | null; onClose: () => void; isOwner: boolean }) {
  const editing = Boolean(member);
  const [form, setForm] = useState({
    name: member?.name ?? "",
    phone: member?.phone ?? "",
    notes: member?.notes ?? "",
    active: member?.active ?? true,
    roles: new Set<StaffRole>(member?.roles ?? []),
    withLogin: false,
    email: "",
    password: "",
  });

  const save = useApiMutation({
    fn: () => {
      const base = { name: form.name, phone: form.phone, notes: form.notes, active: form.active, roles: [...form.roles] };
      if (editing) {
        return api(`/staff/${member!.id}`, { method: "PATCH", body: { ...base, ...(form.password ? { password: form.password } : {}) } });
      }
      return api("/staff", {
        method: "POST",
        body: { ...base, ...(form.withLogin ? { login: { email: form.email, password: form.password } } : {}) },
      });
    },
    invalidate: [["staff"], ["me"]],
    success: editing ? "Data pegawai disimpan" : "Pegawai ditambahkan",
    onSuccess: onClose,
  });

  const toggleRole = (r: StaffRole, on: boolean) =>
    setForm((f) => {
      const roles = new Set(f.roles);
      if (on) roles.add(r);
      else roles.delete(r);
      return { ...f, roles };
    });

  const canSubmit =
    form.name &&
    (!form.withLogin || (form.email && form.password.length >= PASSWORD_MIN_LENGTH)) &&
    (!form.password || form.password.length >= PASSWORD_MIN_LENGTH);

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={editing ? `Ubah ${member!.name}` : "Tambah pegawai"}
      description="Teknisi tidak wajib punya akun login; tetap bisa ditugaskan ke work order."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={!canSubmit} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama">{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="No. WhatsApp">{(id) => <Input id={id} inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />}</Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2 text-sm font-medium text-ink">Role / hak akses</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {ROLES.map((r) => {
              const locked = (r === "owner" || r === "super_admin") && !isOwner;
              return (
                <label
                  key={r}
                  className="flex min-h-11 cursor-pointer items-start gap-3 rounded-control border border-outline px-3 py-2 transition-colors hover:bg-surface-raised has-checked:border-primary has-disabled:cursor-not-allowed has-disabled:hover:bg-transparent"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-5 shrink-0 accent-primary-strong disabled:opacity-50"
                    checked={form.roles.has(r)}
                    disabled={locked}
                    onChange={(e) => toggleRole(r, e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-medium text-ink">{ROLE_LABELS[r]}</span>
                    <span className="block text-xs text-ink-muted">{locked ? `${ROLE_HINT[r]}. Hanya owner yang dapat memberi role ini.` : ROLE_HINT[r]}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {editing ? (
          member!.userId ? (
            <Field label="Password baru" hint={`Kosongkan bila tidak diganti. Minimal ${PASSWORD_MIN_LENGTH} karakter.`} className="sm:col-span-2">
              {(id, describedBy) => (
                <Input id={id} aria-describedby={describedBy} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              )}
            </Field>
          ) : (
            <p className="text-sm text-ink-muted sm:col-span-2">Pegawai ini belum punya akun login.</p>
          )
        ) : (
          <div className="space-y-3 sm:col-span-2">
            <Checkbox label="Buat akun login" checked={form.withLogin} onChange={(e) => setForm({ ...form, withLogin: e.target.checked })} />
            {form.withLogin && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Email login">{(id) => <Input id={id} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
                <Field label="Password awal" hint={`Minimal ${PASSWORD_MIN_LENGTH} karakter`}>
                  {(id, describedBy) => (
                    <Input id={id} aria-describedby={describedBy} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                  )}
                </Field>
              </div>
            )}
          </div>
        )}

        <Field label="Catatan" className="sm:col-span-2">
          {(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}
        </Field>
        {editing && <Checkbox label="Aktif" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
      </div>
    </Dialog>
  );
}

export function StaffPage() {
  const list = useQuery(staffQuery);
  const me = useQuery(meQuery);
  const [dialog, setDialog] = useState<{ member: StaffMember | null } | null>(null);
  const [search, setSearch] = useState("");
  const roles = me.data?.roles ?? [];
  const isOwner = roles.includes("owner");
  const canManage = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin");

  const rows = useMemo(() => list.data?.filter((s) => staffMatches(s, search)), [list.data, search]);
  const total = list.data?.length ?? 0;

  const columns: Column<StaffMember>[] = [
    {
      key: "name",
      header: "Nama",
      mobile: "title",
      cell: (s) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{s.name}</span>
          {s.active === false && <StatusTag meta={INACTIVE} />}
        </span>
      ),
    },
    {
      key: "roles",
      header: "Role",
      cell: (s) =>
        s.roles.length ? (
          <span className="flex flex-wrap gap-1">
            {s.roles.map((r) => (
              <Badge key={r}>
                {ROLE_LABELS[r]}
              </Badge>
            ))}
          </span>
        ) : (
          <span className="text-ink-muted">Belum ada role</span>
        ),
    },
    { key: "login", header: "Login", cell: (s) => (s.email ? <span className="text-ink">{s.email}</span> : <span className="text-ink-muted">Tanpa akun</span>) },
    { key: "phone", header: "WhatsApp", cell: (s) => (s.phone ? <span className="tabular-nums">{s.phone}</span> : <span className="text-ink-muted">Belum diisi</span>) },
    {
      key: "actions",
      header: <span className="sr-only">Aksi</span>,
      // HP: tombol Ubah di baris judul, rata kanan sejajar nama (bukan terselip di antara data)
      mobile: "title",
      className: "text-right",
      cell: (s) =>
        canManage && canEditStaffAccount(roles, s.roles) ? (
          <Button size="sm" variant="ghost" aria-label={`Ubah ${s.name}`} onClick={() => setDialog({ member: s })}>
            Ubah
          </Button>
        ) : null,
    },
  ];

  return (
    <Page>
      <PageHeader
        title="Pegawai & Akses"
        description="Teknisi, kasir, sales/AE, admin, NOC. Satu orang boleh punya beberapa role."
        actions={
          canManage && (
            <Button onClick={() => setDialog({ member: null })}>
              <Plus className="size-4" aria-hidden /> Tambah pegawai
            </Button>
          )
        }
      />
      {/* Selalu terpasang: bilah yang baru muncul setelah daftar tiba mendorong tabel turun 169px di 360px (CLS lab 0.137;
          gerbang v3 dan v2a). Selama memuat, jumlah hasil diganti contoh tak terlihat selebar "00 pegawai" (pembaca layar
          mendengar "Memuat pegawai"): baris membungkus sama sebelum dan sesudah data tiba, seperti persamaan Ledger. */}
      <FilterBar
        search={{ label: "Cari pegawai", placeholder: "Nama, email, atau role", value: search, onChange: setSearch }}
        resultCount={
          list.isPending ? (
            <>
              <span className="sr-only">Memuat pegawai…</span>
              <span aria-hidden className="invisible">
                00 pegawai
              </span>
            </>
          ) : list.isError ? undefined : search.trim() ? (
            `${rows?.length ?? 0} dari ${total} pegawai`
          ) : (
            `${total} pegawai`
          )
        }
      />
      <DataTable
        label="Daftar pegawai"
        columns={columns}
        rows={rows}
        rowKey={(s) => s.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        empty={
          total > 0 ? (
            <FilteredEmptyState onClearFilter={() => setSearch("")} />
          ) : (
            <EmptyState icon={<UserCog className="size-8" />} title="Belum ada pegawai">
              {canManage ? "Tambahkan pegawai lewat tombol Tambah pegawai, lalu beri role sesuai tugasnya." : "Admin perlu menambahkan pegawai."}
            </EmptyState>
          )
        }
      />
      {dialog && <StaffDialog member={dialog.member} isOwner={isOwner} onClose={() => setDialog(null)} />}
    </Page>
  );
}
