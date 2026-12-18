/**
 * Menu Inventaris (pengganti workbook "STOCK BARANG"): barang & saldo, mutasi stok, aset ONT,
 * model ONT, RAB/pembelian, supplier. Tab yang tampil mengikuti role; tab aktif disimpan di URL.
 * Tata letak tipe List (rencana 6): titik fokus adalah tabel hasil; tidak ada deretan angka kecuali yang memicu aksi.
 */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Page } from "../../components/layout/app-shell";
import { ErrorBlock, ForbiddenState, LoadingState, PageHeader, TabPanel, Tabs, type TabItem } from "../../components/ui";
import { ItemsTab } from "./items-tab";
import { MovementsTab } from "./movements-tab";
import { MyItemsTab } from "./my-items-tab";
import { OntModelsTab } from "./ont-models-tab";
import { OnuTab } from "./onu-tab";
import { PurchaseTab } from "./purchase-tab";
import { parseInventorySearch, type InventoryTab } from "./search";
import { useInventoryPermissions } from "./shared";
import { SuppliersTab } from "./suppliers-tab";

const TITLE = "Inventaris";
const DESCRIPTION = "Stok barang, mutasi, aset ONT, dan pengadaan (RAB).";
const ID_BASE = "inventaris";

export function InventoryPage() {
  const search = parseInventorySearch(useSearch({ strict: false }));
  const perms = useInventoryPermissions();
  const navigate = useNavigate();

  const tabs: TabItem<InventoryTab>[] = [
    ...(perms.canReadItems ? [{ key: "barang" as const, label: "Barang" }] : []),
    ...(perms.showMyItems ? [{ key: "saya" as const, label: "Barang saya" }] : []),
    ...(perms.canManage ? [{ key: "mutasi" as const, label: "Mutasi" }] : []),
    ...(perms.canReadOnu ? [{ key: "aset" as const, label: "Aset ONT" }, { key: "model" as const, label: "Model ONT" }] : []),
    ...(perms.canManage ? [{ key: "rab" as const, label: "RAB / Pembelian" }, { key: "supplier" as const, label: "Supplier" }] : []),
  ];

  if (perms.isLoading || perms.isError) {
    return (
      <Page>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        {perms.isLoading ? <LoadingState label="Memuat inventaris…" rows={5} /> : <ErrorBlock error={perms.error} onRetry={() => void perms.refetch()} />}
      </Page>
    );
  }
  if (!tabs.length) {
    return (
      <Page>
        <PageHeader title={TITLE} />
        <ForbiddenState message="Inventaris hanya untuk admin, teknisi, NOC, super admin, dan owner." />
      </Page>
    );
  }
  const tab = tabs.find((t) => t.key === search.tab)?.key ?? tabs[0]!.key;
  const setTab = (t: InventoryTab) => void navigate({ to: "/inventory", search: t === tabs[0]!.key ? {} : { tab: t }, replace: true });

  return (
    <Page>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <Tabs items={tabs} value={tab} onChange={setTab} label="Bagian inventaris" idBase={ID_BASE} className="mb-6" />
      <TabPanel idBase={ID_BASE} tabKey={tab}>
        {tab === "barang" && <ItemsTab />}
        {tab === "saya" && <MyItemsTab />}
        {tab === "mutasi" && <MovementsTab />}
        {tab === "aset" && <OnuTab openId={search.onu} />}
        {tab === "model" && <OntModelsTab />}
        {tab === "rab" && <PurchaseTab openId={search.rab} />}
        {tab === "supplier" && <SuppliersTab />}
      </TabPanel>
    </Page>
  );
}
