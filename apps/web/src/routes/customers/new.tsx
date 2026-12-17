/** Tambah pelanggan + layanan pertama (pola Form: satu kolom, bilah aksi lengket). ID diterbitkan server dari port ODP yang dipilih. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { MAIN_ID, Page } from "../../components/layout/app-shell";
import { Button, buttonClass, ErrorState, ForbiddenState, PageHeader, StickyActionBar } from "../../components/ui";
import { api } from "../../lib/api";
import { areasQuery, codePreviewQuery, CUSTOMER_KEYS, packagesQuery, staffQuery, useApiMutation } from "../../lib/queries";
import type { CreateCustomerResult } from "../../lib/types";
import { CustomerFields, customerFormValid, customerPayload, emptyCustomerForm, Notice, useCustomerPermissions } from "./shared";
import { CodePreviewBox, emptySubscriptionForm, SubscriptionFields, subscriptionFormValid, subscriptionPayload } from "./subscription-fields";

const breadcrumb = [
  <Link key="list" to="/customers">
    Pelanggan
  </Link>,
];

/**
 * Bilah aksi lengket di bawah menutupi bagian bawah <main>: beri scroll-padding-bottom setinggi bilah supaya
 * kontrol yang difokus lewat Tab tidak tersembunyi di belakangnya (kerangka belum menyediakannya; lihat wiringNotes).
 */
function useMainScrollPaddingBottom(formRef: RefObject<HTMLFormElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const main = document.getElementById(MAIN_ID);
    const bar = formRef.current?.lastElementChild;
    if (!main || !(bar instanceof HTMLElement)) return;
    const apply = () => {
      main.style.scrollPaddingBottom = `${bar.offsetHeight + 8}px`;
    };
    apply();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(bar);
    return () => {
      ro?.disconnect();
      main.style.scrollPaddingBottom = "";
    };
  }, [formRef, active]);
}

export function NewCustomerPage() {
  const perms = useCustomerPermissions();
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState(emptyCustomerForm);
  const [sub, setSub] = useState(emptySubscriptionForm);
  const [manualCode, setManualCode] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const preview = useQuery({ ...codePreviewQuery(sub.port.odpPortId), enabled: Boolean(sub.port.odpPortId) });
  // Kueri pilihan yang sama dengan isian di bawah (kunci sama, tanpa permintaan tambahan): galatnya diringkas di atas
  const options = [
    { name: "paket", q: useQuery({ ...packagesQuery, enabled: perms.canWrite }) },
    { name: "area", q: useQuery({ ...areasQuery, enabled: perms.canWrite }) },
    { name: "daftar pegawai", q: useQuery({ ...staffQuery, enabled: perms.canWrite }) },
  ];
  useMainScrollPaddingBottom(formRef, perms.canWrite);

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
        <PageHeader title="Tambah pelanggan" breadcrumb={breadcrumb} />
        <ForbiddenState message="Hanya admin, super admin, atau owner yang bisa menambah pelanggan." />
      </Page>
    );
  }

  const blockedByPreview = Boolean(preview.data && (!preview.data.portFree || (preview.data.collision && !manualCode)));
  const problems = [
    !customerFormValid(form) && "Data pelanggan belum lengkap: nama wajib diisi, no. HP dan titik lokasi harus valid bila diisi.",
    !sub.packageId && "Pilih paket layanan.",
    !sub.port.odpPortId && "Pilih port ODP yang kosong.",
    sub.packageId && sub.port.odpPortId && !subscriptionFormValid(sub) && "Username atau password PPPoE belum valid.",
    blockedByPreview && "ID pelanggan tidak bisa dipakai: port sudah terpakai atau ID bentrok.",
  ].filter((p): p is string => typeof p === "string");
  const failed = options.filter((o) => o.q.isError);

  function submit() {
    if (problems.length > 0 || preview.isFetching) {
      setShowErrors(true);
      // Ringkasan galat dibaca pembaca layar (role=alert) dan diberi fokus supaya terlihat
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    save.mutate(undefined);
  }

  return (
    <Page className="max-w-form">
      <PageHeader title="Tambah pelanggan" breadcrumb={breadcrumb} description="Isi data pelanggan, pilih paket dan port ODP. ID pelanggan dibuat otomatis." />

      {failed.length > 0 && (
        <ErrorState
          className="mb-6"
          title="Sebagian pilihan gagal dimuat"
          message={`Pilihan ${failed.map((o) => o.name).join(", ")} belum tersedia. Formulir bisa diisi setelah dimuat ulang.`}
          onRetry={() => failed.forEach((o) => void o.q.refetch())}
        />
      )}

      <form
        ref={formRef}
        noValidate
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {showErrors && problems.length > 0 && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="rounded-control focus-visible:outline-offset-2">
            <Notice tone="danger">
              <span>
                <span className="block font-medium">Pelanggan belum bisa disimpan</span>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </span>
            </Notice>
          </div>
        )}

        <section aria-labelledby="new-customer-data" className="space-y-4">
          <h2 id="new-customer-data" className="text-lg font-semibold text-ink">
            Data pelanggan
          </h2>
          <CustomerFields form={form} setForm={setForm} showNik={perms.canSeeNik} showErrors={showErrors} />
        </section>

        <section aria-labelledby="new-customer-service" className="space-y-4 border-t border-outline pt-6">
          <h2 id="new-customer-service" className="text-lg font-semibold text-ink">
            Layanan dan port ODP
          </h2>
          <SubscriptionFields
            form={sub}
            setForm={setSub}
            location={form.location.point}
            showErrors={showErrors}
            usernameHint={`Kosongkan untuk memakai ID pelanggan${preview.data && !preview.data.collision ? ` (${manualCode || preview.data.code})` : ""}`}
          />
        </section>

        <section aria-labelledby="new-customer-code" className="space-y-4 border-t border-outline pt-6">
          <h2 id="new-customer-code" className="text-lg font-semibold text-ink">
            ID pelanggan
          </h2>
          <CodePreviewBox odpPortId={sub.port.odpPortId} manualCode={manualCode} onManualCode={setManualCode} canManual={perms.canManualCode} />
        </section>

        <StickyActionBar className="-mx-4 sm:-mx-6" summary={<span className="text-ink-soft">ID dibuat dari port ODP yang dipilih</span>}>
          <Link to="/customers" className={buttonClass("outline")}>
            Batal
          </Link>
          <Button type="submit" loading={save.isPending}>
            Simpan pelanggan
          </Button>
        </StickyActionBar>
      </form>
    </Page>
  );
}
