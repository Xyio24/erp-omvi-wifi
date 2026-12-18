/**
 * Halaman Bantuan (rute /bantuan): menyambungkan HelpView ke sesi (peran pengguna) dan URL (?p=<panduan>&b=<bagian>).
 * Teknisi yang datang dari tombol "Panduan" di tab Akun aplikasi HP (?p=teknisi) mendapat tautan kembali ke sana.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useCallback } from "react";
import { Page } from "../components/layout/app-shell";
import { ErrorBlock, LoadingState, PageHeader } from "../components/ui";
import { meQuery } from "../lib/queries";
import { HelpView } from "./help-view";

export function HelpPage() {
  const me = useQuery(meQuery);
  const search = useSearch({ from: "/app/bantuan" });
  const navigate = useNavigate({ from: "/bantuan" });

  const open = useCallback(
    (slug: string, section: string | null) => {
      void navigate({ search: section ? { p: slug, b: section } : { p: slug } });
    },
    [navigate],
  );

  if (!me.data) {
    return (
      <Page>
        <PageHeader title="Bantuan" />
        {me.isError ? <ErrorBlock error={me.error} onRetry={() => void me.refetch()} /> : <LoadingState label="Memuat panduan…" />}
      </Page>
    );
  }
  const fromTechnicianApp = search.p === "teknisi" && me.data.roles.includes("teknisi");
  return (
    <Page>
      {fromTechnicianApp && (
        <Link
          to="/teknisi/akun"
          className="mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-chip text-sm font-medium text-primary-ink hover:text-primary-active hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden /> Kembali ke aplikasi teknisi
        </Link>
      )}
      <HelpView roles={me.data.roles} slug={search.p} section={search.b} onOpen={open} />
    </Page>
  );
}
