/**
 * Kesiapan Go-Live: pemeriksaan konfigurasi sebelum ERP dipakai penuh (hanya membaca).
 *
 * Alasan (R-31):
 * - Titik fokus = satu kalimat putusan (go-live-verdict.ts) yang menyebut pemeriksaan wajib pertama yang belum
 *   siap; angka siap/peringatan/belum di bawahnya sebagai daftar definisi, bukan tiga badge.
 * - Status tiap pemeriksaan memakai StatusTag (glyph + teks). Tautan internal tanpa ikon "tautan luar"; tautan ke
 *   Pengaturan langsung menuju blok yang dimaksud (anchors.ts).
 */
import { groupChecks, type ReadinessCheck } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ListChecks, RefreshCw } from "lucide-react";
import { useId } from "react";
import { Page } from "../components/layout/app-shell";
import { settingsAnchorFor } from "../components/settings/anchors";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, ForbiddenState, LoadingState, PageHeader, Stat, StatRow, StatusTag } from "../components/ui";
import { goLiveQuery, meQuery } from "../lib/queries";
import { cn, formatDateTime } from "../lib/utils";
import { goLiveVerdict, READINESS_STATUS } from "./go-live-verdict";

const LINK_CLASS = "inline-flex min-h-6 items-center text-sm font-medium underline-offset-2 hover:underline pointer-coarse:min-h-11";

function CheckLink({ check }: { check: ReadinessCheck }) {
  if (!check.link) return null;
  const hash = check.link.to === "/settings" ? settingsAnchorFor(check.link.label) : undefined;
  return (
    <Link to={check.link.to as never} hash={hash} className={cn(LINK_CLASS, "mt-1", check.status === "ok" ? "text-ink-muted hover:text-ink" : "text-primary-ink hover:text-primary-active")}>
      {check.link.label}
    </Link>
  );
}

function CheckRow({ check }: { check: ReadinessCheck }) {
  return (
    <li className="border-b border-outline py-3 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium text-ink">{check.label}</h3>
        <StatusTag meta={READINESS_STATUS[check.status]} />
        {check.optional && <Badge>Opsional</Badge>}
        {!check.optional && !check.required && <Badge>Disarankan</Badge>}
      </div>
      <p className="mt-0.5 max-w-prose text-sm text-ink-muted">{check.detail}</p>
      {check.at && <p className="mt-0.5 text-xs text-ink-muted">Terakhir: {formatDateTime(check.at)}</p>}
      <CheckLink check={check} />
    </li>
  );
}

export function GoLivePage() {
  const me = useQuery(meQuery);
  // Sama dengan GET /api/go-live (admin; owner & super admin selalu): role lain tidak memicu permintaan 403
  const canView = me.data ? me.data.roles.some((r) => r === "owner" || r === "super_admin" || r === "admin") : undefined;
  const { data, error, isLoading, isFetching, refetch } = useQuery({ ...goLiveQuery, enabled: canView === true });
  const summary = data?.summary;
  const groups = data ? groupChecks(data.checks) : [];
  const verdict = data && summary ? goLiveVerdict(summary, data.checks) : null;
  const verdictId = useId();

  return (
    <Page>
      <PageHeader
        title="Kesiapan Go-Live"
        description="Pemeriksaan konfigurasi sebelum ERP dipakai penuh. Halaman ini hanya membaca: tidak menghubungi router, OLT, WhatsApp, atau layanan luar. Langkah cutover lengkap ada di docs/cutover.md."
        actions={
          canView && (
            <Button variant="outline" loading={isFetching} onClick={() => void refetch()}>
              <RefreshCw className="size-4" aria-hidden /> Periksa ulang
            </Button>
          )
        }
      />
      {me.isError && <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />}
      {canView === false && <ForbiddenState />}
      {(me.isPending || isLoading) && <LoadingState label="Memeriksa kesiapan…" />}
      {error && <ErrorBlock error={error} onRetry={() => void refetch()} />}
      {data && summary && verdict && (
        <div className="space-y-5">
          <section aria-labelledby={verdictId} className="mb-8 flex max-w-read gap-4">
            <ListChecks className="mt-1 size-6 shrink-0 text-ink-muted" aria-hidden />
            <div className="min-w-0">
              <h2 id={verdictId} className="sr-only">
                Ringkasan kesiapan
              </h2>
              <StatusTag size="md" meta={verdict.meta} />
              <p className="mt-2 text-lg font-semibold text-ink">{verdict.sentence}</p>
              <StatRow className="mt-4">
                <Stat label="Wajib siap" value={`${summary.ok}/${summary.required}`} />
                <Stat label="Peringatan" value={summary.warning} />
                <Stat label="Belum" value={summary.pending} />
              </StatRow>
              <p className="mt-3 text-sm text-ink-muted">Fitur opsional tidak ikut dihitung. Diperiksa {formatDateTime(data.checkedAt)}.</p>
            </div>
          </section>

          {groups.length === 0 && (
            <EmptyState icon={<ListChecks className="size-8" aria-hidden />} title="Belum ada pemeriksaan">
              Server tidak mengirim daftar pemeriksaan. Tekan Periksa ulang; bila tetap kosong, hubungi pengembang.
            </EmptyState>
          )}
          {groups.map((g) => (
            <Card key={g.group}>
              <CardHeader className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>{g.label}</CardTitle>
                <span className="text-sm text-ink-muted tabular-nums">
                  {g.checks.filter((c) => c.status === "ok").length}/{g.checks.length} siap
                </span>
              </CardHeader>
              <CardContent className="py-1">
                <ul>
                  {g.checks.map((c) => (
                    <CheckRow key={c.key} check={c} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
