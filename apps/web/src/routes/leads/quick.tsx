/**
 * Form cepat input lead untuk sales di lapangan (HP): satu kolom, tombol GPS besar,
 * cek coverage langsung, lalu ringkasan coverage setelah disimpan.
 */
import { defaultLeadSource, type LeadScope } from "@omvi/core";
import { Link } from "@tanstack/react-router";
import { CircleCheck, Handshake, Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Button, Card, CardContent, EmptyState, LoadingBlock } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { LeadSaved } from "../../lib/types";
import { CoveragePanel, CoverageView } from "./coverage-panel";
import { canSubmitLead, coverageToast, emptyLeadForm, LeadContactFields, LeadDetailFields, leadPayload } from "./lead-fields";
import { useLeadScope } from "./shared";

/** Kontrol form lebih besar di HP (target sentuh 44px, teks 16px supaya iOS tidak zoom). */
const TOUCH_FRIENDLY =
  "[&_input]:h-11 [&_input]:text-base [&_select]:h-11 [&_select]:text-base [&_textarea]:text-base sm:[&_input]:h-9 sm:[&_input]:text-sm sm:[&_select]:h-9 sm:[&_select]:text-sm sm:[&_textarea]:text-sm";

function SavedSummary({ lead, onAgain }: { lead: LeadSaved; onAgain: () => void }) {
  return (
    <Card>
      <CardContent className="space-y-4 py-5">
        <div className="flex items-start gap-3">
          <CircleCheck className="mt-0.5 size-6 shrink-0 text-green-600" />
          <div>
            <p className="font-semibold text-slate-900">Lead tersimpan</p>
            <p className="text-sm text-slate-600">{lead.name} masuk ke daftar lead dengan status Baru.</p>
          </div>
        </div>
        {lead.coverage ? (
          <CoverageView result={lead.coverage} />
        ) : (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">Titik rumah belum diisi, jadi coverage belum dicek. Lengkapi dari halaman detail lead.</p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button className="h-11 justify-center" onClick={onAgain}>
            <Plus className="size-4" /> Input lead lagi
          </Button>
          <Link
            to="/leads/$leadId"
            params={{ leadId: lead.id }}
            className="inline-flex h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            Lihat detail lead
          </Link>
        </div>
      </CardContent>
    </Card>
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
      className={`space-y-4 ${TOUCH_FRIENDLY}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmitLead(form)) save.mutate(undefined);
      }}
    >
      <Card>
        <CardContent className="space-y-4">
          <LeadContactFields form={form} setForm={setForm} bigGpsButton />
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <p className="mb-2 text-sm font-medium text-slate-700">Cek coverage</p>
            <CoveragePanel point={form.location.point} />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent>
          <LeadDetailFields form={form} setForm={setForm} scope={scope} />
        </CardContent>
      </Card>
      {/* Tombol simpan selalu terlihat di bawah layar HP */}
      <div className="sticky bottom-0 -mx-4 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
        <Button type="submit" className="h-11 w-full justify-center text-base" loading={save.isPending} disabled={!canSubmitLead(form)}>
          Simpan lead
        </Button>
      </div>
    </form>
  );
}

export function LeadQuickPage() {
  const { scope } = useLeadScope();
  return (
    <Page className="max-w-lg pb-0 sm:pb-6">
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Input lead</h1>
        <p className="mt-1 text-sm text-slate-500">
          Isi nama, WhatsApp, dan titik rumah dulu; sisanya bisa dilengkapi nanti.{" "}
          <Link to="/leads" className="text-brand-700 hover:underline">
            Daftar lead
          </Link>
        </p>
      </div>
      {scope === undefined ? (
        <LoadingBlock />
      ) : scope === null ? (
        <EmptyState icon={<Handshake className="size-8" />} title="Tidak punya akses">
          Form lead hanya untuk Sales, Admin/CS, Super Admin, dan Owner.
        </EmptyState>
      ) : (
        <QuickForm scope={scope} />
      )}
    </Page>
  );
}
