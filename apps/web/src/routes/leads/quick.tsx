/**
 * Form cepat input lead untuk sales di lapangan (HP): satu kolom, tombol GPS besar, cek coverage langsung,
 * lalu ringkasan coverage setelah disimpan.
 * Tata letak "Form" (rencana 6): satu kolom selebar bacaan, bagian dipisah ruang kosong dan h2 (bukan kartu
 * bertumpuk), tombol simpan di StickyActionBar kaca yang selalu terlihat di bawah layar.
 * Kontrol kit sudah 44px dan teks 16px di layar sentuh, jadi tidak perlu penyesuaian khusus HP di sini.
 */
import { defaultLeadSource, type LeadScope } from "@omvi/core";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Button, buttonClass, ForbiddenState, LoadingState, PageHeader, Panel, StatusGlyph, StickyActionBar } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { LeadSaved } from "../../lib/types";
import { CoveragePanel, CoverageView } from "./coverage-panel";
import { canSubmitLead, coverageToast, emptyLeadForm, LeadContactFields, LeadDetailFields, leadPayload } from "./lead-fields";
import { useLeadScope } from "./shared";

function SavedSummary({ lead, onAgain }: { lead: LeadSaved; onAgain: () => void }) {
  return (
    <section aria-labelledby="lead-saved" className="space-y-5">
      <div className="flex items-start gap-3">
        <StatusGlyph shape="dot" className="mt-1.5 size-3 text-success" />
        <div>
          <h2 id="lead-saved" className="text-xl font-semibold text-ink">
            Lead tersimpan
          </h2>
          <p className="text-sm text-ink-muted">{lead.name} masuk ke daftar lead dengan status Baru.</p>
        </div>
      </div>
      {lead.coverage ? (
        <CoverageView result={lead.coverage} />
      ) : (
        <p className="rounded-control bg-surface-raised px-3 py-2 text-sm text-ink">Titik rumah belum diisi, jadi coverage belum dicek. Lengkapi dari halaman detail lead.</p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button onClick={onAgain}>
          <Plus className="size-4" aria-hidden /> Input lead lagi
        </Button>
        <Link to="/leads/$leadId" params={{ leadId: lead.id }} className={buttonClass("outline")}>
          Lihat detail lead
        </Link>
      </div>
    </section>
  );
}

function QuickForm({ scope }: { scope: LeadScope }) {
  const [form, setForm] = useState(() => emptyLeadForm(defaultLeadSource(scope)));
  const [saved, setSaved] = useState<LeadSaved | null>(null);
  const save = useApiMutation({
    fn: () => api<LeadSaved>("/leads", { method: "POST", body: leadPayload(form, scope) }),
    invalidate: [["leads"]],
    success: coverageToast,
    onSuccess: (r) => {
      setSaved(r);
      // Area gulir halaman adalah <main> di AppShell, bukan window
      document.querySelector("main")?.scrollTo({ top: 0 });
    },
  });

  if (saved) {
    return (
      <SavedSummary
        lead={saved}
        onAgain={() => {
          setForm(emptyLeadForm(defaultLeadSource(scope)));
          setSaved(null);
        }}
      />
    );
  }

  return (
    <form
      // scroll-padding di <main>: isian yang difokus tidak pernah berhenti di bawah bilah simpan yang lengket
      className="space-y-8 [main:has(&)]:scroll-pb-24"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmitLead(form)) save.mutate(undefined);
      }}
    >
      <section aria-labelledby="lead-contact" className="space-y-4">
        <h2 id="lead-contact" className="text-base font-semibold text-ink">
          Kontak dan titik rumah
        </h2>
        <LeadContactFields form={form} setForm={setForm} bigGpsButton />
        <Panel>
          <h3 className="mb-2 text-sm font-semibold text-ink">Cek coverage</h3>
          <CoveragePanel point={form.location.point} />
        </Panel>
      </section>
      <section aria-labelledby="lead-detail" className="space-y-4">
        <h2 id="lead-detail" className="text-base font-semibold text-ink">
          Paket dan catatan
        </h2>
        <LeadDetailFields form={form} setForm={setForm} scope={scope} />
      </section>
      <StickyActionBar className="-mx-4 sm:-mx-6">
        <Button type="submit" loading={save.isPending} disabled={!canSubmitLead(form)}>
          Simpan lead
        </Button>
      </StickyActionBar>
    </form>
  );
}

export function LeadQuickPage() {
  const { scope } = useLeadScope();
  return (
    <Page className="max-w-read pb-0">
      <PageHeader
        title="Input lead"
        breadcrumb={[
          <Link key="leads" to="/leads">
            Lead & Sales
          </Link>,
        ]}
        description="Isi nama, WhatsApp, dan titik rumah dulu; sisanya bisa dilengkapi nanti."
      />
      {scope === undefined ? (
        <LoadingState label="Memuat akses…" />
      ) : scope === null ? (
        <ForbiddenState message="Form lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner." />
      ) : (
        <QuickForm scope={scope} />
      )}
    </Page>
  );
}
