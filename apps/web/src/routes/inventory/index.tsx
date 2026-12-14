/**
 * Menu Inventaris (pengganti workbook "STOCK BARANG"): barang & saldo, mutasi stok, aset ONT,
 * model ONT, RAB/pembelian, supplier. Tab yang tampil mengikuti role; tab aktif disimpan di URL.
 */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Boxes } from "lucide-react";
import { Page } from "../../components/layout/app-shell";
import { EmptyState, LoadingBlock, PageHeader, Tabs, type TabItem } from "../../components/ui";
import { ItemsTab } from "./items-tab";
import { MovementsTab } from "./movements-tab";
import { MyItemsTab } from "./my-items-tab";
import { OntModelsTab } from "./ont-models-tab";
import { OnuTab } from "./onu-tab";
import { PurchaseTab } from "./purchase-tab";
import { parseInventorySearch, type InventoryTab } from "./search";
import { useInventoryPermissions } from "./shared";
import { SuppliersTab } from "./suppliers-tab";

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

  if (perms.isLoading) return <Page><LoadingBlock /></Page>;
  if (!tabs.length) {
    return (
      <Page>
        <EmptyState icon={<Boxes className="size-8" />} title="Tidak punya akses">
          Inventaris hanya untuk admin, teknisi, NOC, super admin &amp; owner.
        </EmptyState>
      </Page>
    );
  }
  const tab = tabs.find((t) => t.key === search.tab)?.key ?? tabs[0]!.key;
  const setTab = (t: InventoryTab) => void navigate({ to: "/inventory", search: t === tabs[0]!.key ? {} : { tab: t }, replace: true });

  return (
    <Page>
      <PageHeader title="Inventaris" description="Stok barang, mutasi, aset ONT, dan pengadaan (RAB)." />
      <Tabs items={tabs} value={tab} onChange={setTab} className="mb-5" />
      {tab === "barang" && <ItemsTab />}
      {tab === "saya" && <MyItemsTab />}
      {tab === "mutasi" && <MovementsTab />}
      {tab === "aset" && <OnuTab />}
      {tab === "model" && <OntModelsTab />}
      {tab === "rab" && <PurchaseTab />}
      {tab === "supplier" && <SuppliersTab />}
    </Page>
  );
}
