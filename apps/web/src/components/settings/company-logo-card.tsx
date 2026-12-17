/**
 * Logo perusahaan untuk kuitansi (keputusan owner #54). PNG/JPEG/WebP maksimal 512 KB; hanya owner/super admin
 * yang bisa mengganti. Gambar diambil lewat route berotentikasi same-origin (/api/company/logo).
 */
import { COMPANY_LOGO_MAX_BYTES, COMPANY_LOGO_MIME_TYPES, COMPANY_LOGO_TYPES_LABEL } from "@omvi/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { ImagePlus, Trash2 } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { invalidateBrand } from "../../lib/brand";
import { useApiMutation } from "../../lib/queries";
import { Button, Card, CardContent, CardHeader, CardTitle } from "../ui";

export interface CompanyLogoInfo {
  hasLogo: boolean;
  url: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
  updatedAt: string | null;
}

export const companyLogoQuery = queryOptions({ queryKey: ["settings", "company-logo"], queryFn: () => api<CompanyLogoInfo>("/company/logo/info") });

export function CompanyLogoCard({ canEdit }: { canEdit: boolean }) {
  const info = useQuery(companyLogoQuery);
  const input = useRef<HTMLInputElement>(null);

  const upload = useApiMutation({
    fn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return api<CompanyLogoInfo>("/company/logo", { method: "PUT", body });
    },
    invalidate: [["settings", "company-logo"], ["payments"]],
    success: "Logo disimpan",
    onSuccess: invalidateBrand,
  });
  const remove = useApiMutation({
    fn: () => api("/company/logo", { method: "DELETE" }),
    invalidate: [["settings", "company-logo"], ["payments"]],
    success: "Logo dihapus",
    onSuccess: invalidateBrand,
  });

  const pick = (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!(COMPANY_LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast.error(`Jenis file tidak didukung. Gunakan ${COMPANY_LOGO_TYPES_LABEL}.`);
      return;
    }
    if (file.size > COMPANY_LOGO_MAX_BYTES) {
      toast.error(`Ukuran logo maksimal ${COMPANY_LOGO_MAX_BYTES / 1024} KB (file ini ${Math.ceil(file.size / 1024)} KB).`);
      return;
    }
    upload.mutate(file);
  };

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Logo perusahaan</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Dicetak di kuitansi (A5 berwarna, struk 58 mm hitam-putih kecil). Format {COMPANY_LOGO_TYPES_LABEL}, maksimal {COMPANY_LOGO_MAX_BYTES / 1024} KB.
          </p>
        </div>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-4">
        <div className="flex h-20 w-32 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50">
          {info.data?.url ? (
            <img src={info.data.url} alt="Logo perusahaan" width={112} height={64} className="h-16 w-28 object-contain" />
          ) : (
            <span className="text-xs text-slate-400">{info.isPending ? "Memuat…" : "Belum ada logo"}</span>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <input
              ref={input}
              type="file"
              accept={COMPANY_LOGO_MIME_TYPES.join(",")}
              className="hidden"
              aria-label="Pilih file logo"
              onChange={(e) => pick(e.target.files?.[0])}
            />
            <Button size="sm" variant="outline" loading={upload.isPending} onClick={() => input.current?.click()}>
              <ImagePlus className="size-3.5" /> {info.data?.hasLogo ? "Ganti logo" : "Unggah logo"}
            </Button>
            {info.data?.hasLogo && (
              <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>
                <Trash2 className="size-3.5 text-red-600" /> Hapus
              </Button>
            )}
          </div>
        )}
        {!canEdit && <p className="text-xs text-slate-500">Hanya Owner / Super Admin yang dapat mengganti logo.</p>}
      </CardContent>
    </Card>
  );
}
