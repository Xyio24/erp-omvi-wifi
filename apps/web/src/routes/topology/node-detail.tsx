/** Detail RK / ODP: data lapangan + galeri foto (termasuk foto hasil migrasi sheet). */
import { formatCoordinate, formatDateId, googleMapsLink, isLocalDate } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Button, Dialog } from "../../components/ui";
import { meQuery } from "../../lib/queries";
import type { NodeStatus, TreeOdp, TreeRk } from "../../lib/types";
import { formatDbm, formatNumber } from "../../lib/utils";

const STATUS_LABELS: Record<NodeStatus, string> = { active: "Aktif", planned: "Rencana", inactive: "Nonaktif" };
const EDIT_ROLES = ["owner", "super_admin", "admin", "noc"];

const meters = (v: number | null) => (v === null ? "–" : `${formatNumber(v)} m`);
const text = (v: string | null | undefined) => (v ? v : "–");

export type NodeDetailTarget = { type: "rk"; node: TreeRk } | { type: "odp"; node: TreeOdp };

export function NodeDetailDialog({ target, onClose, onEdit }: { target: NodeDetailTarget; onClose: () => void; onEdit: () => void }) {
  const me = useQuery(meQuery);
  const canEdit = (me.data?.roles ?? []).some((r) => EDIT_ROLES.includes(r));
  const { type, node } = target;

  const rows: [string, ReactNode][] = [
    ["Status", STATUS_LABELS[node.status] ?? node.status],
    [
      "Koordinat",
      node.location ? (
        <a
          href={googleMapsLink(node.location)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-brand-700 hover:underline"
        >
          {formatCoordinate(node.location, 6)} <ExternalLink className="size-3" />
        </a>
      ) : (
        text(node.locationRaw)
      ),
    ],
    ["Penempatan", text(node.placement)],
    ["Redaman input", formatDbm(node.inputPowerDbm)],
    ["Tanggal bangun", node.builtAt && isLocalDate(node.builtAt) ? formatDateId(node.builtAt) : text(node.builtAt)],
    ["Tipe kabel", text(node.cableType)],
    ["Kabel terpakai", meters(node.cableUsedM)],
    ["Jarak dari induk", meters(node.distanceM)],
  ];
  if (type === "odp") rows.push(["Catatan kabel", text(target.node.cableNote)]);

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <>
          {type === "rk" ? "RK" : "ODP"} <span className="ml-1 font-mono text-brand-700">{node.code}</span>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Tutup
          </Button>
          {canEdit && (
            <Button onClick={onEdit}>
              <Pencil className="size-4" /> Ubah data
            </Button>
          )}
        </>
      }
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="mt-0.5 break-words text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {node.notes && <p className="mt-3 whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">{node.notes}</p>}

      <section className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="mb-3 text-sm font-semibold text-slate-900">Foto</h3>
        <AttachmentGallery ownerType={type} ownerId={node.id} editable emptyText="Belum ada foto untuk titik ini." />
      </section>
    </Dialog>
  );
}
