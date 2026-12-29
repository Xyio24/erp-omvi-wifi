/**
 * Isian grup WhatsApp tujuan di Pengaturan > WhatsApp: dua grup bawaan (NOC dan teknisi) yang dipakai modul lain.
 * Logikanya murni supaya bisa diuji tanpa DOM; tampilannya ada di wa-groups-card.tsx.
 */
import type { WaTarget } from "../../lib/types";

export interface WaGroupDef {
  /** Kunci baris di wa_targets, sama dengan yang dipakai kode modul lain. */
  key: "noc_group" | "technician_group";
  /** Nama baris bila belum ada di database dan perlu dibuat. */
  name: string;
  title: string;
  description: string;
}

/** Kunci blok satu grup di halaman Pengaturan (jadi id DOM lewat blockDomId); dipakai tautan Kesiapan Go-Live. */
export const waGroupBlockKey = (key: WaGroupDef["key"]) => `wa_group_${key}`;

export const WA_GROUP_DEFS: readonly WaGroupDef[] = [
  {
    key: "noc_group",
    name: "Grup NOC",
    title: "Grup WhatsApp NOC",
    description: "Tujuan notifikasi alarm NOC dan pemberitahuan server perlu reboot. Selama kosong, notifikasi itu dilewati.",
  },
  {
    key: "technician_group",
    name: "Grup Teknisi",
    title: "Grup WhatsApp teknisi",
    description: "Tujuan pesan penugasan work order. Selama kosong, pesan penugasan harus dikirim manual.",
  },
];

/** Sama dengan requireRole("admin", "noc") di PATCH /api/wa-targets dan GET /api/whatsapp/groups (owner dan super admin selalu lolos). */
export const canManageWaGroups = (roles: readonly string[]): boolean => roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");

export interface WaGroupDraft {
  chatId: string;
  active: boolean;
}

/** Isian awal dari baris tersimpan; baris yang belum ada dianggap kosong dan aktif. */
export const draftOf = (target: WaTarget | undefined): WaGroupDraft => ({ chatId: target?.chatId ?? "", active: target?.active ?? true });

/** Spasi di tepi diabaikan karena server juga memangkasnya. */
export const isWaGroupDirty = (target: WaTarget | undefined, draft: WaGroupDraft): boolean => {
  const stored = draftOf(target);
  return draft.chatId.trim() !== stored.chatId || draft.active !== stored.active;
};

/** Permintaan API untuk menyimpan: ubah baris yang ada (nama tidak disentuh) atau buat baris bawaan yang belum ada. */
export function waGroupRequest(
  def: WaGroupDef,
  target: WaTarget | undefined,
  draft: WaGroupDraft,
): { path: string; method: "PATCH" | "POST"; body: Record<string, unknown> } {
  const chatId = draft.chatId.trim();
  if (target) return { path: `/wa-targets/${target.id}`, method: "PATCH", body: { chatId, active: draft.active } };
  return { path: "/wa-targets", method: "POST", body: { key: def.key, name: def.name, chatId, active: draft.active } };
}
