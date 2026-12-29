/**
 * Pengaturan > WhatsApp: Chat ID grup NOC dan grup teknisi. Mengubah baris wa_targets yang sama dengan menu
 * Pesan WhatsApp > Grup tujuan (API /wa-targets), jadi kedua tempat selalu menampilkan isi yang sama.
 * Setiap grup satu blok dengan bilah simpannya sendiri, sama seperti blok pengaturan lain.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { UsersRound } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "../../lib/api";
import { useApiMutation, waTargetsQuery } from "../../lib/queries";
import type { WaTarget } from "../../lib/types";
import { Button, Checkbox, ErrorState, Field, Input, LoadingState, StatusTag } from "../ui";
import { WahaGroupPicker } from "../waha-group-picker";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";
import { draftOf, isWaGroupDirty, WA_GROUP_DEFS, waGroupBlockKey, waGroupRequest, type WaGroupDef, type WaGroupDraft } from "./wa-group-form";

function WaGroupForm({ def, target, canManage }: { def: WaGroupDef; target: WaTarget | undefined; canManage: boolean }) {
  const [draft, setDraft] = useState<WaGroupDraft>(() => draftOf(target));
  const [picking, setPicking] = useState(false);
  const dirty = isWaGroupDirty(target, draft);
  const blockKey = waGroupBlockKey(def.key);

  const save = useApiMutation({
    fn: () => {
      const req = waGroupRequest(def, target, draft);
      return api<WaTarget>(req.path, { method: req.method, body: req.body });
    },
    invalidate: [["wa-targets"], ["go-live"]],
    success: `${def.title} disimpan`,
    // Server memangkas spasi dan mengubah nomor biasa jadi 62…@c.us: isian disamakan dengan yang tersimpan
    onSuccess: (saved) => {
      setDraft(draftOf(saved));
      setPicking(false);
    },
  });
  const reset = () => {
    setDraft(draftOf(target));
    setPicking(false);
  };

  const status = !target?.chatId
    ? { label: "Belum diatur", family: "warning" as const }
    : target.active
      ? { label: "Terisi", family: "success" as const }
      : { label: "Nonaktif", family: "neutral" as const };

  return (
    <SettingsBlock
      id={blockDomId(blockKey)}
      title={def.title}
      description={def.description}
      status={<StatusTag meta={status} />}
      saveBar={canManage && <SaveBar blockKey={blockKey} dirty={dirty} saving={save.isPending} onSave={() => save.mutate(undefined)} onReset={reset} />}
    >
      <div className="space-y-4">
        <Field label="Chat ID" hint="Pilih dari daftar grup WAHA (nomor WAHA harus sudah bergabung di grup itu) atau tempel Chat ID. Contoh grup: 120363000000000000@g.us.">
          {(id, describedBy) => (
            <div className="flex gap-2">
              <Input
                id={id}
                aria-describedby={describedBy}
                className="min-w-0 font-mono"
                disabled={!canManage}
                value={draft.chatId}
                placeholder="120363000000000000@g.us"
                onChange={(e) => setDraft({ ...draft, chatId: e.target.value })}
              />
              {canManage && (
                <Button variant="outline" aria-expanded={picking} aria-label={`Pilih grup dari daftar WAHA untuk ${def.title}`} onClick={() => setPicking((p) => !p)}>
                  <UsersRound className="size-4" aria-hidden /> Pilih
                </Button>
              )}
            </div>
          )}
        </Field>
        {canManage && picking && (
          <WahaGroupPicker
            onPick={(g) => {
              setDraft((d) => ({ ...d, chatId: g.id }));
              setPicking(false);
            }}
          />
        )}
        <Checkbox label="Aktif" disabled={!canManage} checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
        {!canManage && <BlockNote>Hanya Admin, NOC, Owner, dan Super Admin yang dapat mengubah Chat ID grup.</BlockNote>}
      </div>
    </SettingsBlock>
  );
}

/**
 * Satu blok grup. Selama daftar dimuat atau gagal, blok tetap tampil dengan id dan judulnya supaya tautan langsung
 * dari Kesiapan Go-Live punya tujuan gulir. Isian dibangun ulang bila baris di server berubah (mis. diubah dari
 * Pesan WhatsApp), sama seperti kartu pengaturan lain.
 */
function WaGroupBlock({ def, targets, canManage }: { def: WaGroupDef; targets: UseQueryResult<WaTarget[]>; canManage: boolean }) {
  if (targets.isPending || targets.isError) {
    return (
      <SettingsBlock id={blockDomId(waGroupBlockKey(def.key))} title={def.title} description={def.description}>
        {targets.isPending ? (
          <LoadingState label="Memuat grup tujuan…" />
        ) : (
          <ErrorState title="Grup tujuan gagal dimuat" error={targets.error} onRetry={() => void targets.refetch()} />
        )}
      </SettingsBlock>
    );
  }
  const target = targets.data.find((t) => t.key === def.key);
  return <WaGroupForm key={`${target?.id ?? "baru"}|${target?.chatId ?? ""}|${target?.active ?? true}`} def={def} target={target} canManage={canManage} />;
}

/** Dua blok grup bawaan. Role tanpa akses ke daftar grup (403) tidak melihatnya. */
export function WaGroupsCards({ canManage }: { canManage: boolean }) {
  const targets = useQuery(waTargetsQuery);
  if (targets.error instanceof ApiError && targets.error.status === 403) return null;
  return (
    <>
      {WA_GROUP_DEFS.map((def) => (
        <WaGroupBlock key={def.key} def={def} targets={targets} canManage={canManage} />
      ))}
    </>
  );
}
