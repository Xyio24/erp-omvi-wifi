/**
 * Halaman Bantuan (rute /bantuan): menyambungkan HelpView ke sesi (peran pengguna) dan URL (?p=<panduan>&b=<bagian>).
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";
import { Page } from "../components/layout/app-shell";
import { LoadingBlock, PageHeader } from "../components/ui";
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
        <LoadingBlock />
      </Page>
    );
  }
  return (
    <Page>
      <HelpView roles={me.data.roles} slug={search.p} section={search.b} onOpen={open} />
    </Page>
  );
}
