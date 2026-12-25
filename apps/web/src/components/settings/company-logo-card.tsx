/**
 * Kontrol merek (owner A4 + keputusan #54): satu logo perusahaan untuk kerangka aplikasi, halaman masuk, portal,
 * halaman isolir, cek tagihan, dan kuitansi. Selama belum ada unggahan, aplikasi memakai logo prototipe OMVI NET
 * (components/brand). PNG/JPEG/WebP maksimal 512 KB; hanya owner/super admin yang bisa mengganti. Gambar di
 * pratinjau diambil lewat route berotentikasi same-origin (/api/company/logo); halaman publik memakai
 * /api/public/brand, jadi setelah unggah/hapus invalidateBrand() memuat ulang logo di layar.
 */
import { COMPANY_LOGO_MAX_BYTES, COMPANY_LOGO_MIME_TYPES, COMPANY_LOGO_TYPES_LABEL } from "@omvi/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { ImagePlus } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { invalidateBrand } from "../../lib/brand";
import { cn } from "../../lib/cn";
import { useApiMutation } from "../../lib/queries";
import { BrandLogo } from "../brand/brand-logo";
import { Button, buttonClass, ErrorState, LoadingState, Panel, StatusTag } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { blockDomId } from "./anchors";
import { BlockNote, SettingsBlock } from "./settings-layout";

export interface CompanyLogoInfo {
  hasLogo: boolean;
  url: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
  updatedAt: string | null;
}

export const companyLogoQuery = queryOptions({ queryKey: ["settings", "company-logo"], queryFn: () => api<CompanyLogoInfo>("/company/logo/info") });

function Preview({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <figure className={cn("min-w-0", className)}>
      {/* Kotak berukuran tetap: logo yang datang belakangan tidak menggeser isi (R-40) */}
      <div className="flex h-20 items-center rounded-control border border-outline bg-surface px-4">{children}</div>
      <figcaption className="mt-1.5 text-xs text-ink-soft">{label}</figcaption>
    </figure>
  );
}

export function CompanyLogoCard({ canEdit, companyName }: { canEdit: boolean; companyName?: string }) {
  const info = useQuery(companyLogoQuery);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const { confirm } = useConfirm();

  const upload = useApiMutation({
    fn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return api<CompanyLogoInfo>("/company/logo", { method: "PUT", body });
    },
    invalidate: [["settings", "company-logo"], ["payments"]],
    success: "Logo disimpan. Aplikasi, portal, halaman publik, dan kuitansi memakai logo ini.",
    onSuccess: invalidateBrand,
  });
  const remove = useApiMutation({
    fn: () => api("/company/logo", { method: "DELETE" }),
    invalidate: [["settings", "company-logo"], ["payments"]],
    success: "Logo dihapus. Aplikasi kembali memakai logo prototipe.",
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

  const hasLogo = Boolean(info.data?.hasLogo && info.data.url);
  const url = hasLogo ? info.data!.url : null;
  const name = companyName?.trim() || undefined;

  return (
    <SettingsBlock
      id={blockDomId("logo")}
      title="Logo dan merek"
      description={`Satu logo untuk kerangka aplikasi, halaman masuk, portal pelanggan, halaman isolir, cek tagihan, dan kuitansi. Format ${COMPANY_LOGO_TYPES_LABEL}, maksimal ${COMPANY_LOGO_MAX_BYTES / 1024} KB.`}
      status={info.data ? <StatusTag meta={hasLogo ? { label: "Logo unggahan", family: "success" } : { label: "Logo prototipe", family: "neutral" }} /> : null}
    >
      {info.isPending ? (
        <LoadingState label="Memuat logo…" className="py-6" />
      ) : info.isError ? (
        <ErrorState title="Info logo gagal dimuat" error={info.error} onRetry={() => void info.refetch()} />
      ) : (
        <div className="space-y-4">
          <Panel className="grid gap-4 sm:grid-cols-2">
            <Preview label="Bilah aplikasi, halaman masuk, portal">
              <BrandLogo variant="header" logoUrl={url} name={name} />
            </Preview>
            <Preview label="Struk 58 mm (hitam-putih)">
              <BrandLogo variant="receipt-58" logoUrl={url} name={name} />
            </Preview>
          </Panel>
          {!hasLogo && (
            <BlockNote>
              Belum ada logo unggahan, jadi aplikasi memakai logo prototipe OMVI NET (sementara, atas permintaan owner). Ikon aplikasi terpasang di HP tetap ikon
              prototipe sampai aplikasi dibangun ulang.
            </BlockNote>
          )}
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* Input file asli (bisa difokus papan ketik) dengan label yang tampil sebagai tombol */}
              <input
                ref={input}
                id={inputId}
                type="file"
                accept={COMPANY_LOGO_MIME_TYPES.join(",")}
                className="peer sr-only"
                disabled={upload.isPending}
                onChange={(e) => pick(e.target.files?.[0])}
              />
              <label
                htmlFor={inputId}
                aria-busy={upload.isPending || undefined}
                className={cn(
                  buttonClass("outline", "sm"),
                  "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary peer-focus-visible:outline-solid peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
                )}
              >
                <ImagePlus className="size-4" aria-hidden /> {upload.isPending ? "Mengunggah…" : hasLogo ? "Ganti logo" : "Unggah logo"}
              </label>
              {hasLogo && (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={remove.isPending}
                  onClick={async () => {
                    const ok = await confirm({
                      title: "Hapus logo perusahaan?",
                      message: "Aplikasi, portal, halaman publik, dan kuitansi kembali memakai logo prototipe OMVI NET sampai logo baru diunggah.",
                      confirmLabel: "Hapus logo",
                      destructive: true,
                    });
                    if (ok) remove.mutate(undefined);
                  }}
                >
                  Hapus logo
                </Button>
              )}
            </div>
          ) : (
            <BlockNote>Hanya Owner / Super Admin yang dapat mengganti logo.</BlockNote>
          )}
        </div>
      )}
    </SettingsBlock>
  );
}
