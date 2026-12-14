/** Tambah pelanggan + layanan pertama. ID diterbitkan server dari port ODP yang dipilih. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Page } from "../../components/layout/app-shell";
import { Button, buttonClass, Card, CardContent, CardHeader, CardTitle, EmptyState, PageHeader } from "../../components/ui";
import { api } from "../../lib/api";
import { codePreviewQuery, CUSTOMER_KEYS, useApiMutation } from "../../lib/queries";
import type { CreateCustomerResult } from "../../lib/types";
import { CustomerFields, customerFormValid, customerPayload, emptyCustomerForm, useCustomerPermissions } from "./shared";
import { CodePreviewBox, emptySubscriptionForm, SubscriptionFields, subscriptionFormValid, subscriptionPayload } from "./subscription-fields";

export function NewCustomerPage() {
  const perms = useCustomerPermissions();
  const navigate = useNavigate();
  const [form, setForm] = useState(emptyCustomerForm);
  const [sub, setSub] = useState(emptySubscriptionForm);
  const [manualCode, setManualCode] = useState("");
  const preview = useQuery({ ...codePreviewQuery(sub.port.odpPortId), enabled: Boolean(sub.port.odpPortId) });

  const save = useApiMutation({
    fn: () =>
      api<CreateCustomerResult>("/customers", {
        method: "POST",
        body: {
          ...customerPayload(form, perms.canSeeNik),
          ...(perms.canManualCode && manualCode ? { manualCode } : {}),
          subscription: subscriptionPayload(sub),
        },
      }),
    invalidate: CUSTOMER_KEYS,
    success: (r) => `Pelanggan ${r.customer.code} ditambahkan`,
    onSuccess: (r) => {
      for (const w of r.warnings) toast.warning(w, { duration: 10_000 });
      void navigate({ to: "/customers/$customerId", params: { customerId: r.customer.id } });
    },
  });

  if (!perms.canWrite) {
    return (
      <Page>
        <EmptyState title="Tidak punya akses">Hanya admin, super admin, atau owner yang bisa menambah pelanggan.</EmptyState>
      </Page>
    );
  }

  const blockedByPreview = preview.data && (!preview.data.portFree || (preview.data.collision && !manualCode));
  const canSubmit = customerFormValid(form) && subscriptionFormValid(sub) && !blockedByPreview && !preview.isFetching;

  return (
    <Page className="max-w-4xl">
      <Link to="/customers" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> Pelanggan
      </Link>
      <PageHeader title="Tambah pelanggan" description="Isi data pelanggan, pilih paket & port ODP. ID pelanggan dibuat otomatis." />

      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) save.mutate(undefined);
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle>Data pelanggan</CardTitle>
          </CardHeader>
          <CardContent>
            <CustomerFields form={form} setForm={setForm} showNik={perms.canSeeNik} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Layanan & port ODP</CardTitle>
          </CardHeader>
          <CardContent>
            <SubscriptionFields
              form={sub}
              setForm={setSub}
              location={form.location.point}
              usernameHint={`Kosongkan untuk memakai ID pelanggan${preview.data && !preview.data.collision ? ` (${manualCode || preview.data.code})` : ""}`}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>ID pelanggan</CardTitle>
          </CardHeader>
          <CardContent>
            <CodePreviewBox odpPortId={sub.port.odpPortId} manualCode={manualCode} onManualCode={setManualCode} canManual={perms.canManualCode} />
          </CardContent>
        </Card>

        <div className="flex flex-wrap justify-end gap-2">
          <Link to="/customers" className={buttonClass("outline")}>
            Batal
          </Link>
          <Button type="submit" loading={save.isPending} disabled={!canSubmit}>
            Simpan pelanggan
          </Button>
        </div>
      </form>
    </Page>
  );
}
