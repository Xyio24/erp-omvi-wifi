/** Halaman Keuangan: pengganti workbook "LOG UANG WIFI" (buku kas, transfer, fee, kasbon, laporan). */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Page } from "../../components/layout/app-shell";
import { ErrorBlock, PageHeader, Tabs, type TabItem } from "../../components/ui";
import { AdvancesTab } from "./advances";
import { CategoriesTab } from "./categories";
import { CommissionsTab } from "./commissions";
import { LedgerTab } from "./ledger";
import { OnlinePaymentsTab } from "../online-payments";
import { ReportsTab } from "./reports";
import { FINANCE_TABS, type FinanceSearch, type FinanceTab } from "./search";
import { useFinanceRole } from "./shared";
import { SummaryTab } from "./summary";
import { TransfersTab } from "./transfers";

const TAB_LABELS: Record<FinanceTab, string> = {
  ringkasan: "Ringkasan",
  kas: "Buku Kas",
  transfer: "Transfer",
  kategori: "Kategori",
  fee: "Fee & Cashback",
  kasbon: "Kasbon",
  online: "Pembayaran Online",
  laporan: "Laporan",
};

export function FinancePage() {
  const search: FinanceSearch = useSearch({ from: "/app/finance" });
  const { isManager, canEnter, ready } = useFinanceRole();
  const navigate = useNavigate({ from: "/finance" });
  const tab = search.tab ?? "ringkasan";

  if (ready && !canEnter) {
    return (
      <Page>
        <ErrorBlock error={new Error("Anda tidak punya akses ke modul Keuangan.")} />
      </Page>
    );
  }

  // Fee & Cashback dan Kasbon hanya untuk admin ke atas (kasir tidak melihatnya)
  const items: TabItem<FinanceTab>[] = FINANCE_TABS.filter((t) => isManager || (t !== "fee" && t !== "kasbon")).map((t) => ({ key: t, label: TAB_LABELS[t] }));
  const active: FinanceTab = items.some((i) => i.key === tab) ? tab : "ringkasan";
  const setTab = (t: FinanceTab) => void navigate({ search: t === "ringkasan" ? {} : { tab: t }, replace: true });

  return (
    <Page>
      <PageHeader title="Keuangan" description="Kas, rekening, fee, kasbon, dan laporan. Pengganti workbook LOG UANG WIFI." />
      <Tabs items={items} value={active} onChange={setTab} className="mb-5" />
      {active === "ringkasan" && (
        <SummaryTab
          onOpenLedger={(accountId, review) =>
            void navigate({ search: { tab: "kas", ...(accountId ? { account: accountId } : {}), ...(review ? { review: "1" as const } : {}) } })
          }
        />
      )}
      {active === "kas" && <LedgerTab key={`${search.account ?? ""}-${search.review ?? ""}`} initialAccountId={search.account} initialReview={search.review === "1"} />}
      {active === "transfer" && <TransfersTab />}
      {active === "kategori" && <CategoriesTab />}
      {active === "fee" && isManager && <CommissionsTab />}
      {active === "kasbon" && isManager && <AdvancesTab />}
      {active === "online" && <OnlinePaymentsTab />}
      {active === "laporan" && <ReportsTab />}
    </Page>
  );
}
