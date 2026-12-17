import { canEditStaffAccount, PASSWORD_MIN_LENGTH } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, UserCog } from "lucide-react";
import { useState } from "react";
import { Page } from "../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Textarea,
} from "../components/ui";
import { api } from "../lib/api";
import { meQuery, staffQuery, useApiMutation } from "../lib/queries";
import { ROLE_LABELS, type StaffMember, type StaffRole } from "../lib/types";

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
          <legend className="mb-2 text-sm font-medium text-slate-700">Role / hak akses</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {ROLES.map((r) => (
              <label key={r} className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-200 px-3 py-2 hover:bg-slate-50">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-brand-700"
                  checked={form.roles.has(r)}
                  disabled={(r === "owner" || r === "super_admin") && !isOwner}
                  onChange={(e) => toggleRole(r, e.target.checked)}
                />
                <span>
                  <span className="block text-sm font-medium text-slate-800">{ROLE_LABELS[r]}</span>
                  <span className="block text-xs text-slate-500">{ROLE_HINT[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {editing ? (
          member!.userId ? (
            <Field label="Password baru" hint={`Kosongkan bila tidak diganti. Minimal ${PASSWORD_MIN_LENGTH} karakter.`} className="sm:col-span-2">
              {(id) => (
                <Input id={id} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              )}
            </Field>
          ) : (
            <p className="text-sm text-slate-500 sm:col-span-2">Pegawai ini belum punya akun login.</p>
          )
        ) : (
          <div className="space-y-3 sm:col-span-2">
            <Checkbox label="Buat akun login" checked={form.withLogin} onChange={(e) => setForm({ ...form, withLogin: e.target.checked })} />
            {form.withLogin && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Email login">{(id) => <Input id={id} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
                <Field label="Password awal" hint={`Minimal ${PASSWORD_MIN_LENGTH} karakter`}>
                  {(id) => (
                    <Input id={id} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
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
  const roles = me.data?.roles ?? [];
  const isOwner = roles.includes("owner");
  const canManage = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin");

  return (
    <Page>
      <PageHeader
        title="Pegawai & Akses"
        description="Teknisi, kasir, sales/AE, admin, NOC. Satu orang boleh punya beberapa role."
        actions={
          canManage && (
            <Button onClick={() => setDialog({ member: null })}>
              <Plus className="size-4" /> Tambah pegawai
            </Button>
          )
        }
      />
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<UserCog className="size-8" />} title="Belum ada pegawai" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2.5">Nama</th>
                <th className="px-5 py-2.5">Role</th>
                <th className="px-5 py-2.5">Login</th>
                <th className="px-5 py-2.5">WhatsApp</th>
                <th className="px-5 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((s) => (
                <tr key={s.id} className={s.active === false ? "text-slate-400" : undefined}>
                  <td className="px-5 py-3 font-medium">
                    {s.name} {s.active === false && <Badge tone="red">nonaktif</Badge>}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap gap-1">
                      {s.roles.length ? s.roles.map((r) => <Badge key={r} tone={r === "owner" || r === "super_admin" ? "brand" : "slate"}>{ROLE_LABELS[r]}</Badge>) : "–"}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-slate-600">{s.email ?? <span className="text-slate-400">tanpa akun</span>}</td>
                  <td className="px-5 py-3 text-slate-600">{s.phone ?? "–"}</td>
                  <td className="px-5 py-3 text-right">
                    {canManage && canEditStaffAccount(roles, s.roles) && (
                      <Button size="sm" variant="ghost" onClick={() => setDialog({ member: s })}>
                        <Pencil className="size-3.5" /> Ubah
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {dialog && <StaffDialog member={dialog.member} isOwner={isOwner} onClose={() => setDialog(null)} />}
    </Page>
  );
}
